import { WebContainer, type FileSystemTree, type SpawnOptions, type WebContainerProcess } from "@webcontainer/api";
import { checkBrowserRuntimeSupport, isTrustedRuntimePreviewUrl, UnsupportedRuntimeError } from "./browser-support";
import { reportClientError } from "@/lib/client-monitoring";
import { checkCancellation, RuntimeCancelledError, waitForOperation } from "./runtime-operation";
import { dependencySignature, hasSourceSensitiveDependencies, isDependencyInput, projectFiles } from "./dependency-inputs";
import { consumeProcessOutput } from "./process-output";
import type { TerminalRuntime } from "./terminal-sessions";
import { assertRuntimePath, checkExplorerExit, encodeExplorerOperation, explorerFilesystemScript, isWithinPath,
  RuntimeFilesystemError,
  type ExplorerRuntimeOperation, type RuntimeSync } from "./runtime-filesystem";

export interface StartupMetrics {
  kind: "cold" | "warm";
  dependencies: "pending" | "installed" | "reused";
  bootMs: number | null;
  mountMs: number | null;
  installMs: number | null;
  serverMs: number | null;
  totalMs: number | null;
}

export type RuntimePhase = "idle" | "booting" | "mounting" | "installing" | "starting" |
  "ready" | "stopped" | "unsupported" | "failed";

export interface RuntimeState {
  phase: RuntimePhase;
  runId: number | null;
  projectId: string | null;
  instance: WebContainer | null;
  serverUrl: string | null;
  error: string | null;
  startup: StartupMetrics | null;
}
type StateListener = () => void;
type OutputListener = (data: string) => void;
type Boot = () => Promise<WebContainer>;
type RuntimeOperation = ExplorerRuntimeOperation | { kind: "write"; path: string; content: string };
type OperationResult = "synced" | "unavailable" | { error: unknown };
type QueuedOperation = { operation: RuntimeOperation; finish: (result: OperationResult) => void };
interface SetupRun {
  projectId: string;
  controller: AbortController;
  promise: Promise<void>;
  pending: boolean;
  mutations: number;
  writeTail: Promise<void>;
  operations: QueuedOperation[];
  explorerOperations: number;
  files: Map<string, string>;
  serverDependencySignature: string | null;
  requestedFiles: string;
  forced: boolean;
  startedAt: number;
  metrics: StartupMetrics;
}
interface SessionOptions {
  bootTimeoutMs?: number;
  installTimeoutMs?: number;
  serverReadyTimeoutMs?: number;
  now?: () => number;
}
const initialState: RuntimeState = { phase: "idle", runId: null, projectId: null, instance: null, serverUrl: null, error: null, startup: null };
// Match the existing 60-second server-readiness budget. SDK boot has no cancellation API.
const BOOT_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MESSAGE = "Browser runtime initialization timed out. Retry after it finishes, or back up unsaved drafts before reloading this tab.";

export class WebContainerSessionService {
  private instance: WebContainer | null = null;
  private bootAttempt: { generation: number; promise: Promise<WebContainer> } | null = null;
  private setupTail: Promise<void> = Promise.resolve();
  private currentRun: SetupRun | null = null;
  private consumers = 0;
  private teardownTimer: ReturnType<typeof setTimeout> | null = null;
  private processes = new Set<WebContainerProcess>();
  private unsubscribeRuntimeError: (() => void) | null = null;
  private state: RuntimeState = initialState;
  private stateListeners = new Set<StateListener>();
  private outputListeners = new Set<OutputListener>();
  private activeProject: string | null = null;
  private lastFiles: FileSystemTree | null = null;
  private creationConflicts = new Set<string>();
  private generation = 0;
  private nextRunId = 0;
  private installedSignature: string | null = null;
  private installing = false;
  private mountedPaths = new Set<string>();
  private now = () => this.options.now?.() ?? performance.now();
  private measure(run: SetupRun, update: Partial<StartupMetrics>) {
    run.metrics = { ...run.metrics, ...update };
    if (this.isCurrent(run)) this.setState({ startup: run.metrics });
  }

  constructor(private readonly boot: Boot = async () => {
    checkBrowserRuntimeSupport();
    return WebContainer.boot({ coep: "require-corp" });
  }, private readonly options: SessionOptions = {}) {}

  getState = () => this.state;
  getServerSnapshot = () => initialState;
  subscribe = (listener: StateListener) => {
    this.stateListeners.add(listener);
    return () => { this.stateListeners.delete(listener); };
  };
  subscribeOutput = (listener: OutputListener) => {
    this.outputListeners.add(listener);
    return () => { this.outputListeners.delete(listener); };
  };
  private setState(update: Partial<RuntimeState>) {
    this.state = { ...this.state, ...update };
    for (const listener of this.stateListeners) listener();
  }
  private isCurrent(run: SetupRun) {
    return this.currentRun === run && !run.controller.signal.aborted;
  }

  async acquire(): Promise<WebContainer> {
    this.consumers += 1;
    if (this.teardownTimer) clearTimeout(this.teardownTimer);
    this.teardownTimer = null;
    return this.getOrBoot();
  }
  release() {
    this.consumers = Math.max(0, this.consumers - 1);
    if (this.consumers > 0 || this.teardownTimer) return;
    // Strict Mode's brief remount retains the lease and active container.
    this.teardownTimer = setTimeout(() => {
      this.teardownTimer = null;
      if (this.consumers === 0) this.teardown();
    }, 250);
  }

  private async getOrBoot(runSignal?: AbortSignal): Promise<WebContainer> {
    const generation = this.generation;
    const deadline = new AbortController();
    const timeout = new Error(BOOT_TIMEOUT_MESSAGE);
    const signal = runSignal ? AbortSignal.any([runSignal, deadline.signal]) : deadline.signal;
    const timer = setTimeout(() => deadline.abort(timeout), this.options.bootTimeoutMs ?? BOOT_TIMEOUT_MS);
    try {
      return await waitForOperation(this.bootOrJoin(signal), signal);
    } catch (error) {
      if (error === timeout && generation === this.generation) {
        // A late SDK instance must be retired before a replacement can boot.
        if (this.bootAttempt?.generation === generation) this.generation++;
        if (this.state.phase !== "stopped" && (!this.currentRun || !this.isCurrent(this.currentRun))) {
          reportClientError("runtime.startup", timeout, "booting");
          this.setState({ phase: "failed", error: timeout.message, serverUrl: null });
        }
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async bootOrJoin(signal: AbortSignal): Promise<WebContainer> {
    checkCancellation(signal);
    if (this.instance) return this.instance;
    if (this.bootAttempt) {
      const attempt = this.bootAttempt;
      if (attempt.generation === this.generation) return attempt.promise;
      // Only one SDK container may exist. Dispose a cancelled boot's late
      // result before starting its replacement, including across routes.
      const generation = this.generation;
      await waitForOperation(attempt.promise.catch(() => undefined), signal);
      checkCancellation(signal);
      if (generation !== this.generation) throw new RuntimeCancelledError();
      return this.bootOrJoin(signal);
    }
    const generation = this.generation;
    this.setState({ phase: "booting", serverUrl: null, error: null });
    const promise = Promise.resolve().then(() => this.boot()).then(instance => {
      if (generation !== this.generation) {
        instance.teardown();
        throw new RuntimeCancelledError();
      }
      this.instance = instance;
      this.unsubscribeRuntimeError = instance.on("error", ({ message }) => {
        if (generation !== this.generation) return;
        const error = new Error(message);
        if (this.currentRun && this.isCurrent(this.currentRun)) this.fail(this.currentRun, error);
        else {
          reportClientError("runtime.startup", error, this.state.phase);
          this.setState({ phase: "failed", serverUrl: null, error: message });
        }
        this.resetContainer();
      });
      this.setState({ instance, phase: this.state.phase === "booting" && !this.currentRun ? "idle" : this.state.phase });
      return instance;
    }).catch(error => {
      if (generation === this.generation && this.state.phase !== "stopped") {
        reportClientError("runtime.startup", error, "booting");
        this.setState({ phase: error instanceof UnsupportedRuntimeError ? "unsupported" : "failed",
          error: error instanceof Error ? error.message : String(error), serverUrl: null });
      }
      throw error;
    }).finally(() => {
      if (this.bootAttempt?.promise === promise) this.bootAttempt = null;
    });
    this.bootAttempt = { generation, promise };
    return promise;
  }

  setup(projectId: string, files: FileSystemTree, force = false): Promise<void> {
    return this.prepare(projectId, files, force, false);
  }

  private prepare(projectId: string, files: FileSystemTree, force: boolean, restart: boolean): Promise<void> {
    const sameProject = this.activeProject === projectId;
    const snapshotFiles = projectFiles(files);
    const requestedFiles = JSON.stringify([...snapshotFiles].sort(([a], [b]) => a.localeCompare(b)));
    this.lastFiles = files;
    const activeRun = this.currentRun;
    // Let accepted Explorer changes reach the current filesystem before an
    // automatic dependency remount can cancel them or replay an old snapshot.
    if (sameProject && activeRun?.explorerOperations && this.isCurrent(activeRun)) {
      const settled = activeRun.pending ? activeRun.promise : activeRun.writeTail;
      return settled.then(() => {
        if (this.isCurrent(activeRun) && this.lastFiles === files) return this.prepare(projectId, files, force, restart);
      });
    }
    if (sameProject && activeRun && this.isCurrent(activeRun)) {
      const snapshotSignature = dependencySignature(snapshotFiles);
      const runtimeSignature = dependencySignature(activeRun.files);
      // An explicit Restart may replace ordinary startup. Forced preparation and
      // repeated Restart can join a compatible run for the same snapshot.
      const canJoin = !force || ((!restart || activeRun.forced) && activeRun.requestedFiles === requestedFiles);
      if (activeRun.pending && canJoin &&
        snapshotSignature === runtimeSignature &&
        (this.state.phase !== "starting" || this.installedSignature === runtimeSignature)) return activeRun.promise;
      // A terminal can make installed packages uncertain without making the
      // running server obsolete. Compare the workspace's dependency inputs
      // against the server's startup inputs. Only setup revalidates installs.
      if (!force && this.state.phase === "ready" && this.instance && this.state.serverUrl &&
        snapshotSignature === runtimeSignature && snapshotSignature === activeRun.serverDependencySignature) {
        // A tree refresh can change membership without remounting, including
        // on rename. Keep preview writes scoped to the current file paths.
        const runtimeFiles = activeRun.files;
        for (const path of runtimeFiles.keys()) {
          if (!snapshotFiles.has(path)) runtimeFiles.delete(path);
        }
        for (const [path, content] of snapshotFiles) {
          if (!runtimeFiles.has(path)) runtimeFiles.set(path, content);
        }
        return activeRun.promise;
      }
    }
    // File saves must not implicitly resume a stopped or failed runtime.
    if (!force && sameProject && ["stopped", "failed", "unsupported"].includes(this.state.phase)) return Promise.resolve();
    if (sameProject && this.instance) {
      for (const path of this.creationConflicts) {
        let tree = files;
        const parts = path.split("/");
        for (const [index, part] of parts.entries()) {
          if (!Object.hasOwn(tree, part)) break;
          const entry = tree[part];
          if (index === parts.length - 1 || !("directory" in entry)) {
            return Promise.reject(new Error("Runtime mount would overwrite a conflicting path"));
          }
          tree = entry.directory;
        }
      }
    }
    this.cancelRun();
    if (!sameProject && this.activeProject !== null) {
      this.resetContainer();
      this.setupTail = Promise.resolve();
    }
    this.activeProject = projectId;
    const run: SetupRun = { projectId, controller: new AbortController(), promise: Promise.resolve(), pending: true,
      mutations: 0, writeTail: Promise.resolve(), operations: [], explorerOperations: 0,
      files: snapshotFiles, serverDependencySignature: null, requestedFiles, forced: force, startedAt: this.now(),
      metrics: { kind: this.installedSignature === null ? "cold" : "warm", dependencies: "pending",
        bootMs: null, mountMs: null, installMs: null, serverMs: null, totalMs: null } };
    this.currentRun = run;
    this.setState({ projectId, runId: ++this.nextRunId, phase: this.instance ? "mounting" : "booting",
      serverUrl: null, error: null, startup: run.metrics });
    const operation = this.setupTail.then(() => this.performSetup(run, files)).finally(() => { run.pending = false; });
    this.setupTail = operation.catch(() => undefined);
    run.promise = waitForOperation(operation, run.controller.signal);
    return run.promise;
  }
  restart(projectId = this.activeProject, files = this.lastFiles) {
    if (!projectId || !files || this.activeProject !== projectId) return Promise.resolve();
    return this.prepare(projectId, files, true, true);
  }
  stop(projectId = this.activeProject) {
    if (projectId !== this.activeProject) return;
    this.cancelRun();
    this.setState({ phase: "stopped", serverUrl: null, error: null });
  }

  private async performSetup(run: SetupRun, files: FileSystemTree) {
    const signal = run.controller.signal;
    try {
      checkCancellation(signal);
      const instance = await this.getOrBoot(signal);
      checkCancellation(signal);
      this.measure(run, { bootMs: this.now() - run.startedAt });
      const mountStarted = this.now();
      this.setState({ phase: "mounting", serverUrl: null, error: null });
      run.mutations += 1;
      try {
        const snapshotPaths = projectFiles(files);
        for (const path of this.mountedPaths) {
          if (!snapshotPaths.has(path)) await instance.fs.rm(path, { force: true });
          checkCancellation(signal);
        }
        await instance.mount(files);
        checkCancellation(signal);
        this.mountedPaths = new Set(snapshotPaths.keys());
      }
      finally { run.mutations -= 1; }
      checkCancellation(signal);
      await this.flushWrites(run, instance);
      this.measure(run, { mountMs: this.now() - mountStarted });
      const installStarted = this.now();
      let didInstall = false;
      while (this.installedSignature !== dependencySignature(run.files)) {
        const signature = dependencySignature(run.files);
        this.installedSignature = null;
        this.installing = true;
        didInstall = true;
        this.setState({ phase: "installing" });
        let installSettled = false;
        try {
          const install = await this.spawnForRun(run, instance, "npm", ["install"]);
          this.pipeOutput(run, install);
          const installExit = await waitForOperation(install.exit, signal, this.options.installTimeoutMs ?? 180_000,
            "Dependency installation timed out. Retry the runtime.");
          installSettled = true;
          if (installExit !== 0) throw new Error(`Dependency installation failed with exit code ${installExit}`);
          checkCancellation(signal);
          await this.flushWrites(run, instance);
          // A manifest saved during installation requires a subsequent install.
          if (signature === dependencySignature(run.files)) this.installedSignature = signature;
        } finally { if (this.currentRun === run && installSettled) this.installing = false; }
      }
      const serverDependencySignature = this.installedSignature;
      this.measure(run, { installMs: didInstall ? this.now() - installStarted : 0,
        dependencies: didInstall ? "installed" : "reused" });
      const serverStarted = this.now();
      this.setState({ phase: "starting" });
      const serverUrl = await this.startServer(run, instance);
      checkCancellation(signal);
      await this.flushWrites(run, instance);
      checkCancellation(signal);
      if (serverDependencySignature !== dependencySignature(run.files)) {
        throw new Error("Dependency inputs changed while the development server was starting. Retry the runtime.");
      }
      run.serverDependencySignature = serverDependencySignature;
      this.measure(run, { serverMs: this.now() - serverStarted, totalMs: this.now() - run.startedAt });
      if (this.isCurrent(run)) this.setState({ phase: "ready", serverUrl });
    } catch (error) {
      this.fail(run, error);
      throw error;
    }
  }

  private async startServer(run: SetupRun, instance: WebContainer) {
    const signal = run.controller.signal;
    let resolveReady!: (url: string) => void;
    const ready = new Promise<string>(resolve => { resolveReady = resolve; });
    const removeListener = instance.on("server-ready", (_port, url) => {
      if (this.isCurrent(run) && isTrustedRuntimePreviewUrl(url)) resolveReady(url);
    });
    let listening = true;
    const unsubscribe = () => { if (listening) { listening = false; removeListener(); } };
    signal.addEventListener("abort", unsubscribe, { once: true });
    try {
      const server = await this.spawnForRun(run, instance, "npm", ["run", "start"]);
      this.pipeOutput(run, server);
      const exitedBeforeReady = server.exit.then(code => {
        throw new Error(`Development server exited before becoming ready (exit code ${code})`);
      });
      const url = await waitForOperation(Promise.race([ready, exitedBeforeReady]), signal,
        this.options.serverReadyTimeoutMs ?? 60_000, "Development server did not provide a trusted preview URL in time. Check the runtime output and retry.");
      checkCancellation(signal);
      // Readiness is not permanent: the process can exit after serving a preview.
      void server.exit.then(code => {
        if (!this.isCurrent(run)) return;
        if (code === 0) this.stop(run.projectId);
        else this.fail(run, new Error(`Development server exited with code ${code}`));
      }, error => this.fail(run, error));
      return url;
    } finally {
      signal.removeEventListener("abort", unsubscribe);
      unsubscribe();
    }
  }

  private async startProcess(run: SetupRun, instance: WebContainer, command: string, args: string[], options?: SpawnOptions) {
    checkCancellation(run.controller.signal);
    run.mutations += 1;
    try { return await instance.spawn(command, args, options); }
    finally { run.mutations -= 1; }
  }
  private async spawnForRun(run: SetupRun, instance: WebContainer, command: string, args: string[], options?: SpawnOptions) {
    const process = await this.startProcess(run, instance, command, args, options);
    if (!this.isCurrent(run)) {
      process.kill();
      void process.exit.catch(() => undefined);
      checkCancellation(run.controller.signal);
      throw new RuntimeCancelledError();
    }
    this.processes.add(process);
    void process.exit.then(() => this.processes.delete(process), () => this.processes.delete(process));
    return process;
  }
  async spawn(command: string, args: string[] = [], options?: SpawnOptions, projectId = this.activeProject) {
    const run = this.currentRun;
    if (!run || !this.instance || projectId !== this.activeProject || this.state.phase !== "ready" || !this.isCurrent(run)) {
      throw new Error("Runtime is not ready. Start or retry it before running commands.");
    }
    // User shell commands may modify node_modules or manifests outside saves.
    this.installedSignature = null;
    return waitForOperation(this.spawnForRun(run, this.instance, command, args, options), run.controller.signal);
  }
  terminalRuntime(projectId: string): TerminalRuntime | null {
    const run = this.currentRun;
    const instance = this.instance;
    if (!run || !instance || run.projectId !== projectId || this.state.phase !== "ready" || !this.isCurrent(run)) return null;
    return {
      signal: run.controller.signal,
      spawn: (command, args, options) => {
        // Session owners retire their handles on this run's abort signal,
        // including handles that arrive after a stop, restart or workspace switch.
        checkCancellation(run.controller.signal);
        this.installedSignature = null;
        return this.startProcess(run, instance, command, args, options);
      },
    };
  }
  private pipeOutput(run: SetupRun, process: WebContainerProcess) {
    let outputBudget = 0;
    void consumeProcessOutput(process.output, run.controller.signal, async data => {
      if (!run.controller.signal.aborted) {
        // SDK output can arrive as many immediately-resolved chunks. Yield to
        // input/layout instead of starving the browser's task queue.
        outputBudget += data.length;
      }
      if (this.isCurrent(run)) for (const listener of this.outputListeners) listener(data);
      if (outputBudget >= 16 * 1024) { outputBudget = 0; await new Promise(resolve => setTimeout(resolve, 0)); }
    }).catch(error => this.fail(run, error));
  }
  async writeFile(filePath: string, content: string, projectId = this.activeProject, existingOnly = false) {
    return this.queueOperation({ kind: "write", path: filePath, content }, projectId, existingOnly);
  }

  async syncExplorer(operation: ExplorerRuntimeOperation, projectId = this.activeProject) {
    if (operation.kind === "remove") {
      for (const entry of operation.entries) {
        assertRuntimePath(entry.path);
        if (!isWithinPath(entry.path, operation.path)) {
          throw new RuntimeFilesystemError("invalid-payload", "Runtime deletion exceeds the selected path.");
        }
      }
    }
    return this.queueOperation(operation, projectId);
  }

  private async queueOperation(operation: RuntimeOperation, projectId: string | null, existingOnly = false): Promise<RuntimeSync> {
    const run = this.currentRun;
    const instance = this.instance;
    if (!run || projectId !== this.activeProject || !this.isCurrent(run)) return "unavailable";
    const { kind, path } = operation;
    assertRuntimePath(path);
    if (kind === "write" && existingOnly && !run.files.has(path)) return "unavailable";

    if (kind === "remove") {
      for (const filePath of run.files.keys()) {
        if (isWithinPath(filePath, path)) run.files.delete(filePath);
      }
    } else if (kind !== "create-directory") {
      run.files.set(path, operation.content);
    }
    // Drop unsent writes from the deleted generation. An in-flight write is
    // already off the queue and finishes before the removal can run.
    if (kind === "remove" || kind === "write") {
      run.operations = run.operations.filter(queued => {
        const previous = queued.operation;
        if (previous.kind !== "write" ||
          !(kind === "remove" ? isWithinPath(previous.path, path) : previous.path === path)) return true;
        queued.finish("unavailable");
        return false;
      });
    }
    if (kind !== "write") run.explorerOperations += 1;
    const completion = new Promise<OperationResult>(finish => run.operations.push({ operation, finish }));
    if (!instance || this.state.phase !== "ready") return "pending";

    void this.flushWrites(run, instance).catch(() => undefined);
    try {
      const result = await waitForOperation(completion, run.controller.signal);
      if (typeof result !== "string") throw result.error;
      return result;
    } catch (error) {
      if (run.controller.signal.aborted && !(error instanceof RuntimeFilesystemError)) return "unavailable";
      throw error;
    }
  }

  private flushWrites(run: SetupRun, instance: WebContainer) {
    const signal = run.controller.signal;
    const operation = run.writeTail.then(async () => {
      checkCancellation(signal);
      run.mutations += 1;
      try {
        while (run.operations.length) {
          checkCancellation(signal);
          const queued = run.operations.shift()!;
          const { operation } = queued;
          try {
            await this.applyRuntimeOperation(run, instance, operation);
            queued.finish("synced");
          } catch (error) {
            queued.finish({ error });
            if (!this.isCurrent(run)) throw error;
            const dependencyWrite = (operation.kind === "remove"
              ? operation.entries.some(entry => isDependencyInput(entry.path))
              : isDependencyInput(operation.path)) || hasSourceSensitiveDependencies(run.files);
            if (dependencyWrite) {
              this.installedSignature = null;
              if (this.state.phase !== "ready") {
                throw new RuntimeFilesystemError("transport", "Could not synchronize dependency inputs. Retry the runtime.", { cause: error });
              }
            }
            reportClientError("runtime.setup", error, this.state.phase);
          } finally {
            if (operation.kind !== "write") run.explorerOperations -= 1;
          }
        }
      } finally { run.mutations -= 1; }
    });
    run.writeTail = operation.catch(() => undefined);
    return waitForOperation(operation, signal);
  }

  private async applyRuntimeOperation(run: SetupRun, instance: WebContainer, operation: RuntimeOperation) {
    const { kind, path } = operation;
    const signal = run.controller.signal;
    if ([...this.creationConflicts].some(conflict =>
      kind === "remove" ? isWithinPath(conflict, path) || isWithinPath(path, conflict)
        : isWithinPath(path, conflict) && (kind === "write" || path !== conflict))) {
      throw new RuntimeFilesystemError("conflict", "Runtime path is protected after a conflicting or unsuccessful creation.");
    }
    if (kind === "write") {
      const folder = path.split("/").slice(0, -1).join("/");
      if (folder) await instance.fs.mkdir(folder, { recursive: true });
      checkCancellation(signal);
      await instance.fs.writeFile(path, operation.content);
    } else {
      // Protect against later writes after an exclusive create finds an
      // unexpected runtime entry. A successful exclusive retry clears it.
      if (kind !== "remove") this.creationConflicts.add(path);
      else for (const entry of operation.entries) this.mountedPaths.delete(entry.path);
      const argument = encodeExplorerOperation(operation);
      await this.runExplorerFilesystem(run, instance, argument);
      checkCancellation(signal);
      if (kind !== "remove") this.creationConflicts.delete(path);
    }
    checkCancellation(signal);
    if (kind === "write" || kind === "create-file") {
      this.mountedPaths.add(path);
    }
  }

  private async runExplorerFilesystem(run: SetupRun, instance: WebContainer, argument: string) {
    const signal = run.controller.signal;
    let child: WebContainerProcess | undefined;
    let spawnSettled = false;
    const spawned = this.spawnForRun(run, instance, "node", ["-e", explorerFilesystemScript, "--", argument], { output: false });
    const execution = spawned.finally(() => { spawnSettled = true; }).then(process => {
      child = process;
      return process.exit;
    });
    let exit: number;
    try {
      exit = await waitForOperation(execution, signal, 10_000, "Runtime filesystem helper timed out.");
    } catch (error) {
      if (signal.aborted) throw error;
      const failure = new RuntimeFilesystemError(
        "transport", "Runtime filesystem helper did not complete.", { cause: error },
      );
      if (child) {
        // A timeout is safe to recover from only once the child has stopped.
        try {
          child.kill();
          await waitForOperation(child.exit, signal, 2_000);
        } catch {
          this.fail(run, failure);
        }
      } else if (!spawnSettled) {
        // Without a process handle, retire this container before a late call
        // can mutate paths behind later queued operations.
        this.fail(run, failure);
      }
      throw failure;
    }
    checkExplorerExit(exit);
  }

  private fail(run: SetupRun, error: unknown) {
    if (!this.isCurrent(run)) return;
    const phase = this.state.phase;
    reportClientError("runtime.setup", error, this.state.phase);
    this.cancelRun(error);
    if (phase === "mounting") this.resetContainer();
    this.setState({ phase: error instanceof UnsupportedRuntimeError ? "unsupported" : "failed", serverUrl: null,
      error: error instanceof Error ? error.message : String(error) });
  }
  private cancelRun(reason: unknown = new RuntimeCancelledError()) {
    const run = this.currentRun;
    run?.controller.abort(reason);
    if (run) run.operations.length = 0;
    if (this.installing) {
      this.installedSignature = null;
      this.installing = false;
      // Killing npm can leave partial dependency mutations in flight.
      this.resetContainer();
      this.setupTail = Promise.resolve();
    }
    for (const process of this.processes) process.kill();
    this.processes.clear();
    // Mount and spawn have no cancellation API. Retire their container so
    // late completion cannot mutate the replacement project's filesystem.
    if (run && run.mutations > 0) {
      this.resetContainer();
      this.setupTail = Promise.resolve();
    }
  }
  private resetContainer() {
    this.installedSignature = null;
    this.mountedPaths.clear();
    this.creationConflicts.clear();
    this.generation += 1;
    this.unsubscribeRuntimeError?.();
    this.unsubscribeRuntimeError = null;
    this.instance?.teardown();
    this.instance = null;
    this.setState({ instance: null });
    // Keep a pending boot as a barrier until its late result is disposed.
  }
  teardown() {
    this.cancelRun();
    if (this.teardownTimer) clearTimeout(this.teardownTimer);
    this.teardownTimer = null;
    this.resetContainer();
    this.setupTail = Promise.resolve();
    this.currentRun = null;
    this.activeProject = null;
    this.lastFiles = null;
    this.setState({ ...initialState, phase: "stopped" });
  }
}

const webContainerService = new WebContainerSessionService();
export default webContainerService;
