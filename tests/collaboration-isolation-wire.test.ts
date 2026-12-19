import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { jwtVerify, SignJWT } from "jose";
import { it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { CollaborationSession } from "@/lib/collaboration-session";
import { collaborationRoom, PROTOCOL_VERSION } from "@/lib/collaboration-protocol.mjs";

it("isolates one authenticated file session until release and merges independent same-position edits", async () => {
  const secret = randomBytes(48);
  const serviceSecret = secret.toString("base64");
  const project = "c2-isolated-transport-fixture";
  const filePath = "src/App.tsx";
  const room = collaborationRoom(project, filePath, 1);
  const initial = "export {};\n";
  const ownerMarker = "// liveide-c2-wire-owner\n";
  const editorMarker = "// liveide-c2-wire-editor\n";
  const roles = ["OWNER", "EDITOR"] as const;
  const input = { protocolVersion: 1 as const, playgroundId: project, filePath, room, revision: 1 };
  assert.equal(input.protocolVersion, PROTOCOL_VERSION);
  let snapshot: string | undefined;
  const backchannel = http.createServer(async (request, response) => {
    const reply = (status: number, body: object) => {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    try {
      assert.equal(request.headers["x-collaboration-secret"], serviceSecret);
      if (request.url === "/api/health/storage") return reply(200, { status: "healthy" });
      if (request.url === "/api/collaboration/access") {
        const token = request.headers.authorization?.slice("Bearer ".length);
        assert.ok(token);
        const { payload } = await jwtVerify(token, Buffer.from(serviceSecret), { algorithms: ["HS256"] });
        const role = payload.userId === "fixture-owner" ? roles[0] : payload.userId === "fixture-editor" ? roles[1] : undefined;
        assert.ok(role);
        assert.equal(payload.role, role);
        for (const [field, value] of Object.entries(input)) assert.equal(payload[field], value);
        return reply(200, { success: true, data: { ...input, role } });
      }
      assert.equal(request.url?.split("?")[0], "/api/collaboration/snapshot");
      if (request.method === "POST") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const parsed = JSON.parse(Buffer.concat(chunks).toString());
        for (const [field, value] of Object.entries(input)) assert.equal(parsed[field], value);
        snapshot = parsed.state;
        return reply(200, { success: true, protocolVersion: PROTOCOL_VERSION });
      }
      return reply(200, { success: true, data: { ...input, ...(snapshot ? { state: snapshot } : { content: initial }) } });
    } catch {
      reply(403, { success: false });
    }
  });
  const listen = async (server: http.Server) => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return address.port;
  };
  const close = (server: http.Server) => new Promise<void>(resolve => server.close(() => resolve()));
  const until = async (condition: () => boolean, label: string) => {
    const deadline = Date.now() + 8_000;
    while (!condition()) {
      if (Date.now() >= deadline) throw Error(label);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const checkpoint = () => {
    if (!snapshot) return undefined;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, Buffer.from(snapshot, "base64"));
      return doc.getText("content").toString();
    } finally { doc.destroy(); }
  };

  const docs = [new Y.Doc(), new Y.Doc()];
  const texts = docs.map(doc => doc.getText("content"));
  const sessions: CollaborationSession[] = [];
  const sockets: WebSocket[][] = [[], []];
  const requests = [0, 0];
  const connected = [false, false];
  const gate = new EventTarget();
  let released = true;
  let server: ReturnType<typeof spawn> | undefined;
  try {
    const appPort = await listen(backchannel);
    const reservation = http.createServer();
    const port = await listen(reservation);
    await close(reservation);
    server = spawn(process.execPath, ["scripts/collaboration-server.mjs"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
      ...process.env, NODE_ENV: "development", COLLABORATION_TEST_MODE: "false", COLLABORATION_HOST: "127.0.0.1",
      COLLABORATION_PORT: String(port), COLLABORATION_SECRET: serviceSecret, REDIS_URL: "",
      NEXT_PUBLIC_COLLABORATION_URL: "", COLLABORATION_APP_URL: `http://127.0.0.1:${appPort}`,
    } });
    const child = server;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Harness startup deadline")), 8_000);
      child.stdout?.on("data", chunk => {
        if (String(chunk).includes("collaboration.started")) { clearTimeout(timer); resolve(); }
      });
      child.stderr?.resume();
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", () => { clearTimeout(timer); reject(Error("Harness server exited")); });
    });

    for (const [index, role] of roles.entries()) {
      class TrackedSocket extends WebSocket {
        constructor(url: string | URL, protocol?: string | string[]) {
          super(url, protocol);
          sockets[index].push(this);
          this.on("error", () => {});
        }
      }
      const user = { id: index ? "fixture-editor" : "fixture-owner", name: role, color: "#112233" };
      const session = new CollaborationSession({
        document: docs[index],
        WebSocket: TrackedSocket as unknown as typeof globalThis.WebSocket,
        isOnline: () => index === 0 || released,
        networkEvents: index === 1 ? gate : undefined,
        onState: status => { connected[index] = status === "connected"; },
        onSynced: () => {},
        async getToken() {
          requests[index]++;
          const token = await new SignJWT({ ...input, role, userId: user.id, name: user.name, color: user.color, scope: "collaboration:write" })
            .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("2m").sign(Buffer.from(serviceSecret));
          return { ...input, role, user, token, websocketUrl: `ws://127.0.0.1:${port}` };
        },
      });
      sessions.push(session);
      session.start();
    }

    const ready = () => connected.every(Boolean) && sessions.every(session => session.awareness.getStates().size === 2);
    await until(() => ready() && texts.every(text => text.toString() === initial), "Initial authenticated sync");
    const ownerSocket = sockets[0][0];
    const editorSocket = sockets[1][0];
    const editorId = docs[1].clientID;
    const editorRequests = requests[1];
    released = false;
    gate.dispatchEvent(new Event("offline"));
    await until(() => editorSocket.readyState === WebSocket.CLOSED && sessions[0].awareness.getStates().size === 1, "Editor socket close");

    texts[1].insert(0, editorMarker);
    texts[0].insert(0, ownerMarker);
    await until(() => checkpoint() === ownerMarker + initial, "Owner-only server checkpoint during isolation");
    assert.equal(texts[1].toString(), editorMarker + initial);
    assert.equal(texts[0].toString(), ownerMarker + initial);
    assert.equal(requests[1], editorRequests);
    assert.equal(sockets[1].length, 1);
    assert.equal(ownerSocket.readyState, WebSocket.OPEN);

    released = true;
    gate.dispatchEvent(new Event("online"));
    await until(() => ready() && texts[0].toString() === texts[1].toString(), "Authenticated merge after release");
    const merged = texts[0].toString();
    assert.ok([editorMarker + ownerMarker + initial, ownerMarker + editorMarker + initial].includes(merged));
    assert.equal(docs[1].clientID, editorId);
    assert.equal(sockets[1].length, 2);
    assert.equal(requests[1], editorRequests + 1);
    assert.equal(ownerSocket.readyState, WebSocket.OPEN);
    await until(() => checkpoint() === merged, "Merged server checkpoint");
    sessions[1].awareness.setLocalStateField("selection", {
      anchor: Y.createRelativePositionFromTypeIndex(texts[1], 0),
      head: Y.createRelativePositionFromTypeIndex(texts[1], 3),
    });
    await until(() => !!sessions[0].awareness.getStates().get(editorId)?.selection, "Recovered cursor awareness");
    const selection = sessions[0].awareness.getStates().get(editorId)?.selection;
    assert.equal(Y.createAbsolutePositionFromRelativePosition(selection.head, docs[0])?.index, 3);
  } finally {
    sessions.forEach(session => session.dispose());
    docs.forEach(doc => doc.destroy());
    sockets.flat().forEach(socket => socket.terminate());
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await close(backchannel);
  }
}, 35_000);
