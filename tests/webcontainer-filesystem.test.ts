import { spawn as spawnChild, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { WebContainerProcess } from "@webcontainer/api";
import { afterEach, expect, it, vi } from "vitest";
import { WebContainerSessionService } from "@/features/webcontainers/service/webContainerService";
import { checkExplorerExit, encodeExplorerOperation, explorerFilesystemScript, MAX_EXPLORER_ARGUMENT_BYTES,
  type RuntimeEntry } from "@/features/webcontainers/service/runtime-filesystem";
import { deferred, flushRuntime, processFixture, runtimeFixture } from "./fixtures/webcontainer";

const temporaryRoot = resolve(tmpdir());
const directories: string[] = [];
const children = new Set<ReturnType<typeof launchLocalHelper>>();
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all([...children].map(async child => {
    child.kill();
    await child.exit;
  }));
  for (const directory of directories.splice(0)) {
    if (dirname(directory) !== temporaryRoot) throw new Error("Invalid temporary test directory");
    rmSync(directory, { recursive: true, force: true });
  }
});

function launchLocalHelper(directory: string, args: string[]) {
  const child = spawnChild(process.execPath, args, {
    cwd: directory, stdio: ["pipe", "ignore", "ignore"], windowsHide: true,
  });
  child.stdin.on("error", () => undefined);
  const result = {
    exit: new Promise<number>(resolveExit => {
      child.once("error", () => resolveExit(1));
      child.once("close", code => resolveExit(code ?? 1));
    }),
    kill: () => { child.kill(); },
    write: (data: string) => { child.stdin.write(data); },
  };
  children.add(result);
  void result.exit.then(() => children.delete(result));
  return result;
}

function filesystemFixture() {
  const directory = mkdtempSync(join(temporaryRoot, "liveide-runtime-test-"));
  directories.push(directory);
  const runtime = runtimeFixture();
  const spawn = vi.mocked(runtime.instance.spawn as (command: string, args?: string[]) => Promise<WebContainerProcess>);
  const start = spawn.getMockImplementation()!;
  const inputWrite = vi.fn<(data: string) => void>();
  spawn.mockImplementation(async (command, args) => {
    if (command !== "node") return start(command, args);
    const child = launchLocalHelper(directory, args ?? []);
    const { process } = processFixture(child.exit);
    process.kill = vi.fn(child.kill);
    // Match the SDK's write-only input adapter. Closing the wrapper does
    // nothing to the process input, so its stdin never receives EOF.
    process.input = new WritableStream({
      write: data => { inputWrite(data); child.write(data); },
    });
    return process;
  });
  vi.mocked(runtime.instance.fs.writeFile).mockImplementation(async (path, content) => {
    writeFileSync(join(directory, path), content);
  });
  return { directory, runtime, spawn, inputWrite, service: new WebContainerSessionService(async () => runtime.instance) };
}

const remove = (path: string, entries: RuntimeEntry[] = [{ kind: "file", path }]) =>
  ({ kind: "remove" as const, path, entries });

it("creates an empty directory without stdin even though closing the SDK-like writer supplies no EOF", async () => {
  const { directory, service, spawn, inputWrite } = filesystemFixture();
  await service.setup("one", {});
  await expect(service.syncExplorer({ kind: "create-directory", path: "empty" })).resolves.toBe("synced");
  expect(lstatSync(join(directory, "empty")).isDirectory()).toBe(true);
  expect(inputWrite).not.toHaveBeenCalled();

  const legacy = await spawn("node", ["-e", 'JSON.parse(require("fs").readFileSync(0, "utf8"))']);
  const writer = legacy.input.getWriter();
  await writer.write("{}");
  await writer.close();
  writer.releaseLock();
  await expect(Promise.race([
    legacy.exit,
    new Promise(resolveTimeout => setTimeout(() => resolveTimeout("still running"), 150)),
  ])).resolves.toBe("still running");
  legacy.kill();
  await legacy.exit;
});

it("passes multiline Unicode and shell metacharacters as literal file content", async () => {
  const { directory, service, spawn, inputWrite } = filesystemFixture();
  await service.setup("one", {});
  const operation = {
    kind: "create-file" as const, path: "résumé & notes.txt",
    content: "  café 🙂\r\n'quoted' \"double quoted\"\n$(touch ESCAPED) & | > < ; `tick` \\ \t\n",
  };
  await expect(service.syncExplorer(operation)).resolves.toBe("synced");
  expect(readFileSync(join(directory, operation.path), "utf8")).toBe(operation.content);
  expect(existsSync(join(directory, "ESCAPED"))).toBe(false);
  const [, args] = spawn.mock.calls.find(([command]) => command === "node")!;
  expect(args?.slice(0, 3)).toEqual(["-e", explorerFilesystemScript, "--"]);
  expect(JSON.parse(Buffer.from(args![3], "base64").toString("utf8"))).toEqual(operation);
  expect(inputWrite).not.toHaveBeenCalled();
});

it("avoids the browser eval escape trigger and still rejects literal backslashes and NUL before removal", () => {
  const { directory } = filesystemFixture();
  mkdirSync(join(directory, "folder"));
  writeFileSync(join(directory, "folder", "keep"), "original");
  const backslash = String.fromCharCode(92);
  expect(explorerFilesystemScript).not.toContain(`path.includes(${JSON.stringify(backslash)})`);
  expect(explorerFilesystemScript).not.toContain(`path.includes("${backslash}0")`);

  const validPath = "folder/nested-0";
  const create = encodeExplorerOperation({ kind: "create-directory", path: validPath });
  const created = spawnSync(process.execPath, ["-e", explorerFilesystemScript, "--", create],
    { cwd: directory, stdio: "ignore", windowsHide: true });
  expect(created.error).toBeUndefined();
  expect(created.status).toBe(0);
  expect(lstatSync(join(directory, validPath)).isDirectory()).toBe(true);

  for (const forbiddenCharacter of [backslash, String.fromCharCode(0)]) {
    const argument = encodeExplorerOperation(remove("folder", [
      { kind: "file", path: "folder/keep" },
      { kind: "file", path: `folder/invalid${forbiddenCharacter}name` },
      { kind: "directory", path: "folder" },
    ]));
    const result = spawnSync(process.execPath, ["-e", explorerFilesystemScript, "--", argument],
      { cwd: directory, stdio: "ignore", windowsHide: true });
    expect(result.error).toBeUndefined();
    expect(() => checkExplorerExit(result.status!)).toThrow(
      expect.objectContaining({ code: "invalid-payload" }),
    );
    expect(readFileSync(join(directory, "folder", "keep"), "utf8")).toBe("original");
  }
});

it("recreates a deleted folder as a file, then a folder, and preserves exact nested names", async () => {
  const { directory, service } = filesystemFixture();
  mkdirSync(join(directory, "nested"));
  writeFileSync(join(directory, "nested", "Dockerfile"), "untouched");
  await service.setup("one", {});

  const folder = { kind: "create-directory" as const, path: "Dockerfile" };
  expect(await service.syncExplorer(folder)).toBe("synced");
  await service.syncExplorer({ kind: "create-file", path: "Dockerfile/.gitignore", content: "" });
  const removeFolder = remove("Dockerfile", [
    { kind: "file", path: "Dockerfile/.gitignore" },
    { kind: "directory", path: "Dockerfile" },
  ]);
  const createFile = { kind: "create-file" as const, path: "Dockerfile", content: "" };
  // Enqueue dependent operations without awaiting the delete.
  expect(await Promise.all([service.syncExplorer(removeFolder), service.syncExplorer(createFile)]))
    .toEqual(["synced", "synced"]);
  expect(lstatSync(join(directory, "Dockerfile")).isFile()).toBe(true);
  expect(readFileSync(join(directory, "Dockerfile"), "utf8")).toBe("");
  await service.syncExplorer(remove("Dockerfile"));
  await service.syncExplorer(remove("Dockerfile"));
  await service.syncExplorer(createFile);
  await service.syncExplorer(remove("Dockerfile"));
  await service.syncExplorer(folder);
  await service.syncExplorer(remove("Dockerfile", [{ kind: "directory", path: "Dockerfile" }]));
  await service.syncExplorer(folder);
  expect(lstatSync(join(directory, "Dockerfile")).isDirectory()).toBe(true);
  expect(readFileSync(join(directory, "nested", "Dockerfile"), "utf8")).toBe("untouched");
});

it("preserves generated entries, rejects collisions, and lets unrelated writes finish", async () => {
  const { directory, service } = filesystemFixture();
  mkdirSync(join(directory, "src"), { recursive: true });
  writeFileSync(join(directory, "src", "generated"), "keep");
  writeFileSync(join(directory, "src", "tracked"), "delete");
  writeFileSync(join(directory, "existing"), "keep");
  await service.setup("one", {});
  await expect(service.syncExplorer(remove("src", [
    { kind: "file", path: "src/tracked" },
    { kind: "directory", path: "src" },
  ]))).rejects.toMatchObject({ code: "conflict" });
  expect(existsSync(join(directory, "src", "tracked"))).toBe(false);
  expect(readFileSync(join(directory, "src", "generated"), "utf8")).toBe("keep");
  await expect(service.syncExplorer({ kind: "create-file", path: "existing", content: "replace" }))
    .rejects.toMatchObject({ code: "conflict" });
  await expect(service.writeFile("existing", "replace")).rejects.toThrow();
  await expect(service.syncExplorer(remove("existing"))).rejects.toThrow();
  await expect(service.syncExplorer(remove("src", [{ kind: "file", path: "existing" }]))).rejects.toThrow();
  await expect(service.syncExplorer(remove("../existing"))).rejects.toThrow();
  expect(readFileSync(join(directory, "existing"), "utf8")).toBe("keep");
  await expect(service.writeFile("src", "conflict")).rejects.toThrow();
  await expect(service.writeFile("other", "separate")).resolves.toBe("synced");
  expect(readFileSync(join(directory, "other"), "utf8")).toBe("separate");
});

it("rejects invalid and oversized payloads without partially deleting an authorized subtree", async () => {
  const { directory, service, spawn } = filesystemFixture();
  const folder = join(directory, "folder");
  mkdirSync(folder);
  writeFileSync(join(folder, "keep"), "original");
  await service.setup("one", {});

  for (const path of ["../escape", "/absolute", "C:/absolute", "./relative", "a//b", "a\\b"]) {
    await expect(service.syncExplorer({ kind: "create-directory", path }))
      .rejects.toMatchObject({ code: "invalid-payload" });
  }
  await expect(service.syncExplorer({ kind: "create-file", path: "too-big.txt", content: "é".repeat(12_500) }))
    .rejects.toMatchObject({ code: "payload-too-large" });
  await expect(service.syncExplorer(remove("folder", [
    { kind: "file", path: "folder/keep" },
    { kind: "file", path: "folder/" + "x".repeat(MAX_EXPLORER_ARGUMENT_BYTES) },
    { kind: "directory", path: "folder" },
  ]))).rejects.toMatchObject({ code: "payload-too-large" });
  expect(spawn.mock.calls.some(([command]) => command === "node")).toBe(false);
  expect(existsSync(join(directory, "too-big.txt"))).toBe(false);

  for (const argument of [
    "invalid&base64",
    Buffer.from("invalid JSON").toString("base64"),
    Buffer.from(JSON.stringify({ kind: "unknown", path: "folder" })).toString("base64"),
    Buffer.from(JSON.stringify(remove("folder", [
      { kind: "file", path: "folder/keep" },
      { kind: "file", path: "folder/unlisted/subfile" },
      { kind: "directory", path: "folder" },
    ]))).toString("base64"),
    "A".repeat(MAX_EXPLORER_ARGUMENT_BYTES + 4),
  ]) {
    const result = spawnSync(process.execPath, ["-e", explorerFilesystemScript, "--", argument],
      { cwd: directory, stdio: "ignore", windowsHide: true });
    expect(result.error).toBeUndefined();
    expect(() => checkExplorerExit(result.status!)).toThrow(
      expect.objectContaining({ code: "invalid-payload" }),
    );
    expect(readFileSync(join(folder, "keep"), "utf8")).toBe("original");
  }
});

it("reports spawn errors, unexpected exit, and filesystem failures separately and continues the queue", async () => {
  const { directory, service, spawn } = filesystemFixture();
  await service.setup("one", {});
  spawn.mockRejectedValueOnce(new Error("SDK disconnected"));
  await expect(service.syncExplorer({ kind: "create-directory", path: "disconnect" }))
    .rejects.toMatchObject({ code: "transport" });
  spawn.mockResolvedValueOnce(processFixture(Promise.resolve(1)).process);
  await expect(service.syncExplorer({ kind: "create-directory", path: "unknown-exit" }))
    .rejects.toMatchObject({ code: "transport" });
  spawn.mockResolvedValueOnce(processFixture(Promise.resolve(74)).process);
  await expect(service.syncExplorer({ kind: "create-directory", path: "disk-failure" }))
    .rejects.toMatchObject({ code: "filesystem" });
  await expect(service.syncExplorer({ kind: "create-directory", path: "unrelated" })).resolves.toBe("synced");
  expect(lstatSync(join(directory, "unrelated")).isDirectory()).toBe(true);
});

it("kills an expired helper and continues after it confirms exit", async () => {
  const { directory, service, spawn } = filesystemFixture();
  await service.setup("one", {});
  vi.useFakeTimers();
  const exit = deferred<number>();
  const { process: child } = processFixture(exit.promise);
  vi.mocked(child.kill).mockImplementation(() => exit.resolve(1));
  spawn.mockResolvedValueOnce(child);
  const timedOut = expect(service.syncExplorer({ kind: "create-directory", path: "slow" }))
    .rejects.toMatchObject({ code: "transport" });
  const later = service.syncExplorer({ kind: "create-directory", path: "later" });
  await vi.advanceTimersByTimeAsync(10_000);
  await timedOut;
  await expect(later).resolves.toBe("synced");
  expect(child.kill).toHaveBeenCalledOnce();
  expect(lstatSync(join(directory, "later")).isDirectory()).toBe(true);
});

it("retires the container if an expired spawn has no process handle and kills a late child", async () => {
  const { runtime, service, spawn } = filesystemFixture();
  await service.setup("one", {});
  vi.useFakeTimers();
  const delayed = deferred<WebContainerProcess>();
  spawn.mockReturnValueOnce(delayed.promise);
  const initial = expect(service.syncExplorer({ kind: "create-directory", path: "late" }))
    .rejects.toMatchObject({ code: "transport" });
  const queued = expect(service.syncExplorer({ kind: "create-directory", path: "queued" }))
    .rejects.toMatchObject({ code: "transport" });
  await vi.advanceTimersByTimeAsync(10_000);
  await Promise.all([initial, queued]);
  expect(runtime.instance.teardown).toHaveBeenCalledOnce();
  expect(service.getState()).toMatchObject({ phase: "failed", instance: null });
  const { process: child } = processFixture(Promise.resolve(1));
  delayed.resolve(child);
  await flushRuntime();
  expect(child.kill).toHaveBeenCalledOnce();
  expect(spawn.mock.calls.filter(([command]) => command === "node")).toHaveLength(1);
});

it("discards obsolete writes, serializes an in-flight write with deletion, and keeps the new generation", async () => {
  const { directory, runtime, service } = filesystemFixture();
  await service.setup("one", {});
  const wait = deferred<void>();
  const write = vi.mocked(runtime.instance.fs.writeFile);
  write.mockImplementationOnce(async (path, content) => {
    await wait.promise;
    writeFileSync(join(directory, path), content);
  });
  const inFlight = service.writeFile("Dockerfile", "in flight");
  await flushRuntime();
  const obsolete = service.writeFile("Dockerfile", "obsolete");
  const deleting = service.syncExplorer(remove("Dockerfile"));
  const blocked = service.writeFile("Dockerfile", "stale preview", "one", true);
  const creating = service.syncExplorer({ kind: "create-file", path: "Dockerfile", content: "new" });
  const saving = service.writeFile("Dockerfile", "new draft", "one", true);
  wait.resolve();
  await expect(Promise.all([inFlight, obsolete, deleting, blocked, creating, saving]))
    .resolves.toEqual(["synced", "unavailable", "synced", "unavailable", "synced", "synced"]);
  expect(readFileSync(join(directory, "Dockerfile"), "utf8")).toBe("new draft");
  expect(write.mock.calls).toEqual([["Dockerfile", "in flight"], ["Dockerfile", "new draft"]]);
});

it("does not replay startup filesystem operations into a different workspace", async () => {
  const first = runtimeFixture({ autoReady: false });
  const second = runtimeFixture();
  const boot = vi.fn().mockResolvedValueOnce(first.instance).mockResolvedValueOnce(second.instance);
  const service = new WebContainerSessionService(boot);
  const starting = service.setup("one", {});
  const cancelled = expect(starting).rejects.toThrow("cancelled");
  await flushRuntime();
  await expect(service.syncExplorer({ kind: "create-directory", path: "Dockerfile" }, "one"))
    .resolves.toBe("pending");
  await service.setup("two", {});
  await cancelled;
  await expect(service.syncExplorer(remove("Dockerfile"), "one")).resolves.toBe("unavailable");
  expect(first.commands).toHaveLength(0);
  expect(second.commands).toHaveLength(0);
  expect(second.instance.fs.writeFile).not.toHaveBeenCalled();
});

it("applies queued deletion and recreation after mount without replaying an obsolete write", async () => {
  const { directory, runtime, service } = filesystemFixture();
  mkdirSync(join(directory, "Dockerfile"));
  const mount = deferred<void>();
  vi.mocked(runtime.instance.mount).mockReturnValueOnce(mount.promise);
  const starting = service.setup("one", { Dockerfile: { directory: {} } });
  await flushRuntime();
  await expect(service.writeFile("Dockerfile", "obsolete")).resolves.toBe("pending");
  await expect(service.syncExplorer(remove("Dockerfile", [{ kind: "directory", path: "Dockerfile" }])))
    .resolves.toBe("pending");
  await expect(service.syncExplorer({ kind: "create-file", path: "Dockerfile", content: "" }))
    .resolves.toBe("pending");
  const refreshed = service.setup("one", { Dockerfile: { file: { contents: "" } } });
  mount.resolve();
  await Promise.all([starting, refreshed]);
  expect(runtime.instance.mount).toHaveBeenCalledOnce();
  expect(runtime.instance.fs.writeFile).not.toHaveBeenCalled();
  expect(readFileSync(join(directory, "Dockerfile"), "utf8")).toBe("");
});

it("accepts writes at a renamed path and rejects an obsolete preview path without remounting", async () => {
  const { directory, runtime, service } = filesystemFixture();
  await service.setup("one", { before: { file: { contents: "" } } });
  await service.setup("one", { after: { file: { contents: "" } } });
  await expect(service.writeFile("before", "obsolete", "one", true)).resolves.toBe("unavailable");
  await expect(service.writeFile("after", "new draft", "one", true)).resolves.toBe("synced");
  expect(runtime.instance.mount).toHaveBeenCalledOnce();
  expect(readFileSync(join(directory, "after"), "utf8")).toBe("new draft");
});
