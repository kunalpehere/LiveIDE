import type { FileSystemTree, WebContainer, WebContainerProcess } from "@webcontainer/api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebContainerSessionService } from "@/features/webcontainers/service/webContainerService";

const files: FileSystemTree = {
  "package.json": { file: { contents: '{"scripts":{"start":"vite"}}' } },
};

function processWithExit(exit: Promise<number>) {
  return {
    exit,
    kill: vi.fn(),
    output: new ReadableStream<string>({ start: controller => controller.close() }),
  } as unknown as WebContainerProcess;
}

function runtimeFixture() {
  let serverReady: ((port: number, url: string) => void) | undefined;
  const unsubscribe = vi.fn();
  const install = processWithExit(Promise.resolve(0));
  const server = processWithExit(new Promise<number>(() => undefined));
  const instance = {
    mount: vi.fn().mockResolvedValue(undefined),
    spawn: vi.fn()
      .mockResolvedValueOnce(install)
      .mockImplementationOnce(async () => {
        queueMicrotask(() => serverReady?.(5173, "https://fixture-5173.local.webcontainer.io/"));
        return server;
      }),
    on: vi.fn((_event: string, listener: (port: number, url: string) => void) => {
      if (_event === "error") return vi.fn();
      serverReady = listener;
      return unsubscribe;
    }),
    teardown: vi.fn(),
    fs: { mkdir: vi.fn(), writeFile: vi.fn() },
  } as unknown as WebContainer;

  return { instance, install, server, unsubscribe };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("WebContainerSessionService", () => {
  it("bounds stalled SDK boot and Retry without replacing an unresolved SDK instance", async () => {
    vi.useFakeTimers();
    const late = runtimeFixture(), recovered = runtimeFixture();
    let finishBoot!: (instance: WebContainer) => void;
    const boot = vi.fn()
      .mockImplementationOnce(() => new Promise<WebContainer>(resolve => { finishBoot = resolve; }))
      .mockResolvedValueOnce(recovered.instance);
    const service = new WebContainerSessionService(boot, { bootTimeoutMs: 100 });
    const startup = expect(service.setup("editor-project", files)).rejects.toThrow("initialization timed out");
    await vi.advanceTimersByTimeAsync(100);
    await startup;
    expect(service.getState()).toMatchObject({ phase: "failed", instance: null, serverUrl: null });
    const retry = expect(service.restart()).rejects.toThrow("initialization timed out");
    await vi.advanceTimersByTimeAsync(100);
    await retry;
    expect(boot).toHaveBeenCalledOnce();

    finishBoot(late.instance);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.instance.teardown).toHaveBeenCalledOnce();
    expect(late.instance.mount).not.toHaveBeenCalled();
    expect(late.instance.fs.writeFile).not.toHaveBeenCalled();
    expect(late.instance.spawn).not.toHaveBeenCalled();
    expect(boot).toHaveBeenCalledOnce();
    await service.restart();
    expect(service.getState()).toMatchObject({ phase: "ready", instance: recovered.instance });
    expect(boot).toHaveBeenCalledTimes(2);
    expect(recovered.instance.mount).toHaveBeenCalledExactlyOnceWith(files);
    expect(recovered.instance.teardown).not.toHaveBeenCalled();
    service.teardown();
  });

  it("does not start a replacement SDK boot after stopping a Retry queued behind a stalled SDK", async () => {
    vi.useFakeTimers();
    const late = runtimeFixture();
    let finishBoot!: (instance: WebContainer) => void;
    const boot = vi.fn(() => new Promise<WebContainer>(resolve => { finishBoot = resolve; }));
    const service = new WebContainerSessionService(boot, { bootTimeoutMs: 100 });
    const startup = expect(service.setup("editor-project", files)).rejects.toThrow("initialization timed out");
    await vi.advanceTimersByTimeAsync(100);
    await startup;
    const retry = expect(service.restart()).rejects.toThrow("cancelled");
    await vi.advanceTimersByTimeAsync(0);
    service.stop();
    await retry;
    finishBoot(late.instance);
    await vi.advanceTimersByTimeAsync(0);
    expect(boot).toHaveBeenCalledOnce();
    expect(late.instance.teardown).toHaveBeenCalledOnce();
    expect(late.instance.mount).not.toHaveBeenCalled();
    expect(service.getState().phase).toBe("stopped");
    service.teardown();
  });

  it("disposes a runtime that finishes booting after the last consumer leaves", async () => {
    vi.useFakeTimers();
    const fixture = runtimeFixture();
    let resolveBoot!: (instance: WebContainer) => void;
    const service = new WebContainerSessionService(() => new Promise(resolve => { resolveBoot = resolve; }));
    const boot = service.acquire();
    const rejected = expect(boot).rejects.toThrow("cancelled");
    await Promise.resolve();
    service.release();
    await vi.advanceTimersByTimeAsync(250);
    resolveBoot(fixture.instance);
    await rejected;
    expect(fixture.instance.teardown).toHaveBeenCalledOnce();
    expect(service.getState().phase).toBe("stopped");
  });
  it("boots only once for concurrent consumers", async () => {
    const fixture = runtimeFixture();
    const boot = vi.fn().mockResolvedValue(fixture.instance);
    const service = new WebContainerSessionService(boot);

    const [first, second] = await Promise.all([service.acquire(), service.acquire()]);

    expect(first).toBe(fixture.instance);
    expect(second).toBe(fixture.instance);
    expect(boot).toHaveBeenCalledOnce();
    service.teardown();
  });

  it("keeps the runtime during a React Strict Mode remount", async () => {
    vi.useFakeTimers();
    const fixture = runtimeFixture();
    const boot = vi.fn().mockResolvedValue(fixture.instance);
    const service = new WebContainerSessionService(boot);

    await service.acquire();
    service.release();
    await service.acquire();
    await vi.advanceTimersByTimeAsync(250);

    expect(fixture.instance.teardown).not.toHaveBeenCalled();
    expect(boot).toHaveBeenCalledOnce();
    service.teardown();
  });

  it("mounts, installs, starts, and deduplicates setup for one project", async () => {
    const fixture = runtimeFixture();
    const service = new WebContainerSessionService(() => Promise.resolve(fixture.instance));

    await service.setup("project-1", files);
    await service.setup("project-1", files);

    expect(fixture.instance.mount).toHaveBeenCalledOnce();
    expect(fixture.instance.spawn).toHaveBeenNthCalledWith(1, "npm", ["install"], undefined);
    expect(fixture.instance.spawn).toHaveBeenNthCalledWith(2, "npm", ["run", "start"], undefined);
    expect(service.getState()).toMatchObject({
      phase: "ready",
      projectId: "project-1",
      instance: fixture.instance,
      serverUrl: "https://fixture-5173.local.webcontainer.io/",
      error: null,
    });

    service.teardown();
    expect(fixture.server.kill).toHaveBeenCalledOnce();
    expect(fixture.unsubscribe).toHaveBeenCalledOnce();
    expect(fixture.instance.teardown).toHaveBeenCalledOnce();
  });
});
