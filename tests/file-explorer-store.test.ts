import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import { saveWorkspaceFile, saveWorkspaceFiles } from "@/features/playground/hooks/workspace-save";
import { RuntimeFilesystemError } from "@/features/webcontainers/service/runtime-filesystem";
import { toast } from "sonner";
import { deferred } from "./fixtures/webcontainer";

const file = { filename: "App", fileExtension: "tsx", content: "original" };
const template = { folderName: "Root", items: [{ folderName: "src", items: [file] }] };

beforeEach(() => {
  vi.clearAllMocks();
  useFileExplorer.setState({
    playgroundId: "project-one", templateData: template, openFiles: [],
    activeFileId: null, editorContent: "",
  });
});

describe("durable changes and runtime synchronization", () => {
  const rootFile = { filename: "Dockerfile", fileExtension: "", content: "" };
  const hidden = { filename: ".gitignore", fileExtension: "", content: "" };

  it("rekeys only the renamed folder's open drafts after persistence", async () => {
    const folder = { folderName: "src", items: [rootFile] };
    useFileExplorer.setState({ templateData: { folderName: "Root", items: [
      folder, { folderName: "src-other", items: [rootFile] },
    ] } });
    const state = useFileExplorer.getState();
    state.openFile({ ...rootFile, id: "src-other/Dockerfile" });
    state.openFile({ ...rootFile, id: "src/Dockerfile" });
    const persistence = deferred<void>();
    const rename = state.handleRenameFolder(folder, "renamed", "", () => persistence.promise);
    expect(useFileExplorer.getState().activeFileId).toBe("src/Dockerfile");
    state.updateFileContent("src/Dockerfile", "edited while saving");
    persistence.resolve();
    await rename;
    expect(useFileExplorer.getState().activeFileId).toBe("renamed/Dockerfile");
    expect(useFileExplorer.getState().openFiles).toMatchObject([
      { id: "src-other/Dockerfile", content: "" },
      { id: "renamed/Dockerfile", content: "edited while saving", hasUnsavedChanges: true },
    ]);
  });

  it("deletes only the selected path after persistence and preserves the duplicate-basename draft", async () => {
    useFileExplorer.setState({ templateData: { folderName: "Root", items: [
      rootFile, { folderName: "nested", items: [{ ...rootFile }] },
    ] } });
    const state = useFileExplorer.getState();
    state.openFile({ ...rootFile, id: "Dockerfile" });
    state.openFile({ ...rootFile, id: "nested/Dockerfile" });
    state.updateFileContent("nested/Dockerfile", "draft");
    const persistence = deferred<void>();
    const save = vi.fn(() => persistence.promise);
    const sync = vi.fn(async () => undefined);

    const deletion = state.handleDeleteFile(rootFile, "", save, sync);
    expect(sync).not.toHaveBeenCalled();
    persistence.resolve();
    await deletion;
    expect(sync).toHaveBeenCalledWith({ kind: "remove", path: "Dockerfile", entries: [
      { kind: "file", path: "Dockerfile" },
    ] });
    expect(useFileExplorer.getState().openFiles).toMatchObject([
      { id: "nested/Dockerfile", content: "draft", hasUnsavedChanges: true },
    ]);
  });

  it("passes only the persisted selected subtree and safely handles a runtime deletion failure", async () => {
    const folder = { folderName: "remove-me", items: [hidden, { folderName: "empty", items: [] }] };
    useFileExplorer.setState({ templateData: { folderName: "Root", items: [rootFile, folder] } });
    const sync = vi.fn().mockRejectedValue(new Error("Directory not empty"));
    const save = vi.fn(async () => undefined);
    await useFileExplorer.getState().handleDeleteFolder({ ...folder, items: [] }, "", save, sync);
    expect(save).toHaveBeenCalledOnce();
    expect(sync).toHaveBeenCalledWith({ kind: "remove", path: "remove-me", entries: [
      { path: "remove-me/.gitignore", kind: "file" },
      { path: "remove-me/empty", kind: "directory" },
      { path: "remove-me", kind: "directory" },
    ] });
    expect(useFileExplorer.getState().templateData?.items).toEqual([rootFile]);
    expect(toast.warning).toHaveBeenCalledWith("Deleted folder: remove-me", { description: "Runtime sync failed." });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does not change the runtime, tree, or deleted-file draft when persistence rejects", async () => {
    const state = useFileExplorer.getState();
    state.openFile(file);
    state.updateFileContent("src/App.tsx", "pending");
    const save = vi.fn().mockRejectedValue(new Error("Save conflict"));
    const sync = vi.fn();
    await state.handleDeleteFolder(template.items[0], "", save, sync);
    await state.handleAddFolder({ folderName: "new", items: [] }, "", save, sync);
    expect(sync).not.toHaveBeenCalled();
    expect(useFileExplorer.getState().templateData).toBe(template);
    expect(useFileExplorer.getState().openFiles[0]).toMatchObject({ content: "pending", hasUnsavedChanges: true });
    expect(toast.error).toHaveBeenCalledWith("Failed to delete folder");
    expect(toast.error).toHaveBeenCalledWith("Failed to create folder");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps a persisted dotfile open and separates failure, pending and unavailable notifications", async () => {
    const save = vi.fn(async () => undefined);
    const sync = vi.fn().mockRejectedValueOnce(new Error("Runtime conflict"))
      .mockResolvedValueOnce("pending").mockResolvedValueOnce("unavailable");
    const state = useFileExplorer.getState();
    await state.handleAddFile(hidden, "", save, sync);
    await state.handleAddFolder({ folderName: "pending", items: [] }, "", save, sync);
    await state.handleAddFile(rootFile, "", save, sync);
    expect(save).toHaveBeenCalledTimes(3);
    expect(useFileExplorer.getState().openFiles.map(file => file.id)).toEqual([".gitignore", "Dockerfile"]);
    expect(toast.warning).toHaveBeenCalledWith("Created file: .gitignore", { description: "Runtime sync failed." });
    expect(toast.info).toHaveBeenCalledWith("Created folder: pending", { description: "Runtime sync is pending." });
    expect(toast.info).toHaveBeenCalledWith("Created file: Dockerfile", { description: "Runtime sync is unavailable." });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("reports transport and path conflicts after persistence without retrying the save", async () => {
    const save = vi.fn(async () => undefined);
    const sync = vi.fn()
      .mockRejectedValueOnce(new RuntimeFilesystemError("transport", "Runtime filesystem helper did not complete."))
      .mockRejectedValueOnce(new RuntimeFilesystemError("conflict", "Runtime path already exists."));
    const { handleAddFolder } = useFileExplorer.getState();
    await handleAddFolder({ folderName: "slow", items: [] }, "", save, sync);
    await handleAddFolder({ folderName: "conflicting", items: [] }, "", save, sync);
    expect(save).toHaveBeenCalledTimes(2);
    expect(toast.warning).toHaveBeenCalledWith("Created folder: slow", {
      description: "Runtime filesystem helper did not complete.",
    });
    expect(toast.warning).toHaveBeenCalledWith("Created folder: conflicting", {
      description: "Runtime path already exists.",
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("saves only the active file, preserves a newer draft and reports a runtime failure after persistence", async () => {
    const state = useFileExplorer.getState();
    state.openFile(file);
    state.updateFileContent("src/App.tsx", "saving");
    const persistence = deferred<void>();
    const save = vi.fn(() => persistence.promise);
    const write = vi.fn().mockRejectedValue(new Error("Runtime conflict"));
    const pending = saveWorkspaceFile(save, write, undefined, true);
    state.updateFileContent("src/App.tsx", "newer draft");
    expect(write).not.toHaveBeenCalled();
    persistence.resolve();
    await pending;
    expect(useFileExplorer.getState().templateData?.items[0]).toMatchObject({ items: [{ content: "saving" }] });
    expect(useFileExplorer.getState().openFiles[0]).toMatchObject({
      originalContent: "saving", content: "newer draft", hasUnsavedChanges: true,
    });
    expect(write).toHaveBeenCalledExactlyOnceWith("src/App.tsx", "newer draft");
    expect(toast.warning).toHaveBeenCalledWith("Saved App.tsx", { description: "Runtime sync failed." });
  });

  it("saves all dirty paths despite one runtime failure and leaves failed durable drafts dirty", async () => {
    useFileExplorer.setState({ templateData: { folderName: "Root", items: [
      { folderName: "src", items: [file] }, { ...file },
    ] } });
    const state = useFileExplorer.getState();
    state.openFile({ ...file, id: "src/App.tsx" });
    state.openFile({ ...file, id: "App.tsx" });
    state.updateFileContent("src/App.tsx", "nested draft");
    state.updateFileContent("App.tsx", "root draft");
    const save = vi.fn(async () => undefined);
    const write = vi.fn().mockRejectedValueOnce(new Error("Runtime conflict")).mockResolvedValue("synced");
    await saveWorkspaceFiles(save, write);
    expect(write.mock.calls).toEqual([["src/App.tsx", "nested draft"], ["App.tsx", "root draft"]]);
    expect(useFileExplorer.getState().templateData?.items).toMatchObject([
      { items: [{ content: "nested draft" }] }, { content: "root draft" },
    ]);
    expect(useFileExplorer.getState().openFiles.map(file => file.hasUnsavedChanges)).toEqual([false, false]);
    expect(toast.info).toHaveBeenCalledWith("Saved 2 files", { description: "Runtime sync is pending, unavailable, or failed." });
    await saveWorkspaceFiles(save, write);
    expect(save).toHaveBeenCalledTimes(2);
    expect(toast.info).toHaveBeenCalledWith("No unsaved changes");

    state.updateFileContent("App.tsx", "unsaved");
    save.mockRejectedValueOnce(new Error("Save conflict"));
    await saveWorkspaceFiles(save, write);
    expect(write).toHaveBeenCalledTimes(2);
    expect(useFileExplorer.getState().openFiles[1]).toMatchObject({ content: "unsaved", hasUnsavedChanges: true });
    expect(toast.error).toHaveBeenCalledWith("Failed to save some files");
  });
});

describe("file explorer editor state", () => {
  it("opens nested files with a stable path and avoids duplicate tabs", () => {
    useFileExplorer.getState().openFile(file);
    useFileExplorer.getState().openFile(file);
    const state = useFileExplorer.getState();
    expect(state.openFiles).toHaveLength(1);
    expect(state.activeFileId).toBe("src/App.tsx");
    expect(state.editorContent).toBe("original");
  });

  it("tracks unsaved content and clears the editor after closing", () => {
    useFileExplorer.getState().openFile(file);
    useFileExplorer.getState().updateFileContent("src/App.tsx", "changed");
    expect(useFileExplorer.getState().openFiles[0]?.hasUnsavedChanges).toBe(true);
    useFileExplorer.getState().closeFile("src/App.tsx");
    expect(useFileExplorer.getState()).toMatchObject({ openFiles: [], activeFileId: null, editorContent: "" });
  });

  it("restores the original saved-state marker when content is reverted", () => {
    useFileExplorer.getState().openFile(file);
    useFileExplorer.getState().updateFileContent("src/App.tsx", "changed");
    useFileExplorer.getState().updateFileContent("src/App.tsx", "original");
    expect(useFileExplorer.getState().openFiles[0]?.hasUnsavedChanges).toBe(false);
  });

  it("reopens nested duplicate basenames with their own rehydrated content", () => {
    const components = { filename: "button", fileExtension: "tsx", content: 'export const source = "COMPONENTS";' };
    const views = { filename: "button", fileExtension: "tsx", content: 'export const source = "VIEWS_EDITED";' };
    useFileExplorer.setState({
      playgroundId: "project-one",
      templateData: {
        folderName: "Root",
        items: [
          { folderName: "components", items: [components] },
          { folderName: "views", items: [views] },
        ],
      },
      openFiles: [],
      activeFileId: null,
      editorContent: "",
    });

    useFileExplorer.getState().openFile(components);
    expect(useFileExplorer.getState().activeFileId).toBe("components/button.tsx");
    expect(useFileExplorer.getState().editorContent).toBe('export const source = "COMPONENTS";');

    useFileExplorer.getState().openFile(views);
    expect(useFileExplorer.getState().activeFileId).toBe("views/button.tsx");
    expect(useFileExplorer.getState().editorContent).toBe('export const source = "VIEWS_EDITED";');

    useFileExplorer.getState().openFile(components);
    expect(useFileExplorer.getState().editorContent).toBe('export const source = "COMPONENTS";');
  });

  it("renames only the selected duplicate-basename file in its parent path", async () => {
    const components = { filename: "button", fileExtension: "tsx", content: "COMPONENTS" };
    const views = { filename: "button", fileExtension: "tsx", content: "VIEWS" };
    useFileExplorer.setState({
      playgroundId: "project-one",
      templateData: {
        folderName: "Root",
        items: [
          { folderName: "components", items: [components] },
          { folderName: "views", items: [views] },
        ],
      },
      openFiles: [],
      activeFileId: null,
      editorContent: "",
    });
    const saveTemplateData = vi.fn(async () => undefined);

    useFileExplorer.getState().openFile(components);
    await useFileExplorer.getState().handleRenameFile(
      components,
      "card",
      "tsx",
      "components",
      saveTemplateData,
    );

    expect(useFileExplorer.getState().openFiles.map(openFile => openFile.id)).toEqual(["components/card.tsx"]);
    expect(useFileExplorer.getState().templateData?.items[0]).toMatchObject({
      folderName: "components",
      items: [{ filename: "card", fileExtension: "tsx", content: "COMPONENTS" }],
    });
    expect(useFileExplorer.getState().templateData?.items[1]).toMatchObject({
      folderName: "views",
      items: [{ filename: "button", fileExtension: "tsx", content: "VIEWS" }],
    });
  });

  it("creates extensionless files in separate folders and writes their exact runtime paths", async () => {
    const dockerfile = { filename: "Dockerfile", fileExtension: "", content: "" };
    const writeFile = vi.fn(async () => undefined);
    const save = vi.fn(async () => undefined);
    const { handleAddFile } = useFileExplorer.getState();
    await handleAddFile(dockerfile, "", save, writeFile);
    await handleAddFile(dockerfile, "src", save, writeFile);
    expect(writeFile.mock.calls).toEqual([[{ kind: "create-file", path: "Dockerfile", content: "" }], [{ kind: "create-file", path: "src/Dockerfile", content: "" }]]);
    expect(useFileExplorer.getState().openFiles.map(file => file.id)).toEqual(["Dockerfile", "src/Dockerfile"]);
  });

  it("rejects resolved file and folder collisions before saving or changing the tree", async () => {
    const writeFile = vi.fn(async () => undefined);
    const save = vi.fn(async () => undefined);
    const { handleAddFile, handleAddFolder, handleRenameFile, handleRenameFolder } = useFileExplorer.getState();
    const directory = { folderName: "config", items: [] };
    const source = { filename: "Dockerfile", fileExtension: "", content: "original" };
    const root = { folderName: "Root", items: [file, directory, source] };
    useFileExplorer.setState({ templateData: root });

    await handleAddFile({ filename: "App.tsx", fileExtension: "", content: "duplicate" }, "", save, writeFile);
    await handleAddFile({ filename: "config", fileExtension: "", content: "" }, "", save, writeFile);
    await handleRenameFile(source, "App", "tsx", "", save);
    await handleRenameFile(source, "config", "", "", save);
    await handleRenameFile(source, "invalid.", "", "", save);
    await handleAddFolder({ folderName: "Dockerfile", items: [] }, "", save, writeFile);
    await handleRenameFolder(directory, "Dockerfile", "", save);
    expect(save).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(useFileExplorer.getState().templateData).toBe(root);
    expect(toast.error).toHaveBeenCalledWith('"App.tsx" already exists in this folder.');
    expect(toast.error).toHaveBeenCalledWith('"config" already exists in this folder.');
  });

  it("can remove and add an extension on rename while preserving the nested draft", async () => {
    const save = vi.fn(async () => undefined);
    const { openFile, updateFileContent, handleRenameFile } = useFileExplorer.getState();
    openFile(file);
    updateFileContent("src/App.tsx", "draft");
    await handleRenameFile(file, ".gitignore", "", "src", save);
    const { openFiles, activeFileId } = useFileExplorer.getState();
    expect(activeFileId).toBe("src/.gitignore");
    expect(openFiles[0]).toMatchObject({ id: "src/.gitignore", content: "draft", originalContent: "original", hasUnsavedChanges: true });
    await handleRenameFile(openFiles[0], "App", "tsx", "src", save);
    expect(useFileExplorer.getState().activeFileId).toBe("src/App.tsx");
    expect(useFileExplorer.getState().openFiles[0]?.content).toBe("draft");
    expect(save.mock.calls).toHaveLength(2);
  });

  it("resolves sibling names with exact case", async () => {
    const writeFile = vi.fn(async () => undefined);
    const save = vi.fn(async () => undefined);
    await useFileExplorer.getState().handleAddFile(
      { filename: "app", fileExtension: "tsx", content: "" }, "src", save, writeFile,
    );
    expect(writeFile).toHaveBeenCalledWith({ kind: "create-file", path: "src/app.tsx", content: "" });
  });

  it("allows retry after a failed create and restores the old draft path after a failed rename", async () => {
    const dockerfile = { filename: "Dockerfile", fileExtension: "", content: "" };
    const writeFile = vi.fn(async () => undefined);
    const save = vi.fn(async () => undefined).mockRejectedValueOnce(new Error("Save failed"));
    const { handleAddFile, handleRenameFile, updateFileContent } = useFileExplorer.getState();
    await handleAddFile(dockerfile, "src", save, writeFile);
    expect(useFileExplorer.getState().templateData).toBe(template);
    expect(writeFile).not.toHaveBeenCalled();
    await handleAddFile(dockerfile, "src", save, writeFile);
    updateFileContent("src/Dockerfile", "draft");
    save.mockRejectedValueOnce(new Error("Rename failed"));
    await handleRenameFile(dockerfile, "Dockerfile", "txt", "src", save);
    const state = useFileExplorer.getState();
    expect(state.activeFileId).toBe("src/Dockerfile");
    expect(state.openFiles[0]).toMatchObject({ id: "src/Dockerfile", content: "draft", hasUnsavedChanges: true });
    expect(save).toHaveBeenCalledTimes(3);
  });
});
