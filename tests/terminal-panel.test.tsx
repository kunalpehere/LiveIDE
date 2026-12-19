// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalPanel } from "@/features/webcontainers/components/terminal-panel";
import { TerminalSessions } from "@/features/webcontainers/service/terminal-sessions";
import { deferred, flushRuntime, processFixture } from "./fixtures/webcontainer";

const xterms = vi.hoisted(() => [] as Array<{
  type?: (data: string) => void;
  write: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}>);
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@/features/webcontainers/components/terminal-panel.module.css", () => ({ default: {} }));
vi.mock("@xterm/xterm", () => ({ Terminal: class {
  options = {};
  cols = 80;
  rows = 24;
  type?: (data: string) => void;
  write = vi.fn((_data: string, parsed?: () => void) => queueMicrotask(() => parsed?.()));
  dispose = vi.fn();
  constructor() { xterms.push(this); }
  open() {}
  loadAddon() {}
  resize() {}
  onData(type: (data: string) => void) { this.type = type; return { dispose: vi.fn() }; }
} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { proposeDimensions() { return { cols: 82, rows: 25 }; } } }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: class {} }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));

const noopSubscribe = () => () => undefined;
let clock: number;
beforeEach(() => {
  xterms.length = 0;
  clock = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(160);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function shell() {
  const { process } = processFixture();
  const input = vi.fn();
  const resize = vi.fn();
  process.input = new WritableStream({ write: data => { input(data); } });
  process.resize = resize;
  let output!: ReadableStreamDefaultController<string>;
  process.output = new ReadableStream({ start(controller) { output = controller; } });
  return { process, input, resize, output };
}

function renderPanel(spawn = vi.fn(), ready = true) {
  const runtime = new AbortController();
  const sessions = new TerminalSessions("project", () => ready ? { signal: runtime.signal, spawn } : null);
  sessions.connect();
  const command = sessions.openCommandSession();
  const props = { sessions, runtimeReady: ready, mode: "normal" as const, onModeChange: vi.fn(), subscribeRuntimeOutput: noopSubscribe };
  const view = render(<TerminalPanel {...props} />);
  return { command, props, runtime, sessions, view };
}

const control = (name: string) => screen.getByRole("button", { name });
const sessionSelector = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Terminal session" });

it("creates one shell during startup and keeps independent views, streams and active selection", async () => {
  const pending = deferred<ReturnType<typeof shell>["process"]>();
  const first = shell();
  const second = shell();
  const spawn = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(second.process);
  const { sessions, command } = renderPanel(spawn);
  await screen.findByLabelText("Project terminal");
  fireEvent.click(control("New terminal"));
  clock += 1000;
  fireEvent.click(control("New terminal"));
  expect(spawn).toHaveBeenCalledOnce();
  expect(control("New terminal")).toBeDisabled();
  expect(sessionSelector().selectedOptions[0]).toHaveTextContent("Starting");
  await act(async () => { pending.resolve(first.process); await flushRuntime(); });
  expect(await screen.findByLabelText("Terminal 2 terminal")).toBeInTheDocument();

  fireEvent.click(control("New terminal"));
  await act(flushRuntime);
  const firstId = sessions.getSnapshot().sessions[1].id;
  const secondId = sessions.getSnapshot().sessions[2].id;
  expect(sessionSelector()).toHaveValue(secondId);
  const firstHost = await screen.findByLabelText("Terminal 2 terminal");
  const secondHost = await screen.findByLabelText("Terminal 3 terminal");
  fireEvent.click(control("Split terminal"));
  expect(firstHost.closest("[data-side]")).toHaveAttribute("data-side", "right");
  expect(secondHost.closest("[data-side]")).toHaveAttribute("data-side", "left");
  await act(async () => {
    xterms[1].type!("first\r");
    xterms[2].type!("second\r");
    first.output.enqueue("left stream");
    second.output.enqueue("right stream");
    await flushRuntime();
  });
  expect(first.input).toHaveBeenCalledExactlyOnceWith("first\r");
  expect(second.input).toHaveBeenCalledExactlyOnceWith("second\r");
  await vi.waitFor(() => {
    expect(xterms[1].write).toHaveBeenCalledWith("left stream", expect.any(Function));
    expect(xterms[2].write).toHaveBeenCalledWith("right stream", expect.any(Function));
    expect(first.resize).toHaveBeenCalledWith({ cols: 82, rows: 25 });
    expect(second.resize).toHaveBeenCalledWith({ cols: 82, rows: 25 });
  });
  fireEvent.change(sessionSelector(), { target: { value: firstId } });
  expect(sessionSelector()).toHaveValue(firstId);
  fireEvent.click(control("Unsplit terminal"));
  expect(first.process.kill).not.toHaveBeenCalled();
  expect(second.process.kill).not.toHaveBeenCalled();
  expect(xterms).toHaveLength(3);

  fireEvent.click(control("Close terminal"));
  expect(first.process.kill).toHaveBeenCalledOnce();
  expect(second.process.kill).not.toHaveBeenCalled();
  expect(sessionSelector()).toHaveValue(command);
  act(() => sessions.dispose());
  expect(second.process.kill).toHaveBeenCalledOnce();
});

it("renames with validation, supports cancellation, and leaves an empty terminal after closing the final sessions", async () => {
  const process = shell();
  const { sessions } = renderPanel(vi.fn().mockResolvedValue(process.process));
  fireEvent.click(control("New terminal"));
  await act(flushRuntime);
  fireEvent.click(control("Rename terminal"));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Terminal name"), { target: { value: "  " } });
  fireEvent.click(dialog.getByRole("button", { name: "Rename" }));
  expect(dialog.getByRole("alert")).toHaveTextContent("1–48 characters");
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(sessionSelector().selectedOptions[0]).toHaveTextContent("Terminal 2");
  fireEvent.click(control("Rename terminal"));
  const reopened = within(screen.getByRole("dialog"));
  fireEvent.change(reopened.getByLabelText("Terminal name"), { target: { value: "  Build  " } });
  fireEvent.submit(reopened.getByLabelText("Terminal name").closest("form")!);
  expect(sessionSelector().selectedOptions[0]).toHaveTextContent("Build · Running");
  expect(process.process.kill).not.toHaveBeenCalled();
  fireEvent.click(control("Close terminal"));
  fireEvent.click(control("Close terminal"));
  expect(screen.getByText(/No terminal sessions/)).toBeVisible();
  expect(sessions.getSnapshot().activeId).toBeNull();
});

it("keeps the original terminal available after a failed shell startup and disables new shells without runtime access", async () => {
  const { sessions, view, props, command } = renderPanel(vi.fn().mockRejectedValue(new Error("Shell startup failed")));
  fireEvent.click(control("New terminal"));
  await act(flushRuntime);
  expect(sessionSelector().selectedOptions[0]).toHaveTextContent("Failed");
  expect(screen.getByText(/Shell startup failed/)).toBeVisible();
  fireEvent.change(sessionSelector(), { target: { value: command } });
  view.rerender(<TerminalPanel {...props} runtimeReady={false} />);
  expect(control("New terminal")).toBeDisabled();
  expect(sessionSelector()).toHaveValue(command);
  act(() => sessions.dispose());
});
