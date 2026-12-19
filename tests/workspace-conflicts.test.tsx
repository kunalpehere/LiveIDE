// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeleteDialog } from "@/features/playground/components/dialogs/delete-dialog";
import { useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import { usePlayground } from "@/features/playground/hooks/usePlayground";
import { saveWorkspaceFile, saveWorkspaceFiles } from "@/features/playground/hooks/workspace-save";
import { lookupTemplatePath } from "@/features/playground/libs";
import type { TemplateFolder, TemplateItem } from "@/features/playground/libs/path-to-json";
import { deferred } from "./fixtures/webcontainer";

const mocks = vi.hoisted(() => ({
  load: vi.fn(), save: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/features/playground/actions", () => ({ getPlaygroundById: mocks.load, SaveUpdatedCode: mocks.save }));
vi.mock("sonner", () => ({ toast: mocks.toast }));

const child = { filename: "child", fileExtension: "txt", content: "saved child" };
const untouched = { filename: "untouched", fileExtension: "txt", content: "original" };
const other = { filename: "other", fileExtension: "txt", content: "before" };
const folder = { folderName: "delete-folder", items: [child] };
const initial: TemplateFolder = { folderName: "Root", items: [folder, untouched, other] };
const newer: TemplateFolder = { folderName: "Root", items: [untouched, { ...other, content: "remote edit" }] };
const conflict = { success: false, code: "SAVE_CONFLICT", message: "Stale version" };
const record = (content: TemplateFolder, version = 22, id = "project", accessRole = "OWNER") => ({
  id, title: id, template: "REACT", accessRole, templateFiles: [{ content, version }],
});

beforeEach(() => {
  vi.resetAllMocks();
  useFileExplorer.getState().setPlaygroundId("project");
  useFileExplorer.setState({ templateData: initial, openFiles: [], activeFileId: null, editorContent: "" });
  mocks.load.mockResolvedValue(record(initial, 21));
});
afterEach(cleanup);

async function workspace() {
  const hook = renderHook(id => usePlayground(id), { initialProps: "project" });
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
  return hook;
}

it("reports a partial Save All without marking the conflicting file as saved", async () => {
  const { result } = await workspace();
  const state = useFileExplorer.getState();
  state.openFile(untouched);
  state.openFile(other);
  state.updateFileContent("untouched.txt", "first draft");
  state.updateFileContent("other.txt", "second draft");
  mocks.save.mockResolvedValueOnce({ success: true, data: { version: 22 } }).mockResolvedValueOnce(conflict);
  await act(async () => {
    expect(await saveWorkspaceFiles(result.current.saveTemplateData, vi.fn().mockResolvedValue("synced"))).toBeUndefined();
  });
  expect(mocks.save.mock.calls.map(call => call[2])).toEqual([21, 22]);
  expect(useFileExplorer.getState().openFiles).toMatchObject([
    { id: "untouched.txt", hasUnsavedChanges: false, originalContent: "first draft" },
    { id: "other.txt", hasUnsavedChanges: true, content: "second draft" },
  ]);
  expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining("changed in another session"));
});

it.each(["File", "Folder"])("guards rapid %s confirmation clicks and Enter while pending", async kind => {
  const user = userEvent.setup();
  const pending = deferred<boolean>();
  const callback = vi.fn(() => pending.promise);
  const close = vi.fn();
  render(<DeleteDialog isOpen setIsOpen={close} title={`Delete ${kind}`} onConfirm={callback} />);
  const button = screen.getByRole("button", { name: "Delete" });
  act(() => {
    button.focus();
    fireEvent.click(button);
    fireEvent.click(button);
  });
  await user.keyboard("{Enter}{Enter}");
  expect(callback).toHaveBeenCalledOnce();
  expect(button).toHaveProperty("disabled", true);
  expect(close).not.toHaveBeenCalled();

  await act(async () => pending.resolve(false));
  expect(button).toHaveProperty("disabled", false);
  expect(close).not.toHaveBeenCalled();
  callback.mockResolvedValueOnce(true);
  button.focus();
  await user.keyboard("{Enter}");
  expect(callback).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
});

it("submits one normal folder deletion and scopes the runtime operation to that subtree", async () => {
  const { result } = await workspace();
  const sync = vi.fn().mockResolvedValue("synced");
  const pending = deferred<unknown>();
  mocks.save.mockReturnValue(pending.promise);
  const state = useFileExplorer.getState();
  state.openFile({ ...child, id: "delete-folder/child.txt" });
  await act(async () => {
    const deletion = state.handleDeleteFolder(folder, "", result.current.saveTemplateData, sync);
    state.updateFileContent("delete-folder/child.txt", "newer draft");
    pending.resolve({ success: true, data: { version: 22 } });
    expect(await deletion).toBe(true);
  });
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith("project", { ...initial, items: [untouched, other] }, 21);
  expect(sync).toHaveBeenCalledExactlyOnceWith({ kind: "remove", path: "delete-folder", entries: [
    { kind: "file", path: "delete-folder/child.txt" }, { kind: "directory", path: "delete-folder" },
  ] });
  expect(useFileExplorer.getState().openFiles[0]).toMatchObject({ content: "newer draft", hasUnsavedChanges: true });
  expect(mocks.toast.success).toHaveBeenCalledWith("Deleted folder: delete-folder");
  expect(mocks.load).toHaveBeenCalledOnce();
});

it("rejects overlapping mutations before building a tree and uses the latest confirmed state on explicit retry", async () => {
  const { result } = await workspace();
  const pending = deferred<unknown>();
  mocks.save.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ success: true, data: { version: 23 } });
  const sync = vi.fn().mockResolvedValue("synced");
  const state = useFileExplorer.getState();
  state.openFile(untouched);
  state.updateFileContent("untouched.txt", "draft");
  await act(async () => {
    const deletion = state.handleDeleteFolder(folder, "", result.current.saveTemplateData, sync);
    await saveWorkspaceFiles(result.current.saveTemplateData, sync);
    await state.handleAddFolder({ folderName: "new", items: [] }, "", result.current.saveTemplateData, sync);
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.toast.info).toHaveBeenCalledWith(expect.stringContaining("Try again"));
    pending.resolve({ success: true, data: { version: 22 } });
    await deletion;
    await saveWorkspaceFile(result.current.saveTemplateData, sync);
  });
  const [, latestTree, revision] = mocks.save.mock.calls[1];
  expect(revision).toBe(22);
  expect(lookupTemplatePath(latestTree, "delete-folder").entry).toBeUndefined();
  expect(lookupTemplatePath(latestTree, "untouched.txt").entry).toMatchObject({ content: "draft" });
});

it("reports a confirmed absence, keeps drafts and unrelated remote changes, and never replays the rejection", async () => {
  const { result } = await workspace();
  const state = useFileExplorer.getState();
  for (const [id, file] of [["other.txt", other], ["untouched.txt", untouched], ["delete-folder/child.txt", child]] as const) {
    state.openFile({ ...file, id });
    state.updateFileContent(id, `draft of ${id}`);
  }
  const sync = vi.fn().mockResolvedValue("synced");
  mocks.save.mockResolvedValueOnce(conflict).mockResolvedValueOnce({ success: true, data: { version: 23 } });
  mocks.load.mockResolvedValueOnce(record(newer));
  await act(async () => {
    expect(await state.handleDeleteFolder(folder, "", result.current.saveTemplateData, sync)).toBe(true);
  });
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(sync).not.toHaveBeenCalled();
  expect(mocks.toast.success).not.toHaveBeenCalledWith("Deleted folder: delete-folder");
  expect(mocks.toast.info).toHaveBeenCalledWith(expect.stringContaining("already absent"),
    { description: "Runtime removal was not performed by this request." });
  expect(useFileExplorer.getState().templateData).toEqual(newer);
  expect(useFileExplorer.getState().openFiles.map(file => file.hasUnsavedChanges)).toEqual([true, true, true]);
  await act(async () => {
    await expect(saveWorkspaceFile(result.current.saveTemplateData, sync, "other.txt")).rejects.toThrow("changed or moved");
    await expect(saveWorkspaceFile(result.current.saveTemplateData, sync, "delete-folder/child.txt")).rejects.toThrow("changed or moved");
    expect(mocks.save).toHaveBeenCalledOnce();
    await saveWorkspaceFile(result.current.saveTemplateData, sync, "untouched.txt");
  });
  expect(mocks.save).toHaveBeenLastCalledWith("project", { ...newer, items: [
    { ...untouched, content: "draft of untouched.txt" }, newer.items[1],
  ] }, 22);
});

it.each([
  ["target remains", folder],
  ["same type with new contents", { folderName: folder.folderName, items: [other] }],
  ["another type at the same path", { filename: folder.folderName, fileExtension: "", content: "replacement" }],
] as [string, TemplateItem][])("keeps the conflict when %s", async (_case, replacement) => {
  const { result } = await workspace();
  mocks.load.mockResolvedValueOnce(record({ ...newer, items: [...newer.items, replacement] }));
  mocks.save.mockResolvedValueOnce(conflict);
  const sync = vi.fn();
  await act(async () => useFileExplorer.getState().handleDeleteFolder(folder, "", result.current.saveTemplateData, sync));
  const tree = useFileExplorer.getState().templateData;
  expect(tree && lookupTemplatePath(tree, "delete-folder").entry).toEqual(replacement);
  expect(mocks.toast.error).toHaveBeenCalledWith("Workspace changed. Review the saved folder before deleting it.");
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(sync).not.toHaveBeenCalled();
});

it.each([
  ["read failure", undefined],
  ["wrong workspace", record(newer, 22, "other-project")],
  ["stale revision", record(newer, 21)],
  ["lost edit permission", record(newer, 22, "project", "VIEWER")],
])("reports an unresolved deletion after %s", async (_case, latest) => {
  const { result } = await workspace();
  if (latest) mocks.load.mockResolvedValueOnce(latest);
  else mocks.load.mockRejectedValueOnce(new Error("Read failed"));
  mocks.save.mockResolvedValueOnce(conflict);
  const sync = vi.fn();
  await act(async () => {
    expect(await useFileExplorer.getState().handleDeleteFolder(folder, "", result.current.saveTemplateData, sync)).toBe(false);
  });
  expect(useFileExplorer.getState().templateData).toBe(initial);
  expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining("Could not verify"));
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(sync).not.toHaveBeenCalled();
});

it("treats a replaced ancestor as a conflict even if the exact child is unreachable", async () => {
  const { result } = await workspace();
  mocks.load.mockResolvedValueOnce(record({ ...newer, items: [
    ...newer.items, { filename: folder.folderName, fileExtension: "", content: "replacement" },
  ] }));
  mocks.save.mockResolvedValueOnce(conflict);
  const sync = vi.fn();
  await act(async () => useFileExplorer.getState().handleDeleteFile(child, "delete-folder", result.current.saveTemplateData, sync));
  expect(mocks.toast.error).toHaveBeenCalledWith("Workspace changed. Review the saved file before deleting it.");
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(sync).not.toHaveBeenCalled();
});

it("rejects an unnormalized reconciliation path before issuing any action", async () => {
  const { result } = await workspace();
  await act(async () => {
    await expect(result.current.saveTemplateData(initial, { path: "delete-folder/../other.txt" })).rejects.toThrow();
  });
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.load).toHaveBeenCalledOnce();
});

it("does not adopt a newer readback revision for a different submitted tree", async () => {
  const { result } = await workspace();
  mocks.save.mockResolvedValueOnce({ success: true, data: { version: 23 } }).mockResolvedValueOnce(conflict);
  await act(async () => {
    await result.current.saveTemplateData(initial);
    await expect(result.current.saveTemplateData(initial)).rejects.toThrow("SAVE_CONFLICT");
  });
  expect(mocks.save).toHaveBeenLastCalledWith("project", initial, 22);
  expect(mocks.load).toHaveBeenCalledOnce();
});

it("ignores a previous workspace's reconciliation after navigation", async () => {
  const hook = await workspace();
  const read = deferred<unknown>();
  mocks.load.mockReturnValueOnce(read.promise);
  mocks.save.mockResolvedValueOnce(conflict);
  const sync = vi.fn();
  const deletion = useFileExplorer.getState().handleDeleteFolder(folder, "", hook.result.current.saveTemplateData, sync);
  await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));

  mocks.load.mockResolvedValueOnce(record(newer, 7, "another"));
  useFileExplorer.getState().setPlaygroundId("another");
  useFileExplorer.getState().setTemplateData(newer);
  hook.rerender("another");
  await waitFor(() => expect(hook.result.current.playgroundData?.id).toBe("another"));
  await act(async () => {
    read.resolve(record({ ...initial, items: [] }));
    expect(await deletion).toBe(false);
  });
  expect(useFileExplorer.getState().templateData).toBe(newer);
  expect(hook.result.current.templateData).toEqual(newer);
  expect(sync).not.toHaveBeenCalled();
  expect(mocks.save).toHaveBeenCalledOnce();
});
