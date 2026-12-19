import { expect, it, vi } from "vitest";
import { TerminalSessions } from "@/features/webcontainers/service/terminal-sessions";
import { TERMINAL_INPUT_LIMIT, TERMINAL_PENDING_LIMIT } from "@/features/webcontainers/service/terminal-output";
import { deferred, flushRuntime, processFixture } from "./fixtures/webcontainer";

function shellFixture() {
  const exit = deferred<number>();
  const { process } = processFixture(exit.promise);
  const write = vi.fn<(data: string) => void | Promise<void>>();
  process.input = new WritableStream({ write: data => write(data) });
  let stream!: ReadableStreamDefaultController<string>;
  process.output = new ReadableStream({ start(controller) { stream = controller; } });
  return { process, write, stream, exit };
}

function manager() {
  const runtime = new AbortController();
  const spawn = vi.fn();
  const sessions = new TerminalSessions("project-a", () => ({ signal: runtime.signal, spawn }));
  sessions.connect();
  return { sessions, spawn, runtime };
}

it("owns independent shells, streams and output and switches or renames them in place", async () => {
  const { sessions, spawn } = manager();
  const first = shellFixture();
  const second = shellFixture();
  spawn.mockResolvedValueOnce(first.process).mockResolvedValueOnce(second.process);
  const left = sessions.create("Build", { cols: 90, rows: 28 });
  const right = sessions.create();
  expect(left).not.toBe(right);
  await flushRuntime();
  expect(spawn.mock.calls).toEqual([
    ["jsh", [], { terminal: { cols: 90, rows: 28 } }],
    ["jsh", [], { terminal: { cols: 80, rows: 24 } }],
  ]);
  expect(sessions.getSnapshot()).toMatchObject({
    activeId: left,
    sessions: [{ projectId: "project-a", status: "running" }, { projectId: "project-a", status: "running" }],
  });
  const leftOutput = vi.fn();
  const rightOutput = vi.fn();
  sessions.subscribeOutput(left, leftOutput);
  sessions.subscribeOutput(right, rightOutput);
  await sessions.send(left, "first\r");
  sessions.activate(right);
  sessions.rename(right, "  Preview  ");
  await sessions.send(right, "second\r");
  first.stream.enqueue("build output");
  second.stream.enqueue("preview output");
  await flushRuntime();
  expect(leftOutput.mock.calls).toEqual([["build output"]]);
  expect(rightOutput.mock.calls).toEqual([["preview output"]]);
  expect(first.write.mock.calls).toEqual([["first\r"]]);
  expect(second.write.mock.calls).toEqual([["second\r"]]);
  expect(sessions.getSnapshot()).toMatchObject({ activeId: right, sessions: [{ name: "Build" }, { name: "Preview" }] });
  expect(() => sessions.rename(right, "\nPreview")).toThrow("48 characters");
  expect(() => sessions.rename(right, " ")).toThrow("48 characters");
  const replay = vi.fn();
  sessions.subscribeOutput(left, replay);
  expect(replay).toHaveBeenCalledExactlyOnceWith("build output");

  sessions.close(right);
  sessions.close(right);
  expect(second.process.kill).toHaveBeenCalledOnce();
  expect(second.process.input.locked).toBe(false);
  expect(second.process.output.locked).toBe(false);
  expect(first.process.kill).not.toHaveBeenCalled();
  expect(sessions.getSnapshot().activeId).toBe(left);
  sessions.close(left);
  expect(sessions.getSnapshot()).toEqual({ activeId: null, sessions: [] });
});

it("records unexpected exit and spawn failure without affecting another shell", async () => {
  const { sessions, spawn } = manager();
  const good = shellFixture();
  const exiting = shellFixture();
  spawn.mockResolvedValueOnce(good.process).mockRejectedValueOnce(new Error("Shell unavailable"))
    .mockResolvedValueOnce(exiting.process);
  const running = sessions.create();
  const failed = sessions.create();
  const exited = sessions.create();
  await flushRuntime();
  exiting.stream.enqueue("last output");
  exiting.stream.close();
  exiting.exit.resolve(7);
  await flushRuntime();
  expect(sessions.getSnapshot().sessions).toMatchObject([
    { id: running, status: "running" },
    { id: failed, status: "failed", error: "Shell unavailable" },
    { id: exited, status: "exited", exitCode: 7 },
  ]);
  await expect(sessions.send(exited, "ls")).rejects.toThrow("not running");
  expect(exiting.process.kill).not.toHaveBeenCalled();
  expect(exiting.process.input.locked).toBe(false);
  expect(good.process.kill).not.toHaveBeenCalled();
  sessions.dispose();
  sessions.dispose();
  expect(good.process.kill).toHaveBeenCalledOnce();
});

it("cleans up late spawns and pending input across a runtime change without touching its replacement", async () => {
  let generation = new AbortController();
  const spawn = vi.fn();
  const sessions = new TerminalSessions("project-a", () => ({ signal: generation.signal, spawn }));
  sessions.connect();
  const pendingSpawn = deferred<ReturnType<typeof shellFixture>["process"]>();
  const pendingInput = deferred<void>();
  const old = shellFixture();
  const late = shellFixture();
  const current = shellFixture();
  old.write.mockReturnValue(pendingInput.promise);
  spawn.mockResolvedValueOnce(old.process).mockReturnValueOnce(pendingSpawn.promise).mockResolvedValueOnce(current.process);
  const oldId = sessions.create();
  const lateId = sessions.create();
  const output = vi.fn();
  sessions.subscribeOutput(oldId, output);
  await flushRuntime();
  const sending = expect(sessions.send(oldId, "old input")).rejects.toThrow("cancelled");
  await flushRuntime();
  const queued = expect(sessions.send(oldId, "queued input")).rejects.toThrow("cancelled");
  generation.abort();
  generation = new AbortController();
  const newId = sessions.create();
  pendingSpawn.resolve(late.process);
  pendingInput.resolve();
  old.stream.enqueue("stale output");
  await sending;
  await queued;
  await flushRuntime();
  expect(old.process.kill).toHaveBeenCalledOnce();
  expect(late.process.kill).toHaveBeenCalledOnce();
  expect(output).not.toHaveBeenCalled();
  expect(old.write.mock.calls).toEqual([["old input"]]);
  expect(sessions.getSnapshot().sessions).toMatchObject([
    { id: oldId, status: "stopped" }, { id: lateId, status: "stopped" }, { id: newId, status: "running" },
  ]);
  await expect(sessions.send(oldId, "stale")).rejects.toThrow("not running");
  await sessions.send(newId, "current");
  expect(current.write).toHaveBeenCalledExactlyOnceWith("current");
  sessions.dispose();
});

it("bounds stored output and rejects excessive input and session counts", async () => {
  const { sessions, spawn } = manager();
  const shell = shellFixture();
  spawn.mockResolvedValueOnce(shell.process).mockImplementation(() => new Promise(() => undefined));
  const id = sessions.create();
  await flushRuntime();
  shell.stream.enqueue("prefix" + "o".repeat(TERMINAL_PENDING_LIMIT));
  await flushRuntime();
  const replay = vi.fn();
  sessions.subscribeOutput(id, replay);
  expect(replay).toHaveBeenCalledExactlyOnceWith("o".repeat(TERMINAL_PENDING_LIMIT));
  await expect(sessions.send(id, "i".repeat(TERMINAL_INPUT_LIMIT + 1))).rejects.toThrow("input limit");
  for (let i = 1; i < 8; i++) sessions.create();
  expect(() => sessions.create()).toThrow("session limit");
  sessions.dispose();
  expect(() => sessions.create()).toThrow("Runtime is not ready");
  expect(() => sessions.activate(id)).toThrow("session is unavailable");
});

it("ignores stale cleanup after reconnecting the manager", () => {
  const sessions = new TerminalSessions("project-a", () => null);
  const disconnect = sessions.connect();
  const oldId = sessions.openCommandSession();
  sessions.dispose();
  const disconnectCurrent = sessions.connect();
  const currentId = sessions.openCommandSession();
  disconnect();
  expect(currentId).not.toBe(oldId);
  expect(sessions.getSnapshot().activeId).toBe(currentId);
  disconnectCurrent();
  expect(sessions.getSnapshot().activeId).toBeNull();
});
