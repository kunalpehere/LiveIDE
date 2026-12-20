import { useCallback, useEffect, useRef, useState } from "react";
import { useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import type { TemplateFolder } from "@/features/playground/libs/path-to-json";
import { formatFilename } from "@/features/playground/libs/filename";
import { transformToWebContainerFormat } from "./transformer";
import { isDependencyInput, projectFiles } from "../service/dependency-inputs";
import type { RuntimePhase } from "../service/webContainerService";
import type { RuntimeSync } from "../service/runtime-filesystem";

export const LIVE_PREVIEW_DELAY_MS = 500;

// Resolve drafts by their path IDs, including files with identical basenames.
export function draftTemplate(template: TemplateFolder, projectId: string): TemplateFolder {
  const state = useFileExplorer.getState();
  const drafts = new Map(state.playgroundId === projectId ? state.openFiles.map(file => [file.id, file]) : []);
  const visit = (folder: TemplateFolder, prefix = ""): TemplateFolder => ({ ...folder,
    items: folder.items.map(item => {
      if ("folderName" in item) return visit(item, prefix + item.folderName + "/");
      const path = prefix + formatFilename(item.filename, item.fileExtension);
      const draft = drafts.get(path);
      return draft && draft.originalContent === item.content ? { ...item, content: draft.content } : item;
    }),
  });
  return visit(template);
}

export function useLivePreview({ projectId, template, mountSnapshot, phase, enabled, canEdit, writeFile, restart }: {
  projectId: string; template: TemplateFolder | null; phase: RuntimePhase; enabled: boolean; canEdit: boolean;
  mountSnapshot?: TemplateFolder | null;
  writeFile: (path: string, content: string) => Promise<RuntimeSync | void>;
  restart: (template: TemplateFolder) => Promise<void>;
}) {
  const [status, setStatus] = useState<"idle" | "pending" | "synced" | "incomplete" | "error">("idle");
  const applied = useRef(new Map<string, string>());
  const generation = useRef(0);
  const mountedDraft = useRef<TemplateFolder | null>(null);
  const baselineRun = useRef<{projectId: string; phase: RuntimePhase} | null>(null);
  useEffect(() => { mountedDraft.current = null; }, [projectId, template]);
  useEffect(() => {
    // Saving one file changes the template reference but does not remount a
    // ready runtime. Keep knowledge of other already-previewed drafts.
    if (baselineRun.current?.projectId === projectId && baselineRun.current.phase === phase) return;
    baselineRun.current = {projectId, phase};
    const baseline = mountSnapshot ?? mountedDraft.current ?? template;
    applied.current = baseline ? projectFiles(transformToWebContainerFormat(baseline)) : new Map();
    generation.current += 1;
  }, [projectId, template, mountSnapshot, phase]);

  const sync = useCallback(async () => {
    if (!template || phase !== "ready" || !canEdit) return false;
    const token = generation.current;
    const explorerTree = useFileExplorer.getState().templateData;
    const files = projectFiles(transformToWebContainerFormat(draftTemplate(template, projectId)));
    const isCurrent = () => token === generation.current &&
      explorerTree === useFileExplorer.getState().templateData && useFileExplorer.getState().playgroundId === projectId;
    let complete = true;
    for (const [path, content] of files) {
      if (!isCurrent()) return false;
      // Dependency/config edits require an explicit Save or Run/Restart.
      if (isDependencyInput(path) || applied.current.get(path) === content) continue;
      const result = await writeFile(path, content);
      if (!isCurrent()) return false;
      if (result === "unavailable" || result === "pending") { complete = false; continue; }
      applied.current.set(path, content);
    }
    return complete;
  }, [template, phase, canEdit, projectId, writeFile]);

  useEffect(() => {
    if (!enabled || !canEdit || phase !== "ready" || !template) return;
    let active = true;
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (useFileExplorer.getState().playgroundId !== projectId) return;
      const requested = ++revision;
      clearTimeout(timer);
      setStatus("pending");
      timer = setTimeout(() => {
        void sync().then(
          complete => { if (active && requested === revision) setStatus(complete ? "synced" : "incomplete"); },
          () => { if (active && requested === revision) setStatus("error"); },
        );
      }, LIVE_PREVIEW_DELAY_MS);
    };
    const unsubscribe = useFileExplorer.subscribe(schedule);
    schedule();
    return () => { active = false; clearTimeout(timer); unsubscribe(); generation.current += 1; };
  }, [enabled, canEdit, phase, template, projectId, sync]);

  const run = useCallback(async (forceRestart = false) => {
    if (!template || !canEdit) return;
    const snapshot = draftTemplate(template, projectId);
    const saved = projectFiles(transformToWebContainerFormat(template));
    const files = projectFiles(transformToWebContainerFormat(snapshot));
    const dependenciesChanged = [...files].some(([path, content]) => isDependencyInput(path) && saved.get(path) !== content);
    if (forceRestart || phase !== "ready" || dependenciesChanged) {
      mountedDraft.current = snapshot;
      await restart(snapshot);
    }
    else {
      const token = generation.current;
      const complete = await sync();
      if (token === generation.current) setStatus(complete ? "synced" : "incomplete");
    }
  }, [template, canEdit, projectId, phase, restart, sync]);
  return { run, status: enabled && phase === "ready" ? status : "idle" };
}
