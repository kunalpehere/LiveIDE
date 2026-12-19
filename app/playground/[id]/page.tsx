"use client";

import React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useState, useCallback } from "react";
import { useShallow } from "zustand/react/shallow";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { TemplateFileTree } from "@/features/playground/components/playground-explorer";
import type { TemplateFile } from "@/features/playground/libs/path-to-json";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import {
  FileText,
  FolderOpen,
  Save,
  X,
  Settings,
  PanelRight,
  Play,
  Github,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import WebContainerPreview from "@/features/webcontainers/components/webcontainer-preview";
import LoadingStep from "@/components/ui/loader";
const WorkspaceEditor = dynamic(() => import("@/features/playground/components/workspace-editor").then(module => module.WorkspaceEditor), { ssr: false });
const ProjectNotes = dynamic(() => import("@/features/playground/components/project-notes"), { ssr: false });
const SharedRuntimePanel = dynamic(() => import("@/features/webcontainers/components/shared-runtime-panel"), { ssr: false });
import { useSharedRuntime } from "@/features/webcontainers/hooks/useSharedRuntime";
import { useWorkspaceFiles } from "@/features/playground/hooks/useWorkspaceFiles";
import ToggleAI from "@/features/playground/components/toggle-ai";
import { useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import { usePlayground } from "@/features/playground/hooks/usePlayground";
import { useAISuggestions } from "@/features/playground/hooks/useAISuggestion";
import { useLivePreview } from "@/features/webcontainers/hooks/useLivePreview";
import { useWebContainer } from "@/features/webcontainers/hooks/useWebContainer";
import { TemplateFolder } from "@/features/playground/types";
import { lookupTemplatePath } from "@/features/playground/libs";
import { saveWorkspaceFile, saveWorkspaceFiles } from "@/features/playground/hooks/workspace-save";
import { formatFilename } from "@/features/playground/libs/filename";
import { ConfirmationDialog } from "@/features/playground/components/dialogs/confirmation-dialog";
import { SharePlaygroundDialog } from "@/features/playground/components/share-playground-dialog";
import { PlaygroundHistoryDialog } from "@/features/playground/components/playground-history-dialog";
import { StatusBar } from "@/features/playground/components/status-bar";
import { WorkspaceDashboardNavigation } from "@/features/playground/components/workspace-dashboard-navigation";
import { WorkspaceRoleBadge } from "@/features/playground/components/workspace-role-badge";
import { WorkspaceLoadError } from "@/features/playground/components/workspace-load-error";
import { WorkspacePermissionContext } from "@/features/playground/hooks/useWorkspacePermission";
import styles from "./workspace-layout.module.css";

const MainPlaygroundPage = ({ id }: { id: string }) => {
  const { setOpenMobile } = useSidebar();

  // UI state
  const [confirmationDialog, setConfirmationDialog] = useState({
    isOpen: false,
    title: "",
    description: "",
    onConfirm: () => {},
    onCancel: () => {},
  });

  const [isPreviewVisible, setIsPreviewVisible] = useState(true);
  const [compactPanel, setCompactPanel] = useState<"editor" | "preview">("editor");
  const [livePreview, setLivePreview] = useState(false);
  const [notesRequested, setNotesRequested] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [sharedRuntimeOpen, setSharedRuntimeOpen] = useState(false);

  // Custom hooks
  const { playgroundData, templateData, isLoading, error, loadPlayground, saveTemplateData, permission } =
    usePlayground(id);
  const notesDraft = React.useRef<string | null>(null);
  const hasNotesDraft = useCallback(() => notesDraft.current !== null, []);
  const aiSuggestions = useAISuggestions();
  const canEdit = permission.canEdit;
  const { epoch, isCurrent, onAuthorizationRejected } = permission;
  const canUseRuntime = useCallback(() => isCurrent(epoch), [epoch, isCurrent]);
  const onCollaborationRejected = useCallback(() => {
    if (isCurrent(epoch)) onAuthorizationRejected();
  }, [epoch, isCurrent, onAuthorizationRejected]);
  const collaborationEnabled = Boolean(process.env.NEXT_PUBLIC_COLLABORATION_URL)
    && Boolean(permission.role) && !permission.uncertain;
  const {
    activeFileId,
    templateData: explorerTemplate,
    closeAllFiles,
    openFile,
    closeFile,
    handleAddFile,
    handleAddFolder,
    handleDeleteFile,
    handleDeleteFolder,
    handleRenameFile,
    handleRenameFolder,
    setTemplateData,
    setActiveFileId,
    setPlaygroundId,
  } = useFileExplorer(useShallow(state => ({
    activeFileId: state.activeFileId,
    templateData: state.playgroundId === id ? state.templateData : null,
    closeAllFiles: state.closeAllFiles,
    openFile: state.openFile,
    closeFile: state.closeFile,
    handleAddFile: state.handleAddFile,
    handleAddFolder: state.handleAddFolder,
    handleDeleteFile: state.handleDeleteFile,
    handleDeleteFolder: state.handleDeleteFolder,
    handleRenameFile: state.handleRenameFile,
    handleRenameFolder: state.handleRenameFolder,
    setTemplateData: state.setTemplateData,
    setActiveFileId: state.setActiveFileId,
    setPlaygroundId: state.setPlaygroundId,
  })));
  const openFiles = useWorkspaceFiles();

  const {
    serverUrl,
    error: containerError,
    writeFileSync,
    syncExplorer,
    phase: runtimePhase,
    runId: runtimeRunId,
    startup: runtimeStartup,
    restart: restartRuntime,
    stop: stopRuntime,
    terminalSessions,
    subscribeOutput,
  } = useWebContainer({ projectId: id, canEdit, autoStart: epoch === 0, isAuthorized: canUseRuntime,
    templateData: playgroundData?.id === id && !isLoading ? templateData : null });

  const live = useLivePreview({ projectId: id,
    template: playgroundData?.id === id && !isLoading ? explorerTemplate : null,
    phase: runtimePhase, enabled: livePreview, canEdit, writeFile: writeFileSync, restart: restartRuntime });
  const runProject = (forceRestart = false) => {
    if (!canEdit || !canUseRuntime()) return;
    setIsPreviewVisible(true);
    setCompactPanel("preview");
    void live.run(forceRestart).catch(() => toast.error("Could not run project. Check the runtime output and retry."));
  };
  const sharing = useSharedRuntime({ playgroundId: id, enabled: collaborationEnabled && playgroundData?.id === id && !isLoading, canEdit,
    onAuthorizationRejected: onCollaborationRejected,
    phase: runtimePhase, previewReady: Boolean(serverUrl), subscribeOutput,
    execute: async operation => {
      if (!canEdit || !canUseRuntime()) throw new Error("Runtime operations require editor access");
      if (operation === "stop") { stopRuntime(); return; }
      setIsPreviewVisible(true); await live.run(operation === "restart");
    },
  });

  // Set template data when playground loads
  React.useLayoutEffect(() => {
    setPlaygroundId(id);
  }, [id, setPlaygroundId]);

  // Initialize zustand templateData from usePlayground only on first load
  React.useEffect(() => {
    if (playgroundData?.id === id && !isLoading && templateData && !useFileExplorer.getState().templateData) {
      setTemplateData(templateData);
    }
  }, [id, playgroundData?.id, isLoading, templateData, setTemplateData]);

  // Create wrapper functions that pass saveTemplateData
  const wrappedHandleAddFile = useCallback(
    (newFile: TemplateFile, parentPath: string) => {
      return handleAddFile(newFile, parentPath, saveTemplateData, syncExplorer);
    },
    [handleAddFile, saveTemplateData, syncExplorer]
  );

  const wrappedHandleAddFolder = useCallback(
    (newFolder: TemplateFolder, parentPath: string) => {
      return handleAddFolder(newFolder, parentPath, saveTemplateData, syncExplorer);
    },
    [handleAddFolder, saveTemplateData, syncExplorer]
  );

  const wrappedHandleDeleteFile = useCallback(
    (file: TemplateFile, parentPath: string) => {
      return handleDeleteFile(file, parentPath, saveTemplateData, syncExplorer);
    },
    [handleDeleteFile, saveTemplateData, syncExplorer]
  );

  const wrappedHandleDeleteFolder = useCallback(
    (folder: TemplateFolder, parentPath: string) => {
      return handleDeleteFolder(folder, parentPath, saveTemplateData, syncExplorer);
    },
    [handleDeleteFolder, saveTemplateData, syncExplorer]
  );

  const wrappedHandleRenameFile = useCallback(
    (
      file: TemplateFile,
      newFilename: string,
      newExtension: string,
      parentPath: string
    ) => {
      return handleRenameFile(
        file,
        newFilename,
        newExtension,
        parentPath,
        saveTemplateData
      );
    },
    [handleRenameFile, saveTemplateData]
  );

  const wrappedHandleRenameFolder = useCallback(
    (folder: TemplateFolder, newFolderName: string, parentPath: string) => {
      return handleRenameFolder(
        folder,
        newFolderName,
        parentPath,
        saveTemplateData
      );
    },
    [handleRenameFolder, saveTemplateData]
  );

  const activeFile = openFiles.find((file) => file.id === activeFileId);
  const activeEntry = activeFile && explorerTemplate ? lookupTemplatePath(explorerTemplate, activeFile.id).entry : undefined;
  const activeFilePath = activeEntry && "filename" in activeEntry ? activeFile?.id : undefined;
  const hasUnsavedChanges = openFiles.some((file) => file.hasUnsavedChanges);

  const handleFileSelect = (file: TemplateFile) => {
    openFile(file);
    setCompactPanel("editor");
    setOpenMobile(false);
  };

  const handleSave = useCallback(
    (fileId?: string) => saveWorkspaceFile(saveTemplateData, writeFileSync, fileId, livePreview, id),
    [saveTemplateData, writeFileSync, livePreview, id],
  );
  const handleSaveAll = useCallback(
    (canContinue?: () => boolean) => saveWorkspaceFiles(saveTemplateData, writeFileSync, livePreview, id, canContinue),
    [saveTemplateData, writeFileSync, livePreview, id],
  );

  React.useEffect(() => {
    const isMac = window.navigator.platform.startsWith("Mac");
    const handleKeyDown = (e: KeyboardEvent) => {
      const hasSaveModifier = isMac ? e.metaKey : e.ctrlKey;
      if (!canEdit || e.defaultPrevented || !hasSaveModifier || e.altKey || e.key.toLowerCase() !== "s") return;

      e.preventDefault();
      if (e.repeat) return;

      if (e.shiftKey) {
        void handleSaveAll();
      } else {
        // handleSave reports failures before rejecting.
        void handleSave().catch(() => undefined);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [canEdit, handleSave, handleSaveAll]);

  const loadError = permission.unavailable ? "access-unavailable" : error;
  if (loadError) {
    return <WorkspaceLoadError kind={loadError} projectId={id} dirty={hasUnsavedChanges} hasAdditionalDraft={hasNotesDraft}
      retry={() => { void loadPlayground(); }} />;
  }

  // Loading state
  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center h-[calc(100vh-4rem)] p-4">
        <div className="w-full max-w-md p-6 rounded-lg shadow-sm border">
          <h2 className="text-xl font-semibold mb-6 text-center">
            Loading project
          </h2>
          <div className="mb-8">
            <LoadingStep
              currentStep={1}
              step={1}
              label="Loading playground data"
            />
            <LoadingStep
              currentStep={2}
              step={2}
              label="Setting up environment"
            />
            <LoadingStep currentStep={3} step={3} label="Ready to code" />
          </div>
        </div>
      </div>
    );
  }

  // No template data
  if (!templateData) {
    return (
      <div className="flex flex-col items-center justify-center h-[calc(100vh-4rem)] p-4">
        <FolderOpen className="h-12 w-12 text-amber-500 mb-4" />
        <h2 className="text-xl font-semibold text-amber-600 mb-2">
          No template data available
        </h2>
        <Button onClick={() => window.location.reload()} variant="outline">
          Reload Template
        </Button>
      </div>
    );
  }

  return (
    <WorkspacePermissionContext.Provider value={{ epoch: permission.epoch, isCurrent: permission.isCurrent,
      onAuthorizationRejected: onCollaborationRejected, notesDraft }}>
    <TooltipProvider>
      <>
        <TemplateFileTree
          key={id}
          data={templateData}
          canEdit={canEdit}
          onFileSelect={handleFileSelect}
          selectedFile={activeFile}
          title="Explorer"
          onAddFile={wrappedHandleAddFile}
          onAddFolder={wrappedHandleAddFolder}
          onDeleteFile={wrappedHandleDeleteFile}
          onDeleteFolder={wrappedHandleDeleteFolder}
          onRenameFile={wrappedHandleRenameFile}
          onRenameFolder={wrappedHandleRenameFolder}
        />

        <SidebarInset className="h-dvh min-w-0 overflow-hidden">
          <header className="flex shrink-0 flex-col gap-x-2 border-b bg-background px-2 min-[1200px]:h-14 min-[1200px]:flex-row min-[1200px]:items-center min-[1200px]:px-3">
            <div className="flex h-12 min-w-0 items-center gap-2 min-[1200px]:flex-1">
              <SidebarTrigger className="size-9 shrink-0" aria-label="Toggle Sidebar" />
              <WorkspaceDashboardNavigation key={id} projectId={id} dirty={hasUnsavedChanges}
                hasAdditionalDraft={hasNotesDraft} canSave={canEdit} saveAll={handleSaveAll} />
              <Separator orientation="vertical" className="mr-1 h-4" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-medium">
                  {playgroundData?.title || "Untitled project"}
                </h1>
                {permission.uncertain ? <Button size="sm" variant="outline" onClick={permission.check}>Check workspace access</Button>
                  : permission.role && <WorkspaceRoleBadge role={permission.role} />}
                </div>
                <p className="truncate text-[11px] text-muted-foreground">
                  {openFiles.length} file(s) open
                  {hasUnsavedChanges && " • Unsaved changes"}
                </p>
              </div>
            </div>

              <div className="flex min-w-0 items-center gap-1 overflow-x-auto py-1 min-[1200px]:max-w-[calc(100%-16rem)] [&>*]:shrink-0" role="group" aria-label="Workspace tools">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label="Save"
                      onClick={() => { void handleSave().catch(() => undefined); }}
                      disabled={!activeFile || !activeFile.hasUnsavedChanges || !canEdit}
                    >
                      <Save className="h-4 w-4" />
                      <span className="hidden md:inline">Save</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Save (Ctrl+S)</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label="Save all"
                      onClick={() => { void handleSaveAll(); }}
                      disabled={!hasUnsavedChanges || !canEdit}
                    >
                      <Save className="h-4 w-4" /> <span className="hidden lg:inline">Save all</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Save All (Ctrl+Shift+S)</TooltipContent>
                </Tooltip>
                {playgroundData?.githubImported && permission.role === "OWNER" && canEdit && <Button asChild variant="outline" size="sm"><Link href={`/playground/${id}/github`} aria-label="GitHub changes" title="Review GitHub changes"><Github className="h-4 w-4" /><span className="hidden lg:inline">GitHub changes</span></Link></Button>}

                <ToggleAI
                  playgroundId={id}
                  isEnabled={aiSuggestions.isEnabled}
                  onToggle={aiSuggestions.toggleEnabled}
                  suggestionLoading={aiSuggestions.isLoading}
                  availability={aiSuggestions.availability}
                  error={aiSuggestions.error}
                  provider={aiSuggestions.provider}
                  model={aiSuggestions.model}
                />

                {!permission.uncertain && <SharePlaygroundDialog playgroundId={id} />}
                <Button size="sm" variant={notesOpen ? "secondary" : "outline"} aria-pressed={notesOpen} onClick={() => { setSharedRuntimeOpen(false); setNotesRequested(true); setNotesOpen(value => !value); }}>Notes</Button>
                <Button size="sm" variant={sharedRuntimeOpen ? "secondary" : "outline"} aria-pressed={sharedRuntimeOpen} onClick={() => { setNotesOpen(false); setSharedRuntimeOpen(value => !value); }}>Shared runtime</Button>
                {!permission.uncertain && <PlaygroundHistoryDialog playgroundId={id} hasUnsavedChanges={hasUnsavedChanges} />}

                <Button size="sm" variant="outline" onClick={() => runProject()}
                  disabled={!canEdit || !['ready', 'stopped', 'failed', 'idle'].includes(runtimePhase)}
                  title="Run current drafts without saving">
                  <Play className="h-4 w-4" /> Run
                </Button>
                <label className="flex items-center gap-1.5 text-xs" title="Update source drafts after a typing pause; Save still persists your work. Dependency edits need Save or Run.">
                  <input type="checkbox" checked={livePreview} disabled={!canEdit}
                    onChange={event => setLivePreview(event.target.checked)} /> Live preview
                </label>
                {livePreview && <span className="text-xs text-muted-foreground" role="status">
                  {live.status === "pending" ? "Syncing source to runtime…" : live.status === "synced" ? "Source synced to runtime" :
                    live.status === "error" ? "Preview sync failed · try Run" : live.status === "incomplete" ? "Source sync incomplete · try Run" :
                      livePreview ? "Waiting for runtime" : "Live preview paused"}
                </span>}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button size="sm" className="hidden min-[1200px]:inline-flex" variant={isPreviewVisible ? "secondary" : "outline"} onClick={() => setIsPreviewVisible(!isPreviewVisible)} aria-pressed={isPreviewVisible} aria-label="Preview">
                      <PanelRight className="h-4 w-4" />
                      <span className="hidden xl:inline">Preview</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{isPreviewVisible ? "Hide preview" : "Show preview"}</TooltipContent>
                </Tooltip>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="ghost" aria-label="Workspace settings">
                      <Settings className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={closeAllFiles}>
                      Close all files
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
          </header>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {runtimePhase === "unsupported" && (
              <div role="alert" className="max-h-[25dvh] shrink-0 overflow-y-auto border-b bg-muted/40 px-3 py-2 text-xs">
                <strong>Browser runtime unavailable</strong>
                <p className="text-muted-foreground">{containerError}</p>
              </div>
            )}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <div className="flex shrink-0 gap-1 border-b px-2 py-1 min-[1200px]:hidden" role="group" aria-label="Workspace panels">
                  <Button size="sm" variant={compactPanel === "editor" ? "secondary" : "ghost"} aria-pressed={compactPanel === "editor"} onClick={() => setCompactPanel("editor")}>Editor</Button>
                  <Button size="sm" variant={compactPanel === "preview" ? "secondary" : "ghost"} aria-pressed={compactPanel === "preview"} onClick={() => setCompactPanel("preview")}>Preview & terminal</Button>
                </div>
                {/* File Tabs */}
                {openFiles.length > 0 && <div className="border-b bg-muted/20">
                  <Tabs
                    value={activeFileId || ""}
                    onValueChange={setActiveFileId}
                  >
                    <div className="flex h-10 min-w-0 items-center justify-between px-2">
                      <TabsList className="h-10 min-w-0 justify-start gap-0 overflow-x-auto bg-transparent p-0">
                        {openFiles.map((file) => (
                          <TabsTrigger
                            key={file.id}
                            value={file.id}
                            className="group relative h-10 flex-none rounded-none border-x border-transparent px-3 text-xs data-[state=active]:border-border data-[state=active]:bg-background data-[state=active]:shadow-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-transparent data-[state=active]:after:bg-primary"
                          >
                            <div className="flex items-center gap-2">
                              <FileText className="h-3 w-3" />
                              <span className="max-w-40 truncate" title={formatFilename(file.filename, file.fileExtension)}>
                                {formatFilename(file.filename, file.fileExtension)}
                              </span>
                              {file.hasUnsavedChanges && (
                                <span className="h-2 w-2 rounded-full bg-orange-500" />
                              )}
                              <span
                                className="ml-2 flex size-5 cursor-pointer items-center justify-center rounded-sm hover:bg-destructive hover:text-destructive-foreground md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  closeFile(file.id);
                                }}
                              >
                                <X className="h-3 w-3" />
                              </span>
                            </div>
                          </TabsTrigger>
                        ))}
                      </TabsList>

                      {openFiles.length > 1 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={closeAllFiles}
                          className="h-7 shrink-0 px-2 text-xs"
                        >
                          Close all
                        </Button>
                      )}
                    </div>
                  </Tabs>
                </div>}

                {/* Editor and Preview */}
                <div className="min-h-0 flex-1">
                  <ResizablePanelGroup
                    direction="horizontal"
                    className={styles.panels}
                    data-preview-visible={isPreviewVisible}
                    data-compact-panel={compactPanel}
                  >
                    <ResizablePanel id="editor" className={styles.editor} order={1} defaultSize={50} minSize={30}>
                      {openFiles.length > 0 ? <WorkspaceEditor
                        key={id}
                        readOnly={!canEdit}
                        collaborationEnabled={collaborationEnabled}
                        playgroundId={id}
                        filePath={activeFilePath}
                        suggestion={aiSuggestions.suggestion}
                        suggestionLoading={aiSuggestions.isLoading}
                        suggestionPosition={aiSuggestions.position}
                        onAcceptSuggestion={aiSuggestions.acceptSuggestion}
                        onRejectSuggestion={aiSuggestions.rejectSuggestion}
                        onTriggerSuggestion={aiSuggestions.fetchSuggestion}
                      /> : (
                        <div className="flex h-full flex-col items-center justify-center gap-4 px-4 text-muted-foreground">
                          <span className="grid size-12 place-items-center rounded-lg border bg-muted/30"><FileText className="h-5 w-5" /></span>
                          <div className="text-center">
                            <p className="text-sm font-medium text-foreground">No file selected</p>
                            <p className="mt-1 text-xs">Choose a file from Explorer to begin editing.</p>
                          </div>
                        </div>
                      )}
                    </ResizablePanel>

                    <ResizableHandle className={styles.handle} />
                    <ResizablePanel id="preview" className={styles.preview} order={2} defaultSize={50} minSize={30}>
                      <WebContainerPreview
                        canEdit={canEdit}
                        projectId={id}
                        phase={runtimePhase}
                        runId={runtimeRunId}
                        startup={runtimeStartup}
                        error={containerError}
                        serverUrl={serverUrl}
                        terminalSessions={terminalSessions}
                        subscribeOutput={subscribeOutput}
                        onRetry={() => runProject(true)}
                        onStop={stopRuntime}
                      />
                    </ResizablePanel>
                  </ResizablePanelGroup>
                </div>
              </div>
            <StatusBar
              isConnected={runtimePhase === "ready"}
              hasUnsavedChanges={hasUnsavedChanges}
              activeFile={activeFile ? formatFilename(activeFile.filename, activeFile.fileExtension) : undefined}
              language={activeFile?.fileExtension || "plaintext"}
              collaborationEnabled={collaborationEnabled}
              runtimePhase={runtimePhase}
            />
          </div>
        </SidebarInset>
        {notesRequested && <ProjectNotes key={id} playgroundId={id} enabled={collaborationEnabled} canEdit={canEdit} open={notesOpen} onClose={() => setNotesOpen(false)} />}
        {sharedRuntimeOpen && <SharedRuntimePanel sharing={sharing} canEdit={canEdit} onClose={() => setSharedRuntimeOpen(false)} />}

      <ConfirmationDialog
      isOpen={confirmationDialog.isOpen}
      title={confirmationDialog.title}
      description={confirmationDialog.description}
      onConfirm={confirmationDialog.onConfirm}
      onCancel={confirmationDialog.onCancel}
      setIsOpen={(open) => setConfirmationDialog((prev) => ({ ...prev, isOpen: open }))}
      />
      </>
    </TooltipProvider>
    </WorkspacePermissionContext.Provider>
  );
};

export default function PlaygroundPage() {
  const { id } = useParams<{ id: string }>();
  return <MainPlaygroundPage key={id} id={id} />;
}
