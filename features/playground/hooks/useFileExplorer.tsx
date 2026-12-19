import { create } from "zustand";

import { toast } from "sonner";
import { TemplateFile, TemplateFolder } from "../types";
import { generateFileId, joinTemplateFilePath, lookupTemplatePath, normalizeRelativePath } from "../libs";
import { formatFilename, validateFilename } from "../libs/filename";
import { isWithinPath, RuntimeFilesystemError, type ExplorerRuntimeOperation, type RuntimeEntry,
  type RuntimeSync } from "@/features/webcontainers/service/runtime-filesystem";
import { type DeletionReconciliation, type SaveTemplate, WorkspaceSaveCancelled } from "./workspace-mutation";

type SyncExplorer = (operation: ExplorerRuntimeOperation) => Promise<RuntimeSync | void>;

interface FileExplorerState {
  navigationVersion: number;
  workspaceGeneration: number;
  playgroundId: string;
  templateData: TemplateFolder | null;
  openFiles: OpenFile[];
  activeFileId: string | null;
  editorContent: string;

  // Actions
  setPlaygroundId: (id: string) => void;
  setTemplateData: (data: TemplateFolder | null) => void;
  setEditorContent: (content: string) => void;
  setOpenFiles: (files: OpenFile[]) => void;
  setActiveFileId: (fileId: string | null) => void;
  openFile: (file: TemplateFile & { id?: string }, origin?: "follow") => void;
  closeFile: (fileId: string) => void;
  closeAllFiles: () => void;
  handleAddFile: (newFile: TemplateFile, parentPath: string, save: SaveTemplate, sync: SyncExplorer) => Promise<void>;
  handleAddFolder: (newFolder: TemplateFolder, parentPath: string, save: SaveTemplate, sync: SyncExplorer) => Promise<void>;
  handleDeleteFile: (file: TemplateFile, parentPath: string, save: SaveTemplate, sync: SyncExplorer) => Promise<boolean>;
  handleDeleteFolder: (folder: TemplateFolder, parentPath: string, save: SaveTemplate, sync: SyncExplorer) => Promise<boolean>;
  handleRenameFile: (
    file: TemplateFile,
    newFilename: string,
    newExtension: string,
    parentPath: string,
    saveTemplateData: SaveTemplate
  ) => Promise<void>;
  handleRenameFolder: (
    folder: TemplateFolder,
    newFolderName: string,
    parentPath: string,
    saveTemplateData: SaveTemplate
  ) => Promise<void>;
  updateFileContent: (fileId: string, content: string) => void;
}

interface OpenFile extends TemplateFile {
  id: string;
  hasUnsavedChanges: boolean;
  content: string;
  originalContent: string;
}

function findParentFolder(root: TemplateFolder, path: string): TemplateFolder | undefined {
  let folder = root;
  for (const segment of normalizeRelativePath(path).split("/").filter(Boolean)) {
    const child = folder.items.find((item): item is TemplateFolder =>
      "folderName" in item && item.folderName === segment);
    if (!child) return;
    folder = child;
  }
  return folder;
}

function hasSiblingName(folder: TemplateFolder, name: string, exceptIndex = -1): boolean {
  return folder.items.some((item, index) => index !== exceptIndex &&
    ("folderName" in item ? item.folderName : formatFilename(item.filename, item.fileExtension)) === name);
}

type TreeEntry = TemplateFile | TemplateFolder;

function entryName(entry: TreeEntry) {
  return "folderName" in entry ? entry.folderName : formatFilename(entry.filename, entry.fileExtension);
}

function entryPath(parent: string, name: string) {
  return [normalizeRelativePath(parent), name].filter(Boolean).join("/");
}

function authorizedRemoval(path: string, entry: TreeEntry): RuntimeEntry[] {
  if ("filename" in entry) return [{ path, kind: "file" }];
  return [
    ...entry.items.flatMap(child => authorizedRemoval(entryPath(path, entryName(child)), child)),
    { path, kind: "directory" },
  ];
}

export async function reportRuntimeOutcome(message: string, sync: () => Promise<RuntimeSync | void>, isCurrent = () => true, announceSuccess = true) {
  try {
    const result = await sync();
    if (!isCurrent()) return;
    if (result === "pending" || result === "unavailable") {
      if (announceSuccess) toast.info(message, { description: `Runtime sync is ${result}.` });
      return false;
    }
    if (announceSuccess) toast.success(message);
    return true;
  } catch (error) {
    if (!isCurrent()) return;
    console.error("Runtime synchronization failed:", error);
    const description = error instanceof RuntimeFilesystemError ? error.message : "Runtime sync failed.";
    toast.warning(message, { description });
    return false;
  }
}

const pendingMutations = new Set<string>();
export const isWorkspaceMutationPending = (projectId: string) => pendingMutations.has(projectId);

export async function runWorkspaceMutation<T>(
  operation: (isCurrent: () => boolean) => Promise<T>,
  expectedProject?: string,
): Promise<T | undefined> {
  const { playgroundId, workspaceGeneration } = useFileExplorer.getState();
  if (expectedProject !== undefined && expectedProject !== playgroundId) return;
  if (pendingMutations.has(playgroundId)) {
    toast.info("Another workspace change is in progress. Try again once it finishes.");
    return;
  }
  pendingMutations.add(playgroundId);
  try {
    return await operation(() => {
      const current = useFileExplorer.getState();
      return current.playgroundId === playgroundId && current.workspaceGeneration === workspaceGeneration;
    });
  } finally {
    pendingMutations.delete(playgroundId);
  }
}

async function createEntry(entry: TreeEntry, parentPath: string, save: SaveTemplate, sync: SyncExplorer, isCurrent: () => boolean) {
  const { templateData } = useFileExplorer.getState();
  if (!templateData) return;
  const next = structuredClone(templateData);
  const parent = findParentFolder(next, parentPath);
  if (!parent) { toast.error("The destination folder no longer exists."); return; }

  const name = entryName(entry);
  const isFile = "filename" in entry;
  const kind = isFile ? "file" : "folder";
  const error = isFile ? validateFilename(entry.filename, entry.fileExtension) : validateFilename(name, "");
  if (error) { toast.error(error); return; }
  if (hasSiblingName(parent, name)) { toast.error(`"${name}" already exists in this folder.`); return; }

  const path = entryPath(parentPath, name);
  parent.items.push(entry);
  try {
    await save(next);
  } catch (error) {
    if (!isCurrent() || error instanceof WorkspaceSaveCancelled) return;
    console.error(`Error creating ${kind}:`, error);
    toast.error(`Failed to create ${kind}`);
    return;
  }

  if (!isCurrent()) return;
  const state = useFileExplorer.getState();
  state.setTemplateData(next);
  if (isFile) state.openFile({ ...entry, id: path });
  const operation: ExplorerRuntimeOperation = isFile
    ? { kind: "create-file", path, content: entry.content || "" }
    : { kind: "create-directory", path };
  await reportRuntimeOutcome(`Created ${kind}: ${name}`, () => sync(operation), isCurrent);
}

function reconcileExplorerTree(tree: TemplateFolder) {
  const state = useFileExplorer.getState();
  state.setTemplateData(tree);
  for (const file of state.openFiles) {
    const { entry } = lookupTemplatePath(tree, file.id);
    if ((!entry || !("filename" in entry)) && !file.hasUnsavedChanges) state.closeFile(file.id);
  }
  const current = useFileExplorer.getState();
  const openFiles = current.openFiles.map(file => {
    const { entry } = lookupTemplatePath(tree, file.id);
    if (!entry || !("filename" in entry) || (file.hasUnsavedChanges && file.content !== entry.content)) return file;
    return { ...file, ...entry, originalContent: entry.content, hasUnsavedChanges: false };
  });
  useFileExplorer.setState({
    openFiles,
    editorContent: openFiles.find(file => file.id === current.activeFileId)?.content ?? current.editorContent,
  });
}

async function deleteEntry(
  entry: TreeEntry, parentPath: string, save: SaveTemplate, sync: SyncExplorer, isCurrent: () => boolean,
) {
  const { templateData, openFiles } = useFileExplorer.getState();
  if (!templateData) return false;
  const next = structuredClone(templateData);
  const parent = findParentFolder(next, parentPath);
  if (!parent) return false;

  const name = entryName(entry);
  const isFile = "filename" in entry;
  const kind = isFile ? "file" : "folder";
  const index = parent.items.findIndex(item => ("filename" in item) === isFile && entryName(item) === name);
  if (index < 0) return false;
  const [removed] = parent.items.splice(index, 1);
  const path = entryPath(parentPath, name);

  let resolved: DeletionReconciliation | void;
  try {
    resolved = await save(next, { path });
  } catch (error) {
    if (!isCurrent() || error instanceof WorkspaceSaveCancelled) return false;
    console.error(`Error deleting ${kind}:`, error);
    toast.error(`Failed to delete ${kind}`);
    return false;
  }
  if (!isCurrent()) return false;
  if (resolved) {
    if (resolved.status === "unresolved") {
      toast.error(`Could not verify the saved ${kind} after a version conflict. Reload before retrying.`);
      return false;
    }
    reconcileExplorerTree(resolved.tree);
    if (resolved.status === "already-absent") {
      toast.info(`${isFile ? "File" : "Folder"} already absent from the saved workspace: ${name}`, {
        description: "Runtime removal was not performed by this request.",
      });
      return true;
    }
    toast.error(`Workspace changed. Review the saved ${kind} before deleting it.`);
    // Close this confirmation so a replacement requires a fresh selection.
    return true;
  }

  const state = useFileExplorer.getState();
  state.setTemplateData(next);
  for (const file of state.openFiles) {
    if (!(isFile ? file.id === path : isWithinPath(file.id, path))) continue;
    const previous = openFiles.find(openFile => openFile.id === file.id);
    if (file.hasUnsavedChanges && file.content !== previous?.content) continue;
    state.closeFile(file.id);
  }
  await reportRuntimeOutcome(`Deleted ${kind}: ${name}`, () =>
    sync({ kind: "remove", path, entries: authorizedRemoval(path, removed) }), isCurrent);
  return isCurrent();
}

export const useFileExplorer = create<FileExplorerState>((set, get) => ({
  navigationVersion: 0,
  workspaceGeneration: 0,
  templateData: null,
  playgroundId: "",
  openFiles: [] satisfies OpenFile[],
  activeFileId: null,
  editorContent: "",

  setTemplateData: (data) => set({ templateData: data }),
  setPlaygroundId(id) {
    set(state => state.playgroundId === id ? state : {
      playgroundId: id, workspaceGeneration: state.workspaceGeneration + 1,
      templateData: null, openFiles: [], activeFileId: null, editorContent: "",
    });
  },
  setEditorContent: (content) => set({ editorContent: content }),
  setOpenFiles: (files) => set({ openFiles: files }),
  setActiveFileId: (fileId) => set(state => ({ activeFileId: fileId, navigationVersion: state.navigationVersion + 1 })),

  openFile: (file, origin) => {
    if (origin !== "follow") set(state => ({ navigationVersion: state.navigationVersion + 1 }));
    const fileId = generateFileId(file, get().templateData!);
    const { openFiles } = get();
    const existingFile = openFiles.find((f) => f.id === fileId);

    if (existingFile) {
      set({ activeFileId: fileId, editorContent: existingFile.content });
      return;
    }

    const newOpenFile: OpenFile = {
      ...file,
      id: fileId,
      hasUnsavedChanges: false,
      content: file.content || "",
      originalContent: file.content || "",
    };

    set((state) => ({
      openFiles: [...state.openFiles, newOpenFile],
      activeFileId: fileId,
      editorContent: file.content || "",
    }));
  },

  closeFile: (fileId) => {
    set(state => ({ navigationVersion: state.navigationVersion + 1 }));
    const { openFiles, activeFileId } = get();
    const newFiles = openFiles.filter((f) => f.id !== fileId);
    
    // If we're closing the active file, switch to another file or clear active
    let newActiveFileId = activeFileId;
    let newEditorContent = get().editorContent;
    
    if (activeFileId === fileId) {
      if (newFiles.length > 0) {
        // Switch to the last file in the list
        const lastFile = newFiles[newFiles.length - 1];
        newActiveFileId = lastFile.id;
        newEditorContent = lastFile.content;
      } else {
        // No files left
        newActiveFileId = null;
        newEditorContent = "";
      }
    }

    set({
      openFiles: newFiles,
      activeFileId: newActiveFileId,
      editorContent: newEditorContent,
    });
  },

  closeAllFiles: () => {
    set({
      navigationVersion: get().navigationVersion + 1,
      openFiles: [],
      activeFileId: null,
      editorContent: "",
    });
  },

  handleAddFile: (file, parentPath, save, sync) =>
    runWorkspaceMutation(isCurrent => createEntry(file, parentPath, save, sync, isCurrent)),
  handleAddFolder: (folder, parentPath, save, sync) =>
    runWorkspaceMutation(isCurrent => createEntry(folder, parentPath, save, sync, isCurrent)),
  handleDeleteFile: async (file, parentPath, save, sync) =>
    (await runWorkspaceMutation(isCurrent => deleteEntry(file, parentPath, save, sync, isCurrent))) ?? false,
  handleDeleteFolder: async (folder, parentPath, save, sync) =>
    (await runWorkspaceMutation(isCurrent => deleteEntry(folder, parentPath, save, sync, isCurrent))) ?? false,

  handleRenameFile: (
    file,
    newFilename,
    newExtension,
    parentPath,
    saveTemplateData
  ) => runWorkspaceMutation(async isCurrent => {
    const { templateData, openFiles, activeFileId } = get();
    if (!templateData) return;

    const error = validateFilename(newFilename, newExtension);
    if (error) { toast.error(error); return; }

    const name = formatFilename(newFilename, newExtension);
    const oldFileId = joinTemplateFilePath(parentPath, file.filename, file.fileExtension);
    const newFileId = joinTemplateFilePath(parentPath, newFilename, newExtension);
    if (oldFileId === newFileId) return;

    try {
      const updatedTemplateData = JSON.parse(
        JSON.stringify(templateData)
      ) as TemplateFolder;
      const currentFolder = findParentFolder(updatedTemplateData, parentPath);
      if (!currentFolder) { toast.error("The destination folder no longer exists."); return; }

      const fileIndex = currentFolder.items.findIndex(
        (item) =>
          "filename" in item &&
          item.filename === file.filename &&
          item.fileExtension === file.fileExtension
      );

      if (fileIndex !== -1) {
        if (hasSiblingName(currentFolder, name, fileIndex)) { toast.error(`"${name}" already exists in this folder.`); return; }
        const updatedFile = {
          ...currentFolder.items[fileIndex],
          filename: newFilename,
          fileExtension: newExtension,
        } as TemplateFile;
        currentFolder.items[fileIndex] = updatedFile;

        // Update open files with new ID and names
        const updatedOpenFiles = openFiles.map((f) =>
          f.id === oldFileId
            ? {
                ...f,
                id: newFileId,
                filename: newFilename,
                fileExtension: newExtension,
              }
            : f
        );

        set({
          templateData: updatedTemplateData,
          openFiles: updatedOpenFiles,
          activeFileId: activeFileId === oldFileId ? newFileId : activeFileId,
        });

        try {
          await saveTemplateData(updatedTemplateData);
        } catch (error) {
          if (!isCurrent()) return;
          set(state => state.templateData !== updatedTemplateData ? state : {
            templateData,
            activeFileId: state.activeFileId === newFileId ? oldFileId : state.activeFileId,
            openFiles: state.openFiles.map(openFile => openFile.id === newFileId ? {
              ...openFile,
              id: oldFileId,
              filename: file.filename,
              fileExtension: file.fileExtension,
            } : openFile),
          });
          throw error;
        }
        if (isCurrent()) toast.success(`Renamed file to: ${name}`);
      }
    } catch (error) {
      if (!isCurrent() || error instanceof WorkspaceSaveCancelled) return;
      console.error("Error renaming file:", error);
      toast.error("Failed to rename file");
    }
  }),

  handleRenameFolder: (folder, newFolderName, parentPath, saveTemplateData) => runWorkspaceMutation(async isCurrent => {
    const { templateData } = get();
    if (!templateData) return;

    try {
      const updatedTemplateData = JSON.parse(
        JSON.stringify(templateData)
      ) as TemplateFolder;
      const currentFolder = findParentFolder(updatedTemplateData, parentPath);
      if (!currentFolder) { toast.error("The destination folder no longer exists."); return; }

      const folderIndex = currentFolder.items.findIndex(
        (item) => "folderName" in item && item.folderName === folder.folderName
      );

      if (folderIndex !== -1) {
        if (hasSiblingName(currentFolder, newFolderName, folderIndex)) {
          toast.error(`"${newFolderName}" already exists in this folder.`);
          return;
        }
        const updatedFolder = {
          ...currentFolder.items[folderIndex],
          folderName: newFolderName,
        } as TemplateFolder;
        currentFolder.items[folderIndex] = updatedFolder;

        await saveTemplateData(updatedTemplateData);
        if (!isCurrent()) return;
        const oldPath = entryPath(parentPath, folder.folderName);
        const newPath = entryPath(parentPath, newFolderName);
        const renamedPath = (id: string) => id.startsWith(`${oldPath}/`)
          ? `${newPath}${id.slice(oldPath.length)}` : id;
        set(state => ({
          templateData: updatedTemplateData,
          openFiles: state.openFiles.map(file => {
            const id = renamedPath(file.id);
            return id === file.id ? file : { ...file, id };
          }),
          activeFileId: state.activeFileId ? renamedPath(state.activeFileId) : state.activeFileId,
        }));
        toast.success(`Renamed folder to: ${newFolderName}`);
      }
    } catch (error) {
      if (!isCurrent() || error instanceof WorkspaceSaveCancelled) return;
      console.error("Error renaming folder:", error);
      toast.error("Failed to rename folder");
    }
  }),

  updateFileContent: (fileId, content) => {
    set((state) => ({
      openFiles: state.openFiles.map((file) =>
        file.id === fileId
          ? {
              ...file,
              content,
              hasUnsavedChanges: content !== file.originalContent,
            }
          : file
      ),
      editorContent:
        fileId === state.activeFileId ? content : state.editorContent,
    }));
  },
}));
