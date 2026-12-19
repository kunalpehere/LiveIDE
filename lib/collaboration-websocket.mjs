import { WEBSOCKET_PROTOCOL, encodeFrame, decodeFrame, CollaborationProtocolError, configureYjsValidation } from "./collaboration-protocol.mjs";
import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { messageYjsUpdate, writeUpdate } from "y-protocols/sync";
configureYjsValidation(Y.decodeUpdate);

export const UPDATE_BATCH_WINDOW_MS = 20;
export const UPDATE_BATCH_MAX_COUNT = 16;
export const UPDATE_BATCH_MAX_BYTES = 64 * 1024;
const SYNC_MESSAGE = 0;
const LIVEIDE_FRAME_HEADER_BYTES = 5;

/** @param {typeof WebSocket} Base @param {(error: CollaborationProtocolError) => void} [onProtocolError]
 * @param {(sample: {applyMs: number, decodeMs: number, bytes: number}) => void} [onApplied]
 * @param {boolean} [coalesceUpdates] Enables incremental update batching. */
export function createProtocolWebSocket(Base, onProtocolError = () => {}, onApplied, coalesceUpdates = true) {
  return class ProtocolWebSocket extends Base {
    /** @type {Uint8Array[]} */
    #frames = [];
    #bytes = 0;
    #started = 0;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    #timer;
    #document = globalThis.document;

    /** @param {string | URL} url */
    constructor(url) {
      super(url, WEBSOCKET_PROTOCOL);
      /** @type {((this: WebSocket, event: MessageEvent) => unknown) | null} */
      let handler = null;
      // y-websocket assigns onmessage. Keep native binary events private to the
      // adapter and hand the provider only validated, unwrapped Yjs messages.
      Object.defineProperty(this, "onmessage", { get: () => handler, set: value => { handler = value; } });
      if (coalesceUpdates) this.#document?.addEventListener("visibilitychange", this.#flush);
      this.addEventListener("close", this.#retire, { once: true });
      this.addEventListener("message", event => {
        try {
          const started = onApplied ? performance.now() : 0;
          const message = decodeFrame(event.data);
          const bytes = message.payload.slice().buffer;
          const decoded = onApplied ? performance.now() : 0;
          handler?.call(this, new MessageEvent("message", { data: bytes }));
          if (handler && message.type === "sync" && message.subtype !== 0) onApplied?.({ applyMs: performance.now() - decoded, decodeMs: decoded - started, bytes: message.payload.byteLength + LIVEIDE_FRAME_HEADER_BYTES });
        } catch (error) {
          const failure = error instanceof CollaborationProtocolError ? error : new CollaborationProtocolError("MALFORMED_MESSAGE");
          onProtocolError(failure);
          this.close(1002, failure.code);
        }
      });
    }

    #clear = () => {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#frames = [];
      this.#bytes = 0;
    };

    #retire = () => {
      this.#clear();
      this.#document?.removeEventListener("visibilitychange", this.#flush);
    };

    #flush = () => {
      const frames = this.#frames;
      this.#clear();
      if (!frames.length || this.readyState !== this.OPEN) return;

      if (frames.length > 1) {
        let merged;
        try {
          const updates = frames.map(frame => {
            // encodeFrame already validated the canonical sync-update envelope.
            const decoder = decoding.createDecoder(frame.subarray(LIVEIDE_FRAME_HEADER_BYTES + 2));
            return decoding.readVarUint8Array(decoder);
          });
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, SYNC_MESSAGE);
          writeUpdate(encoder, Y.mergeUpdates(updates));
          merged = encodeFrame(encoding.toUint8Array(encoder));
        } catch {
          // Retain the individually validated frames if merging fails.
        }
        if (merged && merged.byteLength <= UPDATE_BATCH_MAX_BYTES) {
          super.send(merged);
          return;
        }
      }
      for (const frame of frames) super.send(frame);
    };

    /** @param {number} [code] @param {string} [reason] */
    close(code, reason) {
      this.#retire();
      super.close(code, reason);
    }

    flushPendingUpdates() {
      this.#flush();
    }

    /** @param {string | ArrayBufferLike | Blob | ArrayBufferView} data */
    send(data) {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
      if (!bytes) throw new CollaborationProtocolError("MALFORMED_MESSAGE");
      const frame = encodeFrame(bytes);
      if (!coalesceUpdates || this.readyState !== this.OPEN) return super.send(frame);

      if (bytes[0] !== SYNC_MESSAGE || bytes[1] !== messageYjsUpdate) {
        if (bytes[0] === SYNC_MESSAGE) this.#flush();
        return super.send(frame);
      }
      if (frame.byteLength > UPDATE_BATCH_MAX_BYTES || this.#document?.visibilityState === "hidden") {
        this.#flush();
        return super.send(frame);
      }

      const now = performance.now();
      if (this.#frames.length && (now - this.#started >= UPDATE_BATCH_WINDOW_MS || this.#bytes + frame.byteLength > UPDATE_BATCH_MAX_BYTES)) {
        this.#flush();
      }
      if (!this.#frames.length) {
        this.#started = now;
        this.#timer = setTimeout(this.#flush, UPDATE_BATCH_WINDOW_MS);
      }
      this.#frames.push(frame);
      this.#bytes += frame.byteLength;
      if (this.#frames.length >= UPDATE_BATCH_MAX_COUNT || this.#bytes >= UPDATE_BATCH_MAX_BYTES) this.#flush();
    }
  };
}
