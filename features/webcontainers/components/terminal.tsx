"use client";

import React, { useEffect, useRef, useState, forwardRef, useImperativeHandle, useCallback } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import "@xterm/xterm/css/xterm.css";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Search, Copy, Trash2, Download, Square } from "lucide-react";
import { cn } from "@/lib/utils";
import { RuntimeCancelledError } from "../service/runtime-operation";
import type { TerminalSession, TerminalSessions } from "../service/terminal-sessions";
import { TerminalOutputQueue, TERMINAL_SCROLLBACK, TERMINAL_HISTORY_LIMIT, TERMINAL_INPUT_LIMIT } from "../service/terminal-output";

interface TerminalProps {
  className?: string;
  theme?: "dark" | "light";
  sessions: TerminalSessions;
  session: TerminalSession;
  runtimeReady: boolean;
  onActivate?: () => void;
}
export interface TerminalRef {
  writeToTerminal: (data: string) => void;
  clearTerminal: () => void;
  focusTerminal: () => void;
}
const themes = {
  dark: { background: "#09090B", foreground: "#FAFAFA", cursor: "#FAFAFA" },
  light: { background: "#FFFFFF", foreground: "#18181B", cursor: "#18181B" },
};

const TerminalComponent = forwardRef<TerminalRef, TerminalProps>((props, ref) => {
  const { sessions } = props;
  const { id, kind, name, status } = props.session;
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const queue = useRef<TerminalOutputQueue | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const line = useRef("");
  const history = useRef<string[]>([]);
  const historyIndex = useRef(-1);
  const command = useRef(false);
  const fitToHost = useRef<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [failure, setFailure] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const write = useCallback((text: string) => queue.current?.enqueue(text), []);
  const prompt = useCallback(() => { line.current = ""; historyIndex.current = -1; write("\r\n$ "); }, [write]);
  const stopCommand = useCallback(() => {
    sessions.stop(id);
  }, [id, sessions]);
  const clear = useCallback(() => {
    line.current = ""; historyIndex.current = -1;
    sessions.clearOutput(id);
    queue.current?.clear(() => term.current?.reset());
    setTruncated(false);
    if (kind === "command") {
      write("LiveIDE terminal\r\n");
      if (!command.current) prompt();
    }
  }, [id, kind, sessions, write, prompt]);
  useImperativeHandle(ref, () => ({writeToTerminal: write, clearTerminal: clear, focusTerminal: () => term.current?.focus()}));

  useEffect(() => {
    if (!host.current) return;
    const terminal = new Terminal({cursorBlink: true, fontFamily: 'Consolas, monospace', fontSize: 14,
      convertEol: true, scrollback: TERMINAL_SCROLLBACK, theme: themes.dark});
    const fit = new FitAddon(); const finder = new SearchAddon();
    terminal.loadAddon(fit); terminal.loadAddon(finder); terminal.loadAddon(new WebLinksAddon());
    terminal.open(host.current); term.current = terminal; search.current = finder;
    const output = new TerminalOutputQueue((data, parsed) => terminal.write(data, parsed), () => setTruncated(true), () => setFailure(true));
    queue.current = output;
    const unsubscribeOutput = sessions.subscribeOutput(id, write);
    let disposed = false;
    const execute = async () => {
      if (command.current) return;
      const text = line.current.trim(); line.current = "";
      if (text && history.current.at(-1) !== text) {
        history.current.push(text);
        if (history.current.length > TERMINAL_HISTORY_LIMIT) history.current.shift();
      }
      if (!text) { prompt(); return; }
      if (text === "clear") { clear(); return; }
      if (text === "help") { write("\r\nCommands: clear, history, help. Other commands run in the project runtime.\r\nCtrl+C stops a command.\r\n"); prompt(); return; }
      if (text === "history") { write("\r\n" + history.current.map((item, index) => `${index + 1}  ${item}`).join("\r\n")); prompt(); return; }
      if (!sessions.isRuntimeReady()) { write("\r\nRuntime is not ready. Start or retry it before running commands."); prompt(); return; }
      command.current = true; setBusy(true); write("\r\n");
      try {
        const [cmd, ...args] = text.split(/\s+/);
        const code = await sessions.runCommand(id, cmd, args, {cols: terminal.cols, rows: terminal.rows});
        if (!disposed) write(`\r\nProcess exited with code ${code}.`);
      } catch (error) {
        if (!disposed) write(error instanceof RuntimeCancelledError ? "\r\nCommand stopped." : `\r\nCommand failed: ${error instanceof Error ? error.message : "Unable to run command"}`);
      } finally {
        if (!disposed) { command.current = false; setBusy(false); prompt(); }
      }
    };
    const input = terminal.onData(data => {
      if (kind === "shell") {
        void sessions.send(id, data).catch(error => {
          if (!disposed && !(error instanceof RuntimeCancelledError)) {
            setInputError(error instanceof Error ? error.message : "Terminal input could not be sent.");
          }
        });
        return;
      }
      if (data === "\x03") {
        if (command.current) stopCommand(); else {write("^C"); prompt();}
        return;
      }
      if (command.current) return;
      if (data === "\r") { void execute(); return; }
      if (data === "\x7f") { if (line.current) {line.current = line.current.slice(0, -1); write("\b \b");} return; }
      if (data === "\x1b[A" || data === "\x1b[B") {
        if (!history.current.length) return;
        if (data === "\x1b[B" && historyIndex.current === -1) return;
        if (data === "\x1b[A") historyIndex.current = historyIndex.current < 0 ? history.current.length - 1 : Math.max(0, historyIndex.current - 1);
        else historyIndex.current = historyIndex.current >= history.current.length - 1 ? -1 : historyIndex.current + 1;
        line.current = historyIndex.current < 0 ? "" : history.current[historyIndex.current];
        write("\r\x1b[2K$ " + line.current); return;
      }
      // Pasted control characters must not submit commands automatically.
      if (data.startsWith("\x1b")) return;
      const text = data.replace(/[\x00-\x1f\x7f]/g, "").slice(0, TERMINAL_INPUT_LIMIT - line.current.length);
      line.current += text; write(text);
    });
    if (kind === "command") output.enqueue("LiveIDE terminal\r\nType 'help' for available commands.\r\n$ ");
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const resize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (!disposed && host.current?.clientWidth && host.current.clientHeight) {
        try {
          const dimensions = fit.proposeDimensions();
          if (dimensions) {
            const cols = Math.max(2, Math.min(dimensions.cols, 500));
            const rows = Math.max(1, Math.min(dimensions.rows, 200));
            terminal.resize(cols, rows);
            sessions.resize(id, { cols, rows });
          }
        }
        catch { setFailure(true); }
      } }, 100);
    };
    fitToHost.current = resize;
    const observer = new ResizeObserver(resize); observer.observe(host.current); resize();
    return () => {
      disposed = true; if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect(); input.dispose(); unsubscribeOutput();
      fitToHost.current = null; command.current = false;
      output.dispose(); queue.current = null; term.current = null; search.current = null;
      // xterm's viewport schedules initialization on a timer during open().
      // Detach immediately, but allow that callback to finish before disposing
      // the renderer when Strict Mode replays the effect in the same turn.
      terminal.element?.remove();
      setTimeout(() => terminal.dispose(), 0);
    };
  }, [clear, id, kind, prompt, sessions, stopCommand, write]);
  useEffect(() => { if (term.current) term.current.options.theme = themes[props.theme ?? "dark"]; }, [props.theme]);
  useEffect(() => {
    if (term.current) term.current.options.disableStdin = kind === "shell" && status !== "running";
    if (status === "running") fitToHost.current?.();
  }, [kind, status]);
  if (failure) throw new Error("Terminal display failed");

  const copy = async () => { const selected = term.current?.getSelection(); if (selected && navigator.clipboard) await navigator.clipboard.writeText(selected).catch(() => undefined); };
  const download = () => {
    const buffer = term.current?.buffer.active; if (!buffer) return;
    const lines = Array.from({length: buffer.length}, (_, index) => buffer.getLine(index)?.translateToString(true) ?? "");
    const url = URL.createObjectURL(new Blob([lines.join("\n")], {type: "text/plain"}));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "terminal-log.txt"; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const label = kind === "command" ? "Project terminal" : `${name} terminal`;
  return <div className={cn("flex h-full min-w-0 flex-col overflow-hidden bg-background", props.className)}>
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-2 py-2 sm:px-3">
      <div className="min-w-0 truncate text-xs" title={name}>{kind === "command" ? props.runtimeReady ? busy ? "Running command" : "Ready" : "Runtime unavailable" : name}</div>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {showSearch && <Input aria-label="Search terminal" placeholder="Search..." value={searchTerm} onChange={event => {setSearchTerm(event.target.value); search.current?.findNext(event.target.value);}} className="h-6 w-32 text-xs" />}
        {kind === "command" && <Button variant="ghost" size="icon" className="size-7" aria-label="Stop terminal command" disabled={!busy} onClick={stopCommand}><Square className="size-3" /></Button>}
        <Button variant="ghost" size="icon" className="size-7" aria-label="Search terminal output" onClick={() => setShowSearch(value => !value)}><Search className="size-3" /></Button>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Copy terminal selection" onClick={copy}><Copy className="size-3" /></Button>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Download retained terminal output" onClick={download}><Download className="size-3" /></Button>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Clear terminal" onClick={clear}><Trash2 className="size-3" /></Button>
      </div>
    </div>
    {truncated && <div role="status" className="px-3 py-1 text-xs text-muted-foreground">Older pending output omitted. Download contains retained output only.</div>}
    {inputError && <div role="status" className="px-3 py-1 text-xs text-destructive">{inputError}</div>}
    <div className="relative min-h-0 flex-1"><div ref={host} onFocus={props.onActivate} role="group" aria-label={label} className="absolute inset-0 p-2" /></div>
  </div>;
});
TerminalComponent.displayName = "TerminalComponent";
export default TerminalComponent;
