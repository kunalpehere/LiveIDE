"use client";

import { useEffect, useRef, useState } from "react";
import { runWorkspaceMutation, useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import { lookupTemplatePath } from "@/features/playground/libs";
import type { TemplateFolder } from "@/features/playground/types";
import { draftTemplate } from "@/features/webcontainers/hooks/useLivePreview";
import {
  commitProject, InvalidProjectRecord, loadDraft, loadProject, StaleProjectRecord, writeDraft,
  type Draft, type ProjectView,
} from "./project-storage";

export const projectId = "portfolio-react-ts";
const starterView: ProjectView = { openPaths: ["src/App.tsx"], activePath: "src/App.tsx" };

function openView(tree: TemplateFolder, view: ProjectView, edits: Draft["edits"] = []) {
  useFileExplorer.getState().setPlaygroundId("");
  const explorer = useFileExplorer.getState();
  explorer.setPlaygroundId(projectId);
  explorer.setTemplateData(tree);
  for (const path of new Set([...view.openPaths, ...edits.map(edit => edit.path)])) {
    const { entry } = lookupTemplatePath(tree, path);
    if (entry && "filename" in entry) explorer.openFile({ ...entry, id: path });
  }
  for (const { path, content } of edits) explorer.updateFileContent(path, content);
  if (view.activePath && useFileExplorer.getState().openFiles.some(file => file.id === view.activePath)) {
    explorer.setActiveFileId(view.activePath);
  }
}

function viewOf(state: ReturnType<typeof useFileExplorer.getState>): ProjectView {
  return { openPaths: state.openFiles.map(file => file.id), activePath: state.activeFileId };
}

const unavailable = "Browser storage is unavailable. You can keep editing and export your work.";
const stale = "The saved project changed in another tab. Your draft was preserved. Export it before opening the saved project in another tab.";

function storageError(error: unknown) {
  if (error instanceof StaleProjectRecord) return stale;
  if (error instanceof InvalidProjectRecord) return "The saved project is unreadable or uses an unsupported format. It was preserved.";
  if (error instanceof DOMException) {
    return error.name === "QuotaExceededError"
      ? "Browser storage is full. Your changes are still unsaved. Free space or export your work."
      : unavailable;
  }
  return error instanceof Error && error.message ? error.message : "Could not save in this browser. Your changes are still unsaved.";
}

export function useDemoProject(starter: TemplateFolder) {
  const [ready, setReady] = useState(false);
  const [writable, setWritable] = useState(false);
  const [savedTree, setSavedTree] = useState<TemplateFolder | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [journalError, setJournalError] = useState("");
  const [busy, setBusy] = useState<"saving" | "resetting" | null>(null);
  const session = useRef<{ revision: string | null; savedTree: TemplateFolder | null; journalAllowed: boolean }>({
    revision: null, savedTree: null, journalAllowed: false,
  });

  useEffect(() => {
    let mounted = true;
    let unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function journal() {
      if (!session.current.journalAllowed) return;
      const state = useFileExplorer.getState();
      if (state.playgroundId !== projectId || !state.templateData) return;
      const { revision, savedTree } = session.current;
      const edits = state.openFiles.filter(file => file.hasUnsavedChanges)
        .map(file => ({ path: file.id, content: file.content }));
      const structureChanged = state.templateData !== savedTree;
      try {
        writeDraft(structureChanged || edits.length ? {
          version: 1, tree: state.templateData, revision, structureChanged, edits, view: viewOf(state),
        } : null);
        if (mounted) setJournalError("");
      } catch {
        if (mounted) setJournalError("Draft recovery could not record your latest changes. Save or export before leaving.");
      }
    }

    void (async () => {
      let record;
      let canSave = true;
      let canJournal = true;
      let draft: Draft | null = null;
      let initialError = "";
      let initialJournalError = "";
      try { record = await loadProject(); }
      catch (failure) {
        canSave = false;
        initialError = failure instanceof InvalidProjectRecord ? storageError(failure) : unavailable;
      }
      try { draft = loadDraft(); }
      catch {
        canJournal = false;
        initialJournalError = "Draft recovery is unavailable. Any unreadable draft was kept. Save or export before leaving.";
      }
      if (!mounted) return;
      const baseline = record?.tree ?? structuredClone(starter);
      const revision = record?.revision ?? null;
      const mismatched = draft !== null && draft.revision !== revision;
      if (mismatched) {
        canSave = false;
        initialError = stale;
      }
      session.current = { revision: draft ? draft.revision : revision, savedTree: baseline, journalAllowed: canJournal };
      const tree = draft && (draft.structureChanged || mismatched || !canSave) ? draft.tree : baseline;
      openView(tree, draft?.view ?? (record?.tree ? record.view : starterView), draft?.edits);
      setSavedTree(baseline);
      setWritable(canSave);
      setError(initialError);
      setJournalError(initialJournalError);
      setNotice(draft ? "Unsaved draft restored from this tab." : "");
      setReady(true);
      unsubscribe = useFileExplorer.subscribe(() => {
        clearTimeout(timer);
        timer = setTimeout(journal, 300);
      });
      window.addEventListener("pagehide", journal);
    })();
    return () => {
      mounted = false;
      unsubscribe?.();
      clearTimeout(timer);
      if (unsubscribe) {
        journal();
        useFileExplorer.getState().setPlaygroundId("");
      }
      window.removeEventListener("pagehide", journal);
    };
  }, [starter]);

  async function save() {
    if (!writable || busy) return;
    await runWorkspaceMutation(async isCurrent => {
      const state = useFileExplorer.getState();
      if (!state.templateData) return;
      const snapshot = draftTemplate(state.templateData, projectId);
      setBusy("saving");
      setNotice("");
      setError("");
      try {
        const revision = await commitProject(session.current.revision, snapshot, viewOf(state));
        if (!isCurrent()) return;
        session.current = { ...session.current, revision, savedTree: snapshot };
        const openFiles = useFileExplorer.getState().openFiles.map(file => {
          const { entry } = lookupTemplatePath(snapshot, file.id);
          return entry && "filename" in entry ? {
            ...file, originalContent: entry.content, hasUnsavedChanges: file.content !== entry.content,
          } : file;
        });
        useFileExplorer.setState({ templateData: snapshot, openFiles });
        setSavedTree(snapshot);
        setNotice("Project saved in this browser.");
      } catch (failure) {
        if (!isCurrent()) return;
        if (failure instanceof StaleProjectRecord || failure instanceof InvalidProjectRecord) setWritable(false);
        setError(storageError(failure));
      } finally {
        if (isCurrent()) setBusy(null);
      }
    }, projectId);
  }

  async function reset(cleanRuntime: () => void) {
    if (busy) return false;
    const resetDone = await runWorkspaceMutation(async isCurrent => {
      setBusy("resetting");
      setNotice("");
      try {
        const revision = writable
          ? await commitProject(session.current.revision, null, starterView)
          : session.current.revision;
        if (!isCurrent()) return false;
        cleanRuntime();
        const clean = structuredClone(starter);
        session.current = { ...session.current, revision, savedTree: clean };
        setSavedTree(clean);
        openView(clean, starterView);
        try {
          writeDraft(null);
          session.current.journalAllowed = true;
          setJournalError("");
        } catch {
          setJournalError("This browser could not clear the tab's recovery draft.");
        }
        setNotice(writable ? "Workspace reset to the React starter." : "This tab was reset. Stored project data was left intact.");
        if (writable) setError("");
        return true;
      } catch (failure) {
        if (failure instanceof StaleProjectRecord || failure instanceof InvalidProjectRecord) setWritable(false);
        setError(storageError(failure));
        return false;
      } finally {
        setBusy(null);
      }
    }, projectId);
    return resetDone === true;
  }

  return { ready, writable, savedTree, notice, error, journalError, busy, save, reset };
}
