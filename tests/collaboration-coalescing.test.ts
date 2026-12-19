import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as sync from "y-protocols/sync";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import { EventEmitter } from "node:events";
import type ServerWebSocket from "ws";
import { protocolServerSocket } from "../scripts/collaboration-transport.mjs";
import { decodeFrame, MAX_FRAME_BYTES } from "@/lib/collaboration-protocol.mjs";
import {
  createProtocolWebSocket, UPDATE_BATCH_MAX_BYTES, UPDATE_BATCH_MAX_COUNT, UPDATE_BATCH_WINDOW_MS,
} from "@/lib/collaboration-websocket.mjs";

class Socket extends EventTarget {
  readonly OPEN = 1;
  readyState = this.OPEN;
  frames: Uint8Array[] = [];
  send(frame: Uint8Array) { this.frames.push(frame); }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

const Wrapped = createProtocolWebSocket(Socket as unknown as typeof WebSocket);
const sockets: InstanceType<typeof Wrapped>[] = [];
const documents: Y.Doc[] = [];
const doc = () => { const document = new Y.Doc(); documents.push(document); return document; };
const socket = (room = "fixture") => {
  const connection = new Wrapped(`ws://localhost/${room}`);
  sockets.push(connection);
  return connection as InstanceType<typeof Wrapped> & Socket;
};

function message(write: (encoder: encoding.Encoder) => void) {
  const encoder = encoding.createEncoder();
  write(encoder);
  return encoding.toUint8Array(encoder);
}

function forwardUpdates(document: Y.Doc, connection: WebSocket) {
  document.on("update", update => connection.send(message(encoder => {
    encoding.writeVarUint(encoder, 0);
    sync.writeUpdate(encoder, update);
  })));
}

function received(frames: Uint8Array[]) {
  const peer = doc();
  for (const frame of frames) {
    const parsed = decodeFrame(frame);
    if (parsed.type !== "sync") continue;
    const decoder = decoding.createDecoder(parsed.payload);
    decoding.readVarUint(decoder);
    sync.readSyncMessage(decoder, encoding.createEncoder(), peer, null);
  }
  return peer.getText("content").toString();
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
afterEach(() => {
  sockets.splice(0).forEach(connection => connection.close());
  documents.splice(0).forEach(document => document.destroy());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("collaboration update batching", () => {
  it.each([[false, 5], [true, 1]])("bounds pending work under slow authorization with batching=%s", async (enabled, expectedDepth) => {
    const target = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, close: vi.fn() });
    const authorize = vi.fn(() => new Promise<void>(resolve => setTimeout(resolve, 100)));
    const transport = protocolServerSocket(target as unknown as ServerWebSocket, () => {}, { authorize });
    let delivered = 0;
    transport.on("message", () => { delivered++; });
    let pending = 0, peakPending = 0;
    class ForwardingSocket extends Socket {
      send(frame: Uint8Array) {
        pending++;
        peakPending = Math.max(peakPending, pending - delivered);
        target.emit("message", frame, true);
      }
    }
    const Client = createProtocolWebSocket(ForwardingSocket as unknown as typeof WebSocket, undefined, undefined, enabled);
    const connection = new Client("ws://localhost/fixture");
    sockets.push(connection);
    const document = doc();
    forwardUpdates(document, connection);
    for (const letter of "hello") document.getText("content").insert(document.getText("content").length, letter);
    await vi.advanceTimersByTimeAsync(600);
    expect(peakPending).toBe(expectedDepth);
    expect(delivered).toBe(expectedDepth);
    expect(authorize).toHaveBeenCalledTimes(expectedDepth);
    expect(target.close).not.toHaveBeenCalled();
  });

  it("flushes a single update at the deadline and merges consecutive edits with deletions", () => {
    const connection = socket();
    const document = doc();
    forwardUpdates(document, connection);
    const content = document.getText("content");
    content.insert(0, "Hello");
    expect(connection.frames).toHaveLength(0);
    vi.advanceTimersByTime(UPDATE_BATCH_WINDOW_MS);
    expect(connection.frames).toHaveLength(1);

    content.insert(5, " there");
    content.delete(5, 6);
    content.insert(5, " world");
    vi.advanceTimersByTime(UPDATE_BATCH_WINDOW_MS);
    expect(connection.frames).toHaveLength(2);
    expect(received(connection.frames)).toBe("Hello world");
  });

  it("flushes on the first update's deadline during continuous editing and isolates sockets", () => {
    const left = socket("workspace-a/file"), right = socket("workspace-b/file");
    const leftDoc = doc(), rightDoc = doc();
    forwardUpdates(leftDoc, left);
    forwardUpdates(rightDoc, right);
    const cadence = UPDATE_BATCH_WINDOW_MS / 2;
    for (let index = 0; index < 6; index++) {
      leftDoc.getText("content").insert(index, "a");
      rightDoc.getText("content").insert(index, "b");
      vi.advanceTimersByTime(cadence);
    }
    expect(left.frames).toHaveLength(3);
    expect(right.frames).toHaveLength(3);
    expect(received(left.frames)).toBe("aaaaaa");
    expect(received(right.frames)).toBe("bbbbbb");
  });

  it("sends awareness and control immediately and preserves the sync handshake", () => {
    const connection = socket();
    const document = doc();
    const awareness = new Awareness(document);
    try {
      forwardUpdates(document, connection);
      document.getText("content").insert(0, "draft");
      connection.send(message(encoder => {
        encoding.writeVarUint(encoder, 1);
        encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(awareness, [document.clientID]));
      }));
      connection.send(Uint8Array.of(3));
      expect(connection.frames.map(frame => decodeFrame(frame).type)).toEqual(["awareness", "query-awareness"]);
      for (const writeStep of [sync.writeSyncStep1, sync.writeSyncStep2]) {
        connection.send(message(encoder => {
          encoding.writeVarUint(encoder, 0);
          writeStep(encoder, document);
        }));
      }
      expect(connection.frames.slice(2).map(decodeFrame)).toMatchObject([
        { type: "sync", subtype: 2 }, { type: "sync", subtype: 0 }, { type: "sync", subtype: 1 },
      ]);
      expect(received(connection.frames)).toBe("draft");
    } finally { awareness.destroy(); }
  });

  it("discards a retired socket's pending frames while Yjs can resync local state", () => {
    const retired = socket();
    const document = doc();
    forwardUpdates(document, retired);
    document.getText("content").insert(0, "unsent");
    // Model remote close before its pending flush runs.
    retired.readyState = 3;
    retired.dispatchEvent(new Event("close"));
    vi.advanceTimersByTime(UPDATE_BATCH_WINDOW_MS);
    expect(retired.frames).toHaveLength(0);
    const replacement = socket();
    replacement.send(message(encoder => {
      encoding.writeVarUint(encoder, 0);
      sync.writeSyncStep2(encoder, document);
    }));
    expect(received(replacement.frames)).toBe("unsent");
  });

  it("can drain a pending batch on its original socket before planned disposal", () => {
    const connection = socket();
    const document = doc();
    forwardUpdates(document, connection);
    document.getText("content").insert(0, "last edit");
    connection.flushPendingUpdates();
    connection.close();
    vi.advanceTimersByTime(UPDATE_BATCH_WINDOW_MS);
    expect(connection.frames).toHaveLength(1);
    expect(received(connection.frames)).toBe("last edit");
  });

  it("flushes on visibility change and bypasses batching while hidden", () => {
    const visibility = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", visibility);
    const connection = socket();
    const document = doc();
    forwardUpdates(document, connection);
    document.getText("content").insert(0, "a");
    visibility.visibilityState = "hidden";
    visibility.dispatchEvent(new Event("visibilitychange"));
    expect(connection.frames).toHaveLength(1);
    document.getText("content").insert(1, "b");
    expect(connection.frames).toHaveLength(2);
    expect(received(connection.frames)).toBe("ab");
  });

  it("bounds count and bytes and sends a valid large frame by itself in order", () => {
    const connection = socket();
    const document = doc();
    forwardUpdates(document, connection);
    const text = document.getText("content");
    for (let index = 0; index < UPDATE_BATCH_MAX_COUNT; index++) text.insert(index, "a");
    expect(connection.frames).toHaveLength(1);
    const block = "b".repeat(UPDATE_BATCH_MAX_BYTES / 2);
    text.insert(text.length, block);
    text.insert(text.length, block);
    expect(connection.frames).toHaveLength(2);
    text.insert(text.length, "c".repeat(UPDATE_BATCH_MAX_BYTES));
    expect(connection.frames).toHaveLength(4);
    expect(connection.frames[3].byteLength).toBeGreaterThan(UPDATE_BATCH_MAX_BYTES);
    expect(received(connection.frames)).toBe(text.toString());
    expect(() => text.insert(text.length, "d".repeat(MAX_FRAME_BYTES))).toThrow();
    expect(connection.frames).toHaveLength(4);
  });
});
