"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TemplateFileTree } from "@/features/playground/components/playground-explorer";
import { useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import { useWorkspaceFiles } from "@/features/playground/hooks/useWorkspaceFiles";
import type { SaveTemplate } from "@/features/playground/hooks/workspace-mutation";
import { formatFilename } from "@/features/playground/libs/filename";
import type { TemplateFolder } from "@/features/playground/types";
import WebContainerPreview from "@/features/webcontainers/components/webcontainer-preview";
import { draftTemplate, useLivePreview } from "@/features/webcontainers/hooks/useLivePreview";
import { useWebContainer } from "@/features/webcontainers/hooks/useWebContainer";
import type { ExplorerRuntimeOperation } from "@/features/webcontainers/service/runtime-filesystem";
import webContainerService from "@/features/webcontainers/service/webContainerService";
import { projectId, useDemoProject } from "./use-demo-project";
import { validateProject } from "./project-storage";

const WorkspaceEditor = dynamic(
  () => import("@/features/playground/components/workspace-editor").then(module => module.WorkspaceEditor),
  { ssr: false, loading: () => <p className="p-4 text-sm">Loading editor…</p> },
);
const keepInMemory: SaveTemplate = async tree => { validateProject(tree); };
const noSuggestionAction = () => {};

export function DemoWorkspace({ starter }: { starter: TemplateFolder }) {
  const [initialRun, setInitialRun] = useState<TemplateFolder | null>(null);
  const [mountSnapshot, setMountSnapshot] = useState<TemplateFolder | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [editorEpoch, setEditorEpoch] = useState(0);
  const project = useDemoProject(starter);
  const { tree, activePath } = useFileExplorer(useShallow(state => ({
    tree: state.playgroundId === projectId ? state.templateData : null,
    activePath: state.activeFileId,
  })));
  const files = useWorkspaceFiles();
  const runtime = useWebContainer({ projectId, canEdit: initialRun !== null, templateData: initialRun });
  const restart = runtime.restart;
  const restartRuntime = useCallback((snapshot: TemplateFolder) => {
    setMountSnapshot(snapshot);
    return restart(snapshot);
  }, [restart]);
  const live = useLivePreview({
    projectId, template: tree, mountSnapshot, phase: runtime.phase, enabled: true,
    canEdit: initialRun !== null, writeFile: runtime.writeFileSync, restart: restartRuntime,
  });

  const dirty = project.ready && (tree !== project.savedTree || files.some(file => file.hasUnsavedChanges));
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const explorer = useFileExplorer.getState();
  const selected = files.find(file => file.id === activePath);
  const launchPending = initialRun !== null && ["idle", "booting", "mounting", "installing", "starting"].includes(runtime.phase);
  const currentRuntime = initialRun !== null && runtime.phase !== "stopped" && runtime.phase !== "failed" && runtime.phase !== "unsupported";

  function run() {
    const current = useFileExplorer.getState().templateData;
    if (!current) return;
    if (!initialRun) {
      const snapshot = draftTemplate(current, projectId);
      setInitialRun(snapshot);
      setMountSnapshot(snapshot);
      return;
    }
    void live.run(true).catch(() => toast.error("Could not start the runtime. Check the preview and terminal for details."));
  }

  function syncExplorer(operation: ExplorerRuntimeOperation) {
    return currentRuntime ? runtime.syncExplorer(operation) : Promise.resolve();
  }

  async function syncRename(mutate: () => Promise<void>) {
    const previous = useFileExplorer.getState().templateData;
    await mutate();
    const current = useFileExplorer.getState();
    // Remount the current tree so the old path is removed and drafts keep their new IDs.
    if (currentRuntime && current.playgroundId === projectId && current.templateData && current.templateData !== previous) {
      await restartRuntime(draftTemplate(current.templateData, projectId)).catch(() =>
        toast.error("The file was renamed. Run again to update the browser runtime."));
    }
  }

  async function exportProject() {
    const current = useFileExplorer.getState().templateData;
    if (!current) return;
    const snapshot = draftTemplate(current, projectId);
    setExporting(true);
    try {
      const { projectZip } = await import("./project-export");
      const archive = projectZip(snapshot);
      const url = URL.createObjectURL(new Blob([new Uint8Array(archive)], { type: "application/zip" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "liveide-react-ts.zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (failure) {
      toast.error(failure instanceof Error && failure.message ? failure.message : "Could not export the workspace.");
    } finally {
      setExporting(false);
    }
  }

  function resetRuntime() {
    webContainerService.teardown();
    setInitialRun(null);
    setMountSnapshot(null);
    setEditorEpoch(epoch => epoch + 1);
  }

  return (
    <main className="flex min-h-svh flex-col lg:h-svh">
      <header className="space-y-2 border-b bg-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link href="/" className="font-semibold text-primary"
            onNavigate={event => {
              if (dirty && !window.confirm("Leave the demo with unsaved changes? Save or export first to keep a copy.")) event.preventDefault();
            }}>LiveIDE</Link>
          <h1 className="text-sm font-medium">React TypeScript demo</h1>
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto" role="group" aria-label="Workspace actions">
            <Button size="sm" variant="outline" disabled={!dirty || !project.writable || Boolean(project.busy)}
              onClick={() => void project.save()}>{project.busy === "saving" ? "Saving…" : "Save all"}</Button>
            <Button size="sm" disabled={!tree || launchPending || runtime.phase === "unsupported" || project.busy === "resetting"} onClick={run}>Run</Button>
            <Button size="sm" variant="outline" disabled={!tree || exporting || project.busy === "resetting"}
              title="Download current files, including unsaved edits" onClick={() => void exportProject()}>Export ZIP</Button>
            <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
              <AlertDialogTrigger asChild>
                <Button size="sm" variant="ghost" disabled={!tree || Boolean(project.busy)}>Reset Workspace</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Reset Workspace?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {project.writable
                      ? "This replaces your saved files and unsaved edits with the original React starter. The browser runtime will stop."
                      : "This discards edits in this tab and stops the runtime. Existing saved browser data will be kept."}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                {project.error && <p role="alert" className="text-sm text-destructive">{project.error}</p>}
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={project.busy === "resetting"}>Cancel</AlertDialogCancel>
                  <AlertDialogAction disabled={project.busy === "resetting"} onClick={event => {
                    event.preventDefault();
                    void project.reset(resetRuntime).then(done => { if (done) setResetOpen(false); });
                  }}>{project.busy === "resetting" ? "Resetting…" : "Reset workspace"}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Interactive portfolio demo. Code runs in your browser. Save all keeps files in this browser when storage is available.
          Browser data can be cleared. Accounts, cloud sync, collaboration and hosted AI are unavailable.{" "}
          <a className="font-medium text-foreground underline underline-offset-2" href="https://github.com/kunalpehere/LiveIDE">Full application on GitHub</a>
        </p>
        <p role="status" className="text-xs text-muted-foreground">
          {!project.ready ? "Restoring browser workspace…" :
            [dirty ? "Unsaved changes" : "", project.notice].filter(Boolean).join(" · ")}
        </p>
        {!resetOpen && project.error && <p role="alert" className="text-sm text-destructive">{project.error}</p>}
        {project.journalError && <p role="alert" className="text-xs text-muted-foreground">{project.journalError}</p>}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y lg:grid-cols-[11rem_minmax(0,1fr)_minmax(18rem,0.85fr)] lg:divide-x lg:divide-y-0 xl:grid-cols-[13rem_minmax(0,1fr)_minmax(20rem,0.9fr)]">
        <aside aria-label="Project files" className="max-h-64 min-w-0 overflow-auto lg:max-h-none">
          {tree && (
            <SidebarProvider key={editorEpoch} className="min-h-0" style={{ "--sidebar-width": "100%" } as CSSProperties}>
              <TemplateFileTree data={tree} title="Explorer" canEdit={project.busy !== "resetting"} inline selectedFile={selected}
                onFileSelect={explorer.openFile}
                onAddFile={(file, parent) => explorer.handleAddFile(file, parent, keepInMemory, syncExplorer)}
                onAddFolder={(folder, parent) => explorer.handleAddFolder(folder, parent, keepInMemory, syncExplorer)}
                onDeleteFile={(file, parent) => explorer.handleDeleteFile(file, parent, keepInMemory, syncExplorer)}
                onDeleteFolder={(folder, parent) => explorer.handleDeleteFolder(folder, parent, keepInMemory, syncExplorer)}
                onRenameFile={(file, name, extension, parent) =>
                  void syncRename(() => explorer.handleRenameFile(file, name, extension, parent, keepInMemory))}
                onRenameFolder={(folder, name, parent) =>
                  void syncRename(() => explorer.handleRenameFolder(folder, name, parent, keepInMemory))}
              />
            </SidebarProvider>
          )}
        </aside>
        <section aria-label="Code editor" className="flex h-[60svh] min-h-0 min-w-0 flex-col lg:h-full">
          {selected ? (
            <>
              <Tabs value={selected.id} onValueChange={explorer.setActiveFileId}>
                <TabsList aria-label="Open files" className="h-auto w-full justify-start overflow-x-auto rounded-none border-b">
                  {files.map(file => (
                    <TabsTrigger key={file.id} value={file.id} title={file.id} className="flex-none">
                      {formatFilename(file.filename, file.fileExtension)}
                      {file.hasUnsavedChanges && <span className="size-1.5 rounded-full bg-orange-500" aria-label="Unsaved changes" />}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <div className="min-h-0 flex-1">
                <WorkspaceEditor key={editorEpoch} playgroundId={projectId} filePath={selected.id} collaborationEnabled={false} readOnly={project.busy === "resetting"}
                  suggestion={null} suggestionLoading={false} suggestionPosition={null}
                  onAcceptSuggestion={noSuggestionAction} onRejectSuggestion={noSuggestionAction} onTriggerSuggestion={noSuggestionAction} />
              </div>
            </>
          ) : <p className="p-4 text-sm text-muted-foreground">Choose a file to begin editing.</p>}
        </section>
        <section aria-label="Preview and terminal" className="flex h-[65svh] min-h-0 min-w-0 flex-col lg:h-full">
          {initialRun ? <WebContainerPreview
            projectId={projectId} phase={runtime.phase} runId={runtime.runId} startup={runtime.startup}
            serverUrl={runtime.serverUrl} error={runtime.error} terminalSessions={runtime.terminalSessions}
            subscribeOutput={runtime.subscribeOutput} onRetry={run} onStop={runtime.stop}
          /> : <div className="grid h-full place-items-center px-6 text-center">
            <p className="max-w-xs text-sm text-muted-foreground">Select Run to start the browser runtime and open the preview and terminal. Use a current desktop Chromium browser for the best runtime support.</p>
          </div>}
          {(live.status === "error" || live.status === "incomplete") && (
            <p role="status" className="px-3 py-1 text-xs text-muted-foreground">Some edits could not sync to the preview. Use Run to remount the project.</p>
          )}
        </section>
      </div>
    </main>
  );
}
