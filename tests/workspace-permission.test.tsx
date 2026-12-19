// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { useWorkspacePermission, PERMISSION_INTERVAL_MS } from "@/features/playground/hooks/useWorkspacePermission";
import { usePlayground } from "@/features/playground/hooks/usePlayground";
import { WorkspaceLoadError } from "@/features/playground/components/workspace-load-error";
import { useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import { deferred } from "./fixtures/webcontainer";

const mocks = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("next/link", () => ({
  default: ({ onNavigate, prefetch: _prefetch, ...props }: ComponentProps<"a"> & {
    onNavigate: (event: { preventDefault: () => void }) => void;
    prefetch?: boolean;
  }) => <a {...props} onClick={event => onNavigate(event)} />,
}));
vi.mock("@/features/playground/actions", () => ({ getPlaygroundById: mocks.load, SaveUpdatedCode: mocks.save }));

const tree = { folderName: "Root", items: [{ filename: "App", fileExtension: "tsx", content: "saved" }] };
const fetchGrant = vi.fn<typeof fetch>();
const role = (value: string) => Response.json({ role: value });
const denied = () => Response.json({ code: "ACCESS_UNAVAILABLE" }, { status: 404 });
const focus = () => window.dispatchEvent(new Event("focus"));
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchGrant);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
  cleanup();
  useFileExplorer.getState().setPlaygroundId("");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("updates a downgrade on focus, a promotion on the visible interval, and removes access on rejection", async () => {
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => useWorkspacePermission("project", "EDITOR"));
  fetchGrant.mockResolvedValueOnce(role("VIEWER"));
  await act(async () => { focus(); });
  expect(result.current).toMatchObject({ role: "VIEWER", canEdit: false, epoch: 1 });
  expect(result.current.canSubmit()).toBe(false);
  fetchGrant.mockResolvedValueOnce(role("EDITOR"));
  await act(async () => { await vi.advanceTimersByTimeAsync(PERMISSION_INTERVAL_MS); });
  expect(result.current).toMatchObject({ role: "EDITOR", canEdit: true, epoch: 2 });
  fetchGrant.mockResolvedValueOnce(denied());
  await act(async () => { result.current.onAuthorizationRejected(); });
  expect(result.current).toMatchObject({ unavailable: true, canEdit: false });
  expect(result.current.isCurrent(2)).toBe(false);
  unmount();
  await act(async () => { focus(); await vi.advanceTimersByTimeAsync(PERMISSION_INTERVAL_MS); });
  expect(fetchGrant).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("serializes checks and ignores a success started before rejection or a workspace switch", async () => {
  const old = deferred<Response>();
  const replacement = deferred<Response>();
  const other = deferred<Response>();
  fetchGrant.mockReturnValueOnce(old.promise).mockReturnValueOnce(replacement.promise).mockReturnValueOnce(other.promise);
  const hook = renderHook(({ id }) => useWorkspacePermission(id, "EDITOR"), { initialProps: { id: "old" } });
  act(focus);
  act(() => { hook.result.current.onAuthorizationRejected(); focus(); });
  expect(fetchGrant).toHaveBeenCalledTimes(1);
  expect(hook.result.current.canSubmit()).toBe(false);
  await act(async () => { old.resolve(role("EDITOR")); });
  expect(fetchGrant).toHaveBeenCalledTimes(2);
  expect(hook.result.current.uncertain).toBe(true);
  hook.rerender({ id: "other" });
  expect(fetchGrant.mock.calls[1][1]?.signal?.aborted).toBe(true);
  act(focus);
  await act(async () => { other.resolve(role("VIEWER")); replacement.resolve(role("EDITOR")); });
  expect(hook.result.current).toMatchObject({ role: "VIEWER", canEdit: false, uncertain: false });
});

it("a temporary failure leaves the workspace open, fails closed after rejection, and preserves source drafts", async () => {
  mocks.load.mockResolvedValue({ id: "project", accessRole: "EDITOR", templateFiles: [{ content: tree, version: 4 }] });
  useFileExplorer.setState({ playgroundId: "project", templateData: tree, openFiles: [], activeFileId: null });
  useFileExplorer.getState().openFile(tree.items[0]);
  useFileExplorer.getState().updateFileContent("App.tsx", "private draft");
  const { result } = renderHook(() => usePlayground("project"));
  await waitFor(() => expect(result.current.permission.canEdit).toBe(true));
  fetchGrant.mockRejectedValueOnce(new Error("temporary failure"));
  await act(async () => { focus(); });
  expect(result.current.permission.canSubmit()).toBe(true);
  fetchGrant.mockRejectedValueOnce(new Error("temporary failure after rejection"));
  await act(async () => { result.current.permission.onAuthorizationRejected(); });
  expect(result.current.permission).toMatchObject({ uncertain: true, unavailable: false, canEdit: false });
  await expect(result.current.saveTemplateData(tree)).rejects.toThrow();
  fetchGrant.mockResolvedValueOnce(role("VIEWER"));
  await act(async () => { focus(); });
  expect(result.current.permission.role).toBe("VIEWER");
  expect(useFileExplorer.getState().openFiles[0]).toMatchObject({ content: "private draft", hasUnsavedChanges: true });
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.load).toHaveBeenCalledOnce();
});

it("classifies denied and transient loads and exposes the corresponding recovery actions", async () => {
  mocks.load.mockRejectedValue(new Error("redacted by the server action"));
  fetchGrant.mockResolvedValueOnce(denied()).mockResolvedValueOnce(Response.json({}, { status: 503 }));
  const deniedLoad = renderHook(() => usePlayground("project"));
  await waitFor(() => expect(deniedLoad.result.current.error).toBe("access-unavailable"));
  const failedLoad = renderHook(() => usePlayground("project"));
  await waitFor(() => expect(failedLoad.result.current.error).toBe("temporary"));

  const retry = vi.fn();
  const page = render(<WorkspaceLoadError kind="access-unavailable" projectId="project" dirty={false} retry={retry} />);
  expect(screen.getByRole("heading", { name: "Workspace unavailable" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to Dashboard" })).toHaveAttribute("href", "/dashboard");
  expect(screen.queryByRole("button", { name: "Try Again" })).toBeNull();
  page.rerender(<WorkspaceLoadError kind="temporary" projectId="project" dirty={false} retry={retry} />);
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  expect(retry).toHaveBeenCalledOnce();
});

it("recovers from a temporary load failure when Try Again reloads the workspace data", async () => {
  const response = deferred<{ id: string; title: string; accessRole: string; templateFiles: Array<{ content: typeof tree; version: number }> }>();
  mocks.load.mockRejectedValueOnce(new Error("Temporary server failure")).mockReturnValueOnce(response.promise);
  fetchGrant.mockResolvedValueOnce(Response.json({}, { status: 503 }));

  function Workspace() {
    const { error, isLoading, loadPlayground, playgroundData, templateData } = usePlayground("project");
    if (error) return <WorkspaceLoadError kind={error} projectId="project" dirty={false} retry={loadPlayground} />;
    if (isLoading) return <p role="status">Loading workspace</p>;
    return <h1>{playgroundData?.title} {templateData?.folderName}</h1>;
  }

  render(<Workspace />);
  expect(await screen.findByRole("heading", { name: "Could not load the workspace" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Back to Dashboard" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  expect(screen.getByRole("status")).toHaveTextContent("Loading workspace");
  await act(async () => {
    response.resolve({ id: "project", title: "Disposable workspace", accessRole: "EDITOR", templateFiles: [{ content: tree, version: 4 }] });
  });
  expect(screen.getByRole("heading", { name: "Disposable workspace Root" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try Again" })).not.toBeInTheDocument();
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(mocks.save).not.toHaveBeenCalled();
});

it("retains exact revoked draft content, blocks a stale save handler, and guards dashboard navigation", async () => {
  const draft = "local draft\r\n// café\r\n";
  mocks.load.mockResolvedValueOnce({ id: "project", accessRole: "EDITOR", templateFiles: [{ content: tree, version: 4 }] });
  const explorer = useFileExplorer.getState();
  explorer.setPlaygroundId("project");
  explorer.setTemplateData(tree);
  explorer.openFile(tree.items[0]);
  explorer.updateFileContent("App.tsx", draft);

  const { result } = renderHook(() => usePlayground("project"));
  await waitFor(() => expect(result.current.permission.canEdit).toBe(true));
  const previousSave = result.current.saveTemplateData;
  fetchGrant.mockResolvedValueOnce(denied());
  await act(async () => { result.current.permission.onAuthorizationRejected(); });
  expect(result.current.permission).toMatchObject({ unavailable: true, canEdit: false });
  await expect(previousSave(tree)).rejects.toThrow();
  await expect(result.current.saveTemplateData(tree)).rejects.toThrow();

  render(<WorkspaceLoadError kind="access-unavailable" projectId="project" dirty={true} retry={vi.fn()} />);
  expect(screen.queryByText(/local draft/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "Back to Dashboard" }));
  expect(screen.getByRole("dialog", { name: "Leave with unsaved changes?" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save and leave" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(useFileExplorer.getState().openFiles[0]).toMatchObject({ content: draft, hasUnsavedChanges: true, originalContent: "saved" });
  expect(mocks.push).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});
