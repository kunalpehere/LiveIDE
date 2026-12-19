// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { editor } from "monaco-editor";
import type { ReactNode } from "react";
import { useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import { WorkspacePermissionContext } from "@/features/playground/hooks/useWorkspacePermission";

const records = vi.hoisted(() => ({ sessions: [] as Array<{ awareness: Awareness; dispose: ReturnType<typeof vi.fn>; options: { onSynced: () => void; onState: (state: string, message: string | null) => void } }>, bindings: [] as Array<{ destroy: ReturnType<typeof vi.fn> }> }));
vi.mock("y-monaco", () => ({ MonacoBinding: class {
  destroy = vi.fn(); constructor() { records.bindings.push(this); }
} }));
vi.mock("@/lib/collaboration-session", () => ({ CollaborationSession: class {
  awareness: Awareness;
  applicationTiming = { snapshot: () => ({ count: 0 }) };
  dispose = vi.fn(() => this.awareness.destroy());
  constructor(public options: { document: Y.Doc; onSynced: () => void; onState: (state: string, message: string | null) => void }) {
    this.awareness = new Awareness(options.document); records.sessions.push(this);
  }
  start() { this.awareness.setLocalState({ user: { id: "local" } }); this.options.onState("connected", null); this.options.onSynced(); }
  retry() {}
} }));
import { useCollaborativeEditor } from "@/features/playground/hooks/useCollaborativeEditor";
afterEach(() => { cleanup(); records.sessions.splice(0); records.bindings.splice(0); });

it("retains open-file transports and bindings during switching, hides inactive presence, and disposes closed files", () => {
  const first = { filename: "first", fileExtension: "ts", content: "first" };
  const second = { filename: "second", fileExtension: "ts", content: "second" };
  useFileExplorer.setState({ playgroundId: "project", templateData: { folderName: "Root", items: [first, second] }, openFiles: [] });
  useFileExplorer.getState().openFile(first);
  const model = { isDisposed: () => false, getValue: () => "first", onDidChangeContent: () => ({ dispose: vi.fn() }) };
  const container = document.createElement("div");
  const target = {
    getContainerDomNode: () => container,
    getModel: () => model,
    deltaDecorations: vi.fn(),
    onDidChangeCursorSelection: () => ({ dispose: vi.fn() }),
    onDidChangeModel: () => ({ dispose: vi.fn() }),
  } as unknown as editor.IStandaloneCodeEditor;
  const hook = renderHook(({ filePath }) => useCollaborativeEditor({ enabled: true, playgroundId: "project", filePath, editorInstance: target }), { initialProps: { filePath: "first.ts" } });
  act(() => useFileExplorer.getState().openFile(second));
  hook.rerender({ filePath: "second.ts" });
  expect(records.sessions).toHaveLength(2);
  expect(records.sessions[0].dispose).not.toHaveBeenCalled();
  expect(records.bindings[0].destroy).not.toHaveBeenCalled();
  expect(records.sessions[0].awareness.getLocalState()).toBeNull();
  act(() => records.sessions[0].options.onState("connected", null));
  expect(records.sessions[0].awareness.getLocalState()).toBeNull();
  hook.rerender({ filePath: "first.ts" });
  expect(records.sessions).toHaveLength(2);
  expect(records.bindings).toHaveLength(2);
  expect(records.sessions[0].awareness.getLocalState()?.user.id).toBe("local");
  act(() => useFileExplorer.getState().closeFile("second.ts"));
  expect(records.sessions[1].dispose).toHaveBeenCalledOnce();
  expect(records.bindings[1].destroy).toHaveBeenCalledOnce();
  hook.unmount();
  expect(records.sessions[0].dispose).toHaveBeenCalledOnce();
});

it("retires the old transport without flushing and keeps a divergent source draft detached", () => {
  const file = { filename: "App", fileExtension: "tsx", content: "saved" };
  useFileExplorer.setState({ playgroundId: "project", templateData: { folderName: "Root", items: [file] }, openFiles: [] });
  useFileExplorer.getState().openFile(file);
  const model = { isDisposed: () => false, getValue: () => "saved", onDidChangeContent: () => ({ dispose: vi.fn() }) };
  const container = document.createElement("div");
  const target = {
    getContainerDomNode: () => container, getModel: () => model, deltaDecorations: vi.fn(),
    onDidChangeCursorSelection: () => ({ dispose: vi.fn() }), onDidChangeModel: () => ({ dispose: vi.fn() }),
  } as unknown as editor.IStandaloneCodeEditor;
  let epoch = 0;
  const isCurrent = (value: number) => value === epoch;
  const hook = renderHook(() => useCollaborativeEditor({ enabled: true, playgroundId: "project", filePath: "App.tsx", editorInstance: target }), {
    wrapper: ({ children }: { children: ReactNode }) => <WorkspacePermissionContext.Provider value={{ epoch, isCurrent }}>
      {children}
    </WorkspacePermissionContext.Provider>,
  });
  act(() => useFileExplorer.getState().updateFileContent("App.tsx", "keep my draft"));
  epoch = 1;
  hook.rerender();
  expect(records.sessions[0].dispose).toHaveBeenCalledExactlyOnceWith(false);
  expect(records.bindings).toHaveLength(1);
  expect(useFileExplorer.getState().openFiles[0]).toMatchObject({ content: "keep my draft", hasUnsavedChanges: true });
  expect(hook.result.current.errorMessage).toContain("not shared");
});
