"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle, Globe2, Loader2, RotateCcw, Square, TerminalSquare, XCircle } from "lucide-react";

import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import type { RuntimePhase, StartupMetrics } from "../service/webContainerService";
import PreviewFrame from "./preview-frame";
import RuntimePanelBoundary from "./runtime-panel-boundary";
import type { TerminalSessions } from "../service/terminal-sessions";
import { TerminalPanel, type TerminalPanelMode } from "./terminal-panel";
import styles from "./terminal-panel.module.css";

interface WebContainerPreviewProps {
  canEdit?: boolean;
  projectId?: string;
  phase: RuntimePhase;
  runId?: number | null;
  serverUrl: string | null;
  error: string | null;
  startup?: StartupMetrics | null;
  terminalSessions: TerminalSessions;
  subscribeOutput: (listener: (data: string) => void) => () => void;
  onRetry: () => void;
  onStop: () => void;
}

const steps: Array<{ phase: RuntimePhase; label: string }> = [
  { phase: "booting", label: "Booting browser runtime" },
  { phase: "mounting", label: "Mounting project files" },
  { phase: "installing", label: "Installing dependencies" },
  { phase: "starting", label: "Starting development server" },
];

export default function WebContainerPreview(props: WebContainerPreviewProps) {
  return <RuntimePanelBoundary key={props.projectId}><RuntimePanel {...props} /></RuntimePanelBoundary>;
}

function RuntimePanel({
  phase,
  runId,
  serverUrl,
  error,
  startup,
  terminalSessions,
  subscribeOutput,
  onRetry,
  onStop,
  canEdit = true,
}: WebContainerPreviewProps) {
  const [mode, setMode] = useState<TerminalPanelMode>("normal");
  const focusOnChange = useRef(false);
  const reopen = useRef<HTMLButtonElement>(null);
  const terminal = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusOnChange.current) return;
    focusOnChange.current = false;
    (mode === "minimized" ? reopen.current : terminal.current)?.focus();
  }, [mode]);

  const activeStep = steps.findIndex(step => step.phase === phase);
  const progress = Math.max(0, (activeStep / steps.length) * 100);

  return (
    <div className="h-full w-full overflow-y-auto bg-background" data-runtime-run={runId ?? undefined}>
      <ResizablePanelGroup direction="vertical" className={`${styles.layout} ${canEdit ? "min-h-[360px]" : ""}`} data-mode={canEdit ? mode : "normal"}>
        <ResizablePanel id="runtime-preview" order={1} defaultSize={57} minSize={27} className={styles.preview}>
          <div className="flex h-full min-w-0 flex-col overflow-y-auto">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-x-2 border-b bg-muted/20 px-3">
        <div className="flex items-center gap-2 text-xs font-medium">
          <Globe2 className="size-3.5 text-muted-foreground" />
          Preview
        </div>
        <div className="flex items-center gap-1">
          {canEdit && mode === "minimized" && <Button ref={reopen} variant="ghost" size="sm" onClick={() => {
            focusOnChange.current = true;
            setMode("normal");
          }}><TerminalSquare className="size-3.5" /> Show terminal</Button>}
          <Button variant="ghost" size="sm" onClick={onStop} disabled={!canEdit || ["idle", "stopped", "failed", "unsupported"].includes(phase)} aria-label="Stop runtime">
            <Square className="size-3.5" /> Stop
          </Button>
          <Button variant="ghost" size="sm" onClick={onRetry} aria-label="Restart runtime" title="Restart the development server and stop running terminals" disabled={!canEdit || phase !== "ready"}>
            <RotateCcw className="size-3.5" /> Restart
          </Button>
        </div>
      </div>
      {startup && <div className="shrink-0 border-b px-3 py-2 text-xs text-muted-foreground" aria-live="polite" data-testid="runtime-startup">
        {startup.kind === "cold" ? "Cold startup" : "Warm startup"}
        {startup.totalMs !== null && ` · ${(startup.totalMs / 1000).toFixed(2)}s total`}
        <div className="mt-1">
          {([ ["Mount", startup.mountMs], [startup.dependencies === "reused" ? "Dependencies reused" : "Install", startup.installMs],
            ["Server start", startup.serverMs] ] as const).map(([label, ms]) =>
            <span key={label} className="mr-3">{label}: {ms === null ? "pending" : `${(ms / 1000).toFixed(2)}s`}</span>)}
        </div>
      </div>}
      {!canEdit ? <div className="min-h-0 flex-1 p-6 text-sm">Viewer access: observe collaborators in Shared runtime. Local execution and terminal input are unavailable.</div> : phase === "failed" || phase === "unsupported" || error ? (
        <div role="alert" className="min-h-0 flex-1 overflow-auto p-6">
          <div className="flex items-center gap-2 mb-3"><XCircle className="size-5" />
            <h3 className="font-semibold">{phase === "unsupported" ? "Browser runtime unavailable" : "Runtime error"}</h3></div>
          <p className="text-sm">{error}</p>
          <p className="text-sm mt-2">Your files remain available for editing.</p>
          {phase !== "unsupported" && <Button className="mt-4" variant="outline" onClick={onRetry}>Retry runtime</Button>}
        </div>
      ) : phase === "stopped" ? (
        <div className="min-h-0 flex-1 flex flex-col items-center justify-center gap-3 p-3">
          <h3 className="font-semibold">Runtime stopped</h3>
          <p className="text-sm text-muted-foreground">Your files remain available for editing.</p>
          <Button variant="outline" onClick={onRetry}>Start runtime</Button>
        </div>
      ) : serverUrl && phase === "ready" ? (
        <PreviewFrame key={`${runId}:${serverUrl}`} url={serverUrl} onRestart={onRetry} />
      ) : phase === "ready" ? (
        <div role="alert" className="p-6 text-sm">The runtime has no preview address. Check the runtime output or restart it.</div>
      ) : (
        <div className="min-h-0 flex-1 p-6">
          <p role="status" className="mb-3 text-sm">
            {phase === "starting" ? "Waiting for the development server to publish a preview address…" :
              activeStep >= 0 ? `${steps[activeStep].label}…` : "Waiting for project files…"}
          </p>
          <Progress value={progress} className="mb-6 h-1" />
          <div className="space-y-3">
            {steps.map((step, index) => {
              const complete = index < activeStep;
              const active = index === activeStep;
              return (
                <div className="flex items-center gap-3" key={step.phase}>
                  {complete ? (
                    <CheckCircle className="h-5 w-5 text-green-500" />
                  ) : active ? (
                    <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
                  ) : (
                    <div className="h-5 w-5 rounded-full border-2 border-gray-300" />
                  )}
                  <span className={complete ? "text-green-600" : active ? "text-blue-600" : "text-gray-500"}>
                    {step.phase === "installing" && startup?.dependencies === "reused" ? "Reusing installed dependencies" : step.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

          </div>
        </ResizablePanel>
        {canEdit && <>
          <ResizableHandle withHandle aria-label="Resize terminal height" className={styles.handle} />
          <ResizablePanel id="runtime-terminal" order={2} defaultSize={43} minSize={30} maxSize={73} className={styles.terminal}>
            <div ref={terminal} tabIndex={-1} className="h-full min-w-0">
              <TerminalPanel sessions={terminalSessions} runtimeReady={phase === "ready"} mode={mode}
                onModeChange={next => {
                  focusOnChange.current = next === "minimized";
                  setMode(next);
                }} subscribeRuntimeOutput={subscribeOutput} />
            </div>
          </ResizablePanel>
        </>}
      </ResizablePanelGroup>
    </div>
  );
}
