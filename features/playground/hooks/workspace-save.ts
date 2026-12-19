import { toast } from "sonner";
import { lookupTemplatePath, updateTemplateFileContent } from "../libs";
import { formatFilename } from "../libs/filename";
import type { RuntimeSync } from "@/features/webcontainers/service/runtime-filesystem";
import { isDependencyInput } from "@/features/webcontainers/service/dependency-inputs";
import { reportRuntimeOutcome, runWorkspaceMutation, useFileExplorer } from "./useFileExplorer";
import { type SaveTemplate, WorkspaceSaveCancelled } from "./workspace-mutation";
type WriteRuntime = (path: string, content: string) => Promise<RuntimeSync>;

async function saveFile(save: SaveTemplate, write: WriteRuntime, isCurrent: () => boolean, fileId?: string, livePreview = false, announceSuccess = true) {
  const { activeFileId, openFiles, templateData } = useFileExplorer.getState();
  const file = openFiles.find(candidate => candidate.id === (fileId ?? activeFileId));
  if (!file || !templateData) return;

  const filename = formatFilename(file.filename, file.fileExtension);
  const filePath = file.id;
  const { entry } = lookupTemplatePath(templateData, filePath);
  if (!entry || !("filename" in entry) || (entry.content !== file.originalContent && entry.content !== file.content)) {
    const message = `The saved file changed or moved. Review your draft before saving ${filename}.`;
    toast.error(message);
    throw new Error(message);
  }
  const next = structuredClone(templateData);
  if (!filePath || !updateTemplateFileContent(next, filePath, file.content)) {
    const message = `Could not update path for file: ${filename}`;
    toast.error(message);
    throw new Error(message);
  }

  try {
    await save(next);
  } catch (error) {
    if (!isCurrent() || error instanceof WorkspaceSaveCancelled) return;
    console.error("Error saving file:", error);
    throw error;
  }

  if (!isCurrent()) return;
  const current = useFileExplorer.getState();
  current.setTemplateData(next);
  current.setOpenFiles(current.openFiles.map(openFile => openFile.id === file.id
    ? { ...openFile, originalContent: file.content, hasUnsavedChanges: openFile.content !== file.content }
    : openFile));
  // Preview may already have applied a newer draft while persistence awaited.
  const newerDraft = current.openFiles.find(openFile => openFile.id === file.id)?.content;
  const runtimeContent = livePreview && !isDependencyInput(filePath) ? newerDraft ?? file.content : file.content;
  return reportRuntimeOutcome(`Saved ${filename}`, () => write(filePath, runtimeContent), isCurrent, announceSuccess);
}

export function saveWorkspaceFile(save: SaveTemplate, write: WriteRuntime, fileId?: string, livePreview = false, projectId?: string) {
  return runWorkspaceMutation(isCurrent => saveFile(save, write, isCurrent, fileId, livePreview), projectId);
}

export function saveWorkspaceFiles(save: SaveTemplate, write: WriteRuntime, livePreview = false, projectId?: string, canContinue = () => true) {
  return runWorkspaceMutation(async isCurrent => {
    const { openFiles } = useFileExplorer.getState();
    const dirty = openFiles.filter(file => file.hasUnsavedChanges);
    if (dirty.length === 0) { toast.info("No unsaved changes"); return "saved" as const; }

    let allSynced = true;
    try {
      // Each durable save uses the revision acknowledged by the preceding save.
      for (const file of dirty) {
        if (!isCurrent() || !canContinue()) return;
        const synced = await saveFile(save, write, isCurrent, file.id, livePreview, false);
        if (synced === undefined) return;
        allSynced = allSynced && synced;
      }
      const message = `Saved ${dirty.length} ${dirty.length === 1 ? "file" : "files"}`;
      if (allSynced) toast.success(message);
      else toast.info(message, { description: "Runtime sync is pending, unavailable, or failed." });
      if (isCurrent() && canContinue() && !useFileExplorer.getState().openFiles.some(file => file.hasUnsavedChanges)) return "saved" as const;
    } catch {
      if (isCurrent()) toast.error("Failed to save some files");
    }
  }, projectId);
}
