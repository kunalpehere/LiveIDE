import type { SpawnOptions, WebContainerProcess } from "@webcontainer/api";
import { consumeProcessOutput } from "./process-output";
import { RuntimeCancelledError, waitForOperation } from "./runtime-operation";
import { TERMINAL_INPUT_LIMIT, TERMINAL_PENDING_LIMIT } from "./terminal-output";

export interface TerminalRuntime {
  // A new setup has a new signal, even if it reuses the WebContainer.
  signal: AbortSignal;
  spawn: (command: string, args: string[], options?: SpawnOptions) => Promise<WebContainerProcess>;
}

type Dimensions = NonNullable<SpawnOptions["terminal"]>;
type SessionStatus = "idle" | "starting" | "running" | "exited" | "failed" | "stopped";

export interface TerminalSession {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly kind: "command" | "shell";
  readonly status: SessionStatus;
  readonly exitCode: number | null;
  readonly error: string | null;
}

interface Execution {
  controller: AbortController;
  runtime: TerminalRuntime;
  onRuntimeAbort: () => void;
  process: WebContainerProcess | null;
  writer: WritableStreamDefaultWriter<string> | null;
  inputTail: Promise<void>;
  pendingInput: number;
}

interface SessionRecord {
  session: TerminalSession;
  execution: Execution | null;
  output: string;
  listeners: Set<(data: string) => void>;
}

const MAX_SESSIONS = 8;
const MAX_NAME_LENGTH = 48;
const emptySnapshot = { activeId: null, sessions: [] } as const;
let nextManagerId = 0;

export class TerminalSessions {
  private connection: object | null = null;
  private readonly managerId = ++nextManagerId;
  private nextId = 0;
  private readonly records = new Map<string, SessionRecord>();
  private readonly listeners = new Set<() => void>();
  private snapshot: { readonly activeId: string | null; readonly sessions: readonly TerminalSession[] } = emptySnapshot;

  constructor(private readonly projectId: string, private readonly getRuntime: () => TerminalRuntime | null) {}

  connect() {
    const connection = this.connection ?? {};
    this.connection = connection;
    return () => {
      if (this.connection === connection) this.dispose();
    };
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  isRuntimeReady() {
    if (!this.connection) return false;
    const runtime = this.getRuntime();
    return Boolean(runtime && !runtime.signal.aborted);
  }

  hasCapacity() {
    return Boolean(this.connection) && this.records.size < MAX_SESSIONS;
  }

  // The existing terminal retains its line editor and starts one process per command.
  openCommandSession() {
    return this.open("command", "Terminal").session.id;
  }

  create(name?: string, dimensions: Dimensions = { cols: 80, rows: 24 }) {
    const runtime = this.requireRuntime();
    const record = this.open("shell", name ?? `Terminal ${this.nextId + 1}`);
    void this.run(record, runtime, "jsh", [], dimensions).catch(() => undefined);
    return record.session.id;
  }

  runCommand(id: string, command: string, args: string[], dimensions?: Dimensions) {
    const runtime = this.requireRuntime();
    const record = this.requireRecord(id);
    if (record.session.kind !== "command") throw new Error("Use terminal input to send commands to a shell.");
    return this.run(record, runtime, command, args, dimensions);
  }

  activate(id: string) {
    this.requireRecord(id);
    this.publish(id);
  }

  rename(id: string, name: string) {
    this.update(this.requireRecord(id), { name: this.validName(name) });
  }

  subscribeOutput(id: string, listener: (data: string) => void, replay = true) {
    const record = this.requireRecord(id);
    if (replay && record.output) listener(record.output);
    record.listeners.add(listener);
    return () => { record.listeners.delete(listener); };
  }

  clearOutput(id: string) {
    this.requireRecord(id).output = "";
  }

  async send(id: string, data: string) {
    const runtime = this.requireRuntime();
    const { execution } = this.requireRecord(id);
    if (!execution?.writer || execution.runtime.signal !== runtime.signal || execution.controller.signal.aborted) {
      throw new Error("Terminal shell is not running.");
    }
    if (!data.length) return;
    if (data.length + execution.pendingInput > TERMINAL_INPUT_LIMIT) {
      throw new Error("Terminal input exceeds the pending input limit.");
    }
    execution.pendingInput += data.length;
    try {
      const signal = execution.controller.signal;
      // Hold queued input on our side of the SDK so a retired session cannot
      // forward keystrokes that were still waiting behind an in-flight write.
      const write = execution.inputTail.then(() => {
        if (signal.aborted || !execution.writer || this.getRuntime()?.signal !== runtime.signal) {
          throw new RuntimeCancelledError();
        }
        return waitForOperation(execution.writer.write(data), signal);
      });
      execution.inputTail = write.catch(() => undefined);
      await write;
    } finally {
      execution.pendingInput -= data.length;
    }
  }

  resize(id: string, dimensions: Dimensions) {
    const runtime = this.connection ? this.getRuntime() : null;
    const execution = this.records.get(id)?.execution;
    if (runtime && !runtime.signal.aborted && execution?.runtime.signal === runtime.signal &&
      !execution.controller.signal.aborted) execution.process?.resize?.(dimensions);
  }

  stop(id: string) {
    const record = this.records.get(id);
    if (record?.execution) this.interrupt(record, record.execution);
  }

  close(id: string) {
    const record = this.records.get(id);
    if (!record) return;
    this.remove(record);
    this.publish(this.snapshot.activeId === id ? this.records.keys().next().value ?? null : this.snapshot.activeId);
  }

  dispose() {
    if (!this.connection) return;
    this.connection = null;
    for (const record of this.records.values()) this.remove(record);
    this.publish(null);
    this.listeners.clear();
  }

  private open(kind: TerminalSession["kind"], name: string) {
    if (!this.connection) throw new Error("Terminal access is unavailable.");
    if (this.records.size >= MAX_SESSIONS) throw new Error("The workspace terminal session limit has been reached.");
    const validatedName = this.validName(name);
    const id = `${this.projectId}:terminal:${this.managerId}:${++this.nextId}`;
    const session: TerminalSession = {
      id, projectId: this.projectId, kind, name: validatedName, status: "idle", exitCode: null, error: null,
    };
    const record: SessionRecord = { session, execution: null, output: "", listeners: new Set() };
    this.records.set(id, record);
    this.publish(this.snapshot.activeId ?? id);
    return record;
  }

  private validName(name: string) {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > MAX_NAME_LENGTH || Array.from(name).some(character => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })) throw new Error("Use 1–48 characters without control characters for a terminal name.");
    return trimmed;
  }

  private requireRuntime() {
    const runtime = this.connection ? this.getRuntime() : null;
    if (!runtime || runtime.signal.aborted) throw new Error("Runtime is not ready. Start or retry it before running commands.");
    return runtime;
  }

  private requireRecord(id: string) {
    const record = this.records.get(id);
    if (!this.connection || !record) throw new Error("Terminal session is unavailable.");
    return record;
  }

  private publish(activeId = this.snapshot.activeId) {
    this.snapshot = { activeId, sessions: Array.from(this.records.values(), record => record.session) };
    for (const listener of this.listeners) listener();
  }

  private update(record: SessionRecord, changes: Partial<Pick<TerminalSession, "name" | "status" | "error" | "exitCode">>) {
    record.session = { ...record.session, ...changes };
    this.publish();
  }

  private remove(record: SessionRecord) {
    if (record.execution) this.cleanup(record, record.execution, true);
    record.listeners.clear();
    record.output = "";
    this.records.delete(record.session.id);
  }

  private interrupt(record: SessionRecord, execution: Execution) {
    if (record.execution !== execution) return;
    this.cleanup(record, execution, true);
    this.update(record, { status: "stopped" });
  }

  private cleanup(record: SessionRecord, execution: Execution, kill: boolean) {
    record.execution = null;
    execution.runtime.signal.removeEventListener("abort", execution.onRuntimeAbort);
    execution.controller.abort(new RuntimeCancelledError());
    this.releaseInput(execution);
    if (kill && execution.process) this.kill(execution.process);
  }

  private releaseInput(execution: Execution) {
    const writer = execution.writer;
    execution.writer = null;
    writer?.releaseLock();
  }

  private kill(process: WebContainerProcess) {
    void process.exit.catch(() => undefined);
    try { process.kill(); } catch { /* The runtime may already have torn down the process. */ }
  }

  private emit(record: SessionRecord, data: string) {
    // The compatibility terminal already keeps its own bounded xterm scrollback.
    if (record.session.kind === "shell") record.output = (record.output + data).slice(-TERMINAL_PENDING_LIMIT);
    for (const listener of record.listeners) listener(data);
  }

  private async run(record: SessionRecord, runtime: TerminalRuntime, command: string, args: string[], dimensions?: Dimensions) {
    if (record.execution) throw new Error("A command is already running in this session.");
    const execution: Execution = {
      controller: new AbortController(), runtime, process: null, writer: null, inputTail: Promise.resolve(), pendingInput: 0,
      onRuntimeAbort: () => this.interrupt(record, execution),
    };
    const signal = execution.controller.signal;
    record.execution = execution;
    runtime.signal.addEventListener("abort", execution.onRuntimeAbort, { once: true });
    this.update(record, { status: "starting", exitCode: null, error: null });
    try {
      if (signal.aborted) throw signal.reason;
      const pending = runtime.spawn(command, args, dimensions ? { terminal: dimensions } : undefined).then(process => {
        if (signal.aborted) this.kill(process);
        else execution.process = process;
        return process;
      });
      const process = await waitForOperation(pending, signal);
      if (signal.aborted) throw signal.reason;
      if (record.session.kind === "shell") {
        execution.writer = process.input.getWriter();
        void execution.writer.closed.catch(() => undefined);
      }
      const exit = process.exit.then(code => {
        execution.process = null;
        this.releaseInput(execution);
        return code;
      });
      let budget = 0;
      const piping = consumeProcessOutput(process.output, signal, async data => {
        if (signal.aborted) return;
        this.emit(record, data);
        budget += data.length;
        if (budget >= 16 * 1024) { budget = 0; await new Promise(resolve => setTimeout(resolve, 0)); }
      });
      const outputFailure = piping.then(() => new Promise<number>(() => undefined));
      this.update(record, { status: "running" });
      const code = await waitForOperation(Promise.race([exit, outputFailure]), signal);
      await waitForOperation(piping, signal, 1000).catch(() => {
        if (!signal.aborted) this.emit(record, "\r\n[Remaining command output could not be drained]");
      });
      if (signal.aborted) throw signal.reason;
      this.cleanup(record, execution, false);
      this.update(record, { status: "exited", exitCode: code });
      return code;
    } catch (error) {
      if (record.execution === execution) {
        this.cleanup(record, execution, true);
        this.update(record, { status: "failed", error: error instanceof Error ? error.message : "Unable to run command" });
      }
      throw error;
    }
  }
}
