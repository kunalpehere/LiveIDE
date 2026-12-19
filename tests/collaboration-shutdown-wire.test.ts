import http, { type ServerResponse } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import WebSocket from "ws";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { collaborationRoom } from "@/lib/collaboration-protocol.mjs";
import { createProtocolWebSocket } from "@/lib/collaboration-websocket.mjs";

const filePath = "src/App.tsx";
const playgroundId = "shutdown-fixture";
const identity = { protocolVersion: 1, playgroundId, filePath, room: collaborationRoom(playgroundId, filePath, 1), revision: 1 };
const secret = "isolated-shutdown-fixture-secret";
const host = "127.0.0.1";
const json = (response: ServerResponse, code: number, body: object) =>
  response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
const text = (state: string) => {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(state, "base64"));
    return doc.getText("content").toString();
  } finally { doc.destroy(); }
};
async function listen(server: http.Server) {
  server.listen(0, host);
  await once(server, "listening");
  return (server.address() as { port: number }).port;
}
async function waitFor(check: () => void) {
  await vi.waitFor(check, { timeout: 6_000, interval: 20 });
}

it("orders final acknowledgment, reports unconfirmed shutdown, and rehydrates only acknowledged state", async () => {
  const initial = new Y.Doc();
  initial.getText("content").insert(0, "baseline");
  let checkpoint = Buffer.from(Y.encodeStateAsUpdate(initial)).toString("base64");
  initial.destroy();
  const writes: { state: string; response: ServerResponse }[] = [];
  const fixture = http.createServer(async (request, response) => {
    if (request.headers["x-collaboration-secret"] !== secret) return json(response, 401, {});
    if (request.url === "/api/collaboration/access") return json(response, 200, { success: true, data: { ...identity, role: "EDITOR" } });
    if (request.method === "GET") return json(response, 200, { success: true, data: { ...identity, state: checkpoint } });
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    writes.push({ state: JSON.parse(Buffer.concat(parts).toString()).state, response });
  });
  const appPort = await listen(fixture);
  const clients: { doc: Y.Doc; provider: WebsocketProvider }[] = [];
  let child: ChildProcess | undefined;
  let port: number;
  let logs = "";
  async function start() {
    const reservation = http.createServer();
    port = await listen(reservation);
    await new Promise<void>(resolve => reservation.close(() => resolve()));
    logs = "";
    // Relay the actual signal handler on Windows, where child.kill sends a hard termination.
    child = spawn(process.execPath, ["--input-type=module", "-e",
      'process.on("message", message => { if (message === "shutdown") process.emit("SIGTERM"); }); await import("./scripts/collaboration-server.mjs");'], {
      env: { ...process.env, NODE_ENV: "development", COLLABORATION_HOST: host, COLLABORATION_PORT: String(port),
        COLLABORATION_SECRET: secret, COLLABORATION_APP_URL: `http://${host}:${appPort}`,
        COLLABORATION_TEST_MODE: "false", NEXT_PUBLIC_COLLABORATION_URL: "", REDIS_URL: "" },
      stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true,
    });
    for (const stream of [child.stdout, child.stderr]) stream?.on("data", part => { logs += part.toString(); });
    await waitFor(() => expect(logs).toContain('"event":"collaboration.started"'));
  }
  async function connect() {
    const doc = new Y.Doc();
    const token = await new SignJWT({ ...identity, role: "EDITOR", scope: "collaboration:write", userId: "fixture-user", name: "Fixture", color: "#112233" })
      .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1m").sign(new TextEncoder().encode(secret));
    const provider = new WebsocketProvider(`ws://${host}:${port}`, identity.room, doc, {
      disableBc: true, params: { token }, WebSocketPolyfill: createProtocolWebSocket(WebSocket as unknown as typeof globalThis.WebSocket),
    });
    provider.on("connection-close", () => provider.disconnect());
    clients.push({ doc, provider });
    await waitFor(() => expect(provider.synced).toBe(true));
    return doc.getText("content");
  }
  function signalShutdown() {
    if (!child?.connected) throw new Error("Fixture process is unavailable");
    const exit = once(child, "close", { signal: AbortSignal.timeout(8_000) });
    child.send("shutdown");
    return exit;
  }
  function acknowledge(index: number) {
    checkpoint = writes[index].state;
    json(writes[index].response, 200, { success: true, protocolVersion: 1 });
  }
  try {
    await start();
    const writer = await connect(), observer = await connect();
    writer.insert(writer.length, "-first");
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(text(writes[0].state)).toBe("baseline-first");
    writer.insert(writer.length, "-latest");
    await waitFor(() => expect(observer.toString()).toBe("baseline-first-latest"));
    const successExit = signalShutdown();
    await waitFor(() => expect(clients.every(client => !client.provider.wsconnected)).toBe(true));
    expect(writes).toHaveLength(1);
    expect(child?.exitCode).toBeNull();
    json(writes[0].response, 500, {});
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(text(writes[1].state)).toBe("baseline-first-latest");
    expect(child?.exitCode).toBeNull();
    acknowledge(1);
    expect(await successExit).toEqual([0, null]);
    expect(logs).toContain('"status":"acknowledged"');
    expect(logs).toContain('"httpStatus":500');

    await start();
    const restored = await connect(), secondObserver = await connect();
    expect(restored.toString()).toBe("baseline-first-latest");
    restored.insert(restored.length, "-unconfirmed");
    await waitFor(() => expect(secondObserver.toString()).toBe("baseline-first-latest-unconfirmed"));
    const failureExit = signalShutdown();
    await waitFor(() => expect(writes).toHaveLength(3));
    json(writes[2].response, 500, {});
    expect(await failureExit).toEqual([1, null]);
    expect(logs).toContain('"status":"unconfirmed"');
    expect(writes).toHaveLength(3);

    await start();
    expect((await connect()).toString()).toBe("baseline-first-latest");
    const invalidAckExit = signalShutdown();
    await waitFor(() => expect(writes).toHaveLength(4));
    json(writes[3].response, 200, { success: false });
    expect(await invalidAckExit).toEqual([1, null]);
    expect(logs).toContain('"status":"unconfirmed"');
  } finally {
    for (const { doc, provider } of clients) { provider.destroy(); doc.destroy(); }
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit", { signal: AbortSignal.timeout(3_000) });
      child.kill();
      await exited;
    }
    fixture.closeAllConnections();
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
}, 30_000);
