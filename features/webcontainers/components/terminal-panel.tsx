"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent } from "react";
import dynamic from "next/dynamic";
import { Columns2, Maximize2, Minimize2, Minus, Pencil, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { TerminalSession, TerminalSessions } from "../service/terminal-sessions";
import type { TerminalRef } from "./terminal";
import styles from "./terminal-panel.module.css";

const Terminal = dynamic(() => import("./terminal"), { ssr: false });
export type TerminalPanelMode = "normal" | "maximized" | "minimized";

function sessionStatus(session: TerminalSession) {
  switch (session.status) {
    case "idle": return "Idle";
    case "starting": return "Starting";
    case "running": return "Running";
    case "stopped": return "Stopped";
    case "failed": return "Failed";
    case "exited": return `Exited (${session.exitCode})`;
  }
}

export function TerminalPanel({ sessions, runtimeReady, mode, onModeChange, subscribeRuntimeOutput }: {
  sessions: TerminalSessions;
  runtimeReady: boolean;
  mode: TerminalPanelMode;
  onModeChange: (mode: TerminalPanelMode) => void;
  subscribeRuntimeOutput: (listener: (data: string) => void) => () => void;
}) {
  const { activeId, sessions: records } = useSyncExternalStore(sessions.subscribe, sessions.getSnapshot, sessions.getSnapshot);
  const active = records.find(session => session.id === activeId);
  const [pair, setPair] = useState<[string, string] | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const commandRenderer = useRef<TerminalRef>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const selector = useRef<HTMLSelectElement>(null);
  const panel = useRef<HTMLElement>(null);
  const lastCreation = useRef(-Infinity);

  const split = pair && pair.every(id => records.some(record => record.id === id)) ? pair : null;
  const starting = records.some(session => session.kind === "shell" && session.status === "starting");
  const canCreate = runtimeReady && !starting && sessions.hasCapacity();

  useEffect(() => subscribeRuntimeOutput(data => commandRenderer.current?.writeToTerminal(data)), [subscribeRuntimeOutput]);

  function select(id: string) {
    if (split && !split.includes(id)) setPair(split[1] === activeId ? [split[0], id] : [id, split[1]]);
    sessions.activate(id);
    setError(null);
  }

  function create(event: MouseEvent<HTMLButtonElement>) {
    const now = performance.now();
    if (event.detail > 1 || now - lastCreation.current < 350 || !runtimeReady ||
      sessions.getSnapshot().sessions.some(session => session.kind === "shell" && session.status === "starting")) return;
    lastCreation.current = now;
    try {
      const id = sessions.create();
      select(id);
      return id;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The terminal could not start.");
    }
  }

  function toggleSplit(event: MouseEvent<HTMLButtonElement>) {
    if (split) { setPair(null); return; }
    if (!activeId) return;
    const otherId = records.find(record => record.id !== activeId && record.kind === "shell")?.id
      ?? records.find(record => record.id !== activeId)?.id ?? create(event);
    if (otherId) setPair([activeId, otherId]);
  }

  function closeActive() {
    if (!activeId) return;
    if (split?.includes(activeId)) setPair(null);
    sessions.close(activeId);
    setError(null);
    if (sessions.getSnapshot().activeId) selector.current?.focus();
    else panel.current?.focus();
  }

  function submitName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renaming) return;
    try {
      sessions.rename(renaming.id, renaming.name);
      setRenaming(null);
    } catch (failure) {
      setNameError(failure instanceof Error ? failure.message : "The terminal could not be renamed.");
    }
  }

  return (
    <section ref={panel} tabIndex={-1} aria-label="Terminal panel" className={`flex h-full min-w-0 flex-col overflow-hidden border-t bg-background ${styles.sessions}`}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b bg-muted/40 px-2 py-1.5">
        <span className="mr-1 text-xs font-semibold">Terminal</span>
        {active && <select
          ref={selector}
          className="h-8 min-w-0 max-w-full grow basis-36 truncate rounded-md border bg-background px-2 text-xs"
          aria-label="Terminal session"
          value={active.id}
          onChange={event => select(event.target.value)}
        >
          {records.map(session => <option key={session.id} value={session.id}>{session.name} · {sessionStatus(session)}</option>)}
        </select>}
        <div className="ml-auto flex flex-wrap items-center gap-0.5" role="group" aria-label="Terminal actions">
          <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="New terminal" title="New terminal" disabled={!canCreate} onClick={create}><Plus /></Button>
          <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={split ? "Unsplit terminal" : "Split terminal"} title={split ? "Unsplit terminal" : "Split terminal"} aria-pressed={Boolean(split)} disabled={!active || (!canCreate && records.length < 2)} onClick={toggleSplit}><Columns2 /></Button>
          <Button ref={renameButton} type="button" size="icon" variant="ghost" className="size-8" aria-label="Rename terminal" title="Rename terminal" disabled={!active} onClick={() => {
            if (active) { setNameError(null); setRenaming({ id: active.id, name: active.name }); }
          }}><Pencil /></Button>
          <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Close terminal" title="Close terminal" disabled={!active} onClick={closeActive}><X /></Button>
          <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={mode === "maximized" ? "Restore terminal size" : "Maximize terminal"} title={mode === "maximized" ? "Restore terminal size" : "Maximize terminal"} onClick={() => onModeChange(mode === "maximized" ? "normal" : "maximized")}>
            {mode === "maximized" ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Minimize terminal" title="Minimize terminal" onClick={() => onModeChange("minimized")}><Minus /></Button>
        </div>
      </div>
      {error && <p role="alert" className="px-2 py-1 text-xs text-destructive">{error}</p>}
      {active?.error && <p role="status" className="max-h-16 overflow-auto break-words px-2 py-1 text-xs text-destructive">{active.name}: {active.error}</p>}
      {split && <p className={`shrink-0 px-2 py-1 text-xs text-muted-foreground ${styles.splitHint}`}>Widen the preview pane to show both terminals.</p>}
      {!active && <p className="p-3 text-sm text-muted-foreground">{runtimeReady ? "No terminal sessions. Use New terminal to start a shell." : "No terminal sessions. Start the runtime to open a shell."}</p>}
      <div className={`grid min-h-0 min-w-0 flex-1 ${styles.panes}`} data-split={Boolean(split)}>
        {records.map(session => (
          <div
            key={session.id}
            className={`min-h-0 min-w-0 data-[active=true]:outline data-[active=true]:-outline-offset-1 data-[active=true]:outline-primary/50 ${styles.pane}`}
            data-active={session.id === activeId}
            data-side={split?.[0] === session.id ? "left" : split?.[1] === session.id ? "right" : "hidden"}
          >
            <Terminal
              ref={session.kind === "command" ? commandRenderer : undefined}
              sessions={sessions}
              session={session}
              runtimeReady={runtimeReady}
              onActivate={() => { if (session.id !== activeId) select(session.id); }}
            />
          </div>
        ))}
      </div>
      <Dialog open={Boolean(renaming)} onOpenChange={open => { if (!open) setRenaming(null); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-sm" onCloseAutoFocus={event => {
          event.preventDefault();
          renameButton.current?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>Rename terminal</DialogTitle>
            <DialogDescription>Choose a display name for this session.</DialogDescription>
          </DialogHeader>
          {renaming && <form onSubmit={submitName} className="grid gap-3">
            <Label htmlFor="terminal-name">Terminal name</Label>
            <Input id="terminal-name" value={renaming.name} aria-invalid={Boolean(nameError)} onChange={event => {
              setRenaming({ ...renaming, name: event.target.value });
              setNameError(null);
            }} />
            {nameError && <p role="alert" className="text-sm text-destructive">{nameError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
              <Button type="submit">Rename</Button>
            </DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>
    </section>
  );
}
