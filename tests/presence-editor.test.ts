// @vitest-environment jsdom
import type { editor } from "monaco-editor";
import { afterEach, expect, it, vi } from "vitest";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import * as Y from "yjs";
import { createPresenceEditor } from "@/features/playground/lib/presence-editor";

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach(dispose => dispose()));

function fixture() {
  const localDoc = new Y.Doc();
  const peerDoc = new Y.Doc();
  const local = new Awareness(localDoc);
  const peer = new Awareness(peerDoc);
  const container = document.createElement("div");
  let root = container.appendChild(document.createElement("div"));
  const model = {} as editor.ITextModel;
  let activeModel = model;
  let modelChanged: () => void;
  const disposeModelListener = vi.fn();
  const target = {
    getDomNode: () => root,
    getContainerDomNode: () => container,
    getModel: () => activeModel,
    onDidChangeModel(listener: () => void) {
      modelChanged = listener;
      return { dispose: disposeModelListener };
    },
  } as unknown as editor.IStandaloneCodeEditor;
  const adapter = createPresenceEditor(target, { model, awareness: local });
  cleanup.push(() => { adapter.dispose(); localDoc.destroy(); peerDoc.destroy(); });
  return {
    adapter, container, model, local, peer, disposeModelListener,
    get root() { return root; },
    css: () => container.querySelector("style")?.textContent ?? "",
    setModel(next: editor.ITextModel) {
      root.remove();
      root = container.appendChild(document.createElement("div"));
      activeModel = next;
      modelChanged();
    },
    publish() { applyAwarenessUpdate(local, encodeAwarenessUpdate(peer, [peer.clientID]), "test"); },
  };
}

it("styles only peers' Monaco selections and carets with their assigned color and safe label", () => {
  const f = fixture();
  f.local.setLocalStateField("user", { name: "Self", color: "#f59e0b" });
  f.peer.setLocalStateField("user", { name: 'A"}', color: "#06b6d4" });
  f.publish();

  expect(f.css()).toMatch(new RegExp(`\\[data-liveide-presence-\\d+\\] \\.yRemoteSelection-${f.peer.clientID}\\b`));
  expect(f.css()).toContain("background-color: #06b6d455");
  expect(f.css()).toContain(`.yRemoteSelectionHead-${f.peer.clientID}::before`);
  expect(f.css()).toContain("border-left: 2px solid #06b6d4");
  expect(f.css()).toContain(`.yRemoteSelectionHead-${f.peer.clientID}::after`);
  expect(f.css()).toContain('content: "\\41 \\22 \\7d "');
  expect(f.css()).not.toContain(`#f59e0b`);

  f.peer.setLocalStateField("user", { color: "red; display: none" });
  f.publish();
  expect(f.css()).toContain("background-color: #94a3b855");
  expect(f.css()).not.toContain("display: none");
});

it("clears styles on file switch or peer removal and releases editor resources on disposal", () => {
  const f = fixture();
  f.peer.setLocalStateField("user", { name: "Peer", color: "#f59e0b" });
  f.publish();
  expect(f.css()).toContain("#f59e0b55");

  f.setModel({} as editor.ITextModel);
  expect(f.css()).toBe("");
  f.setModel(f.model);
  expect(f.css()).toContain("#f59e0b55");
  removeAwarenessStates(f.local, [f.peer.clientID], "test");
  expect(f.css()).toBe("");

  const unsubscribe = vi.spyOn(f.local, "off");
  f.adapter.dispose();
  expect(unsubscribe).toHaveBeenCalledWith("change", expect.any(Function));
  expect(f.disposeModelListener).toHaveBeenCalledOnce();
  expect(f.container.querySelector("style")).toBeNull();
  expect(f.container.getAttributeNames()).toEqual([]);
});

it("keeps the remote caret and selection selectors matched across Monaco focus class rewrites", () => {
  const f = fixture();
  f.peer.setLocalStateField("user", { name: "Peer", color: "#f59e0b" });
  f.publish();
  const range = document.createElement("div");
  const head = document.createElement("span");
  range.className = `yRemoteSelection-${f.peer.clientID}`;
  head.className = `yRemoteSelectionHead-${f.peer.clientID}`;
  f.root.append(range, head);

  const rangeSelector = f.css().trim().split(" {")[0];
  const headSelector = f.css().trim().split("\n")[1].trim().split(" {")[0];
  expect(range.matches(rangeSelector)).toBe(true);
  expect(head.matches(headSelector)).toBe(true);
  for (let cycle = 0; cycle < 5; cycle++) {
    for (const className of ["monaco-editor vs-dark focused", "monaco-editor vs-dark"]) {
      f.root.className = className;
      expect(range.matches(rangeSelector)).toBe(true);
      expect(head.matches(headSelector)).toBe(true);
    }
  }
});
