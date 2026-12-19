// @vitest-environment jsdom
import React, { type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceDashboardNavigation } from "@/features/playground/components/workspace-dashboard-navigation";
import { WorkspaceRoleBadge } from "@/features/playground/components/workspace-role-badge";
import { useFileExplorer } from "@/features/playground/hooks/useFileExplorer";
import { deferred } from "./fixtures/webcontainer";

const mocks = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("next/link", () => ({
  default: ({ onNavigate, prefetch: _prefetch, ...props }: ComponentProps<"a"> & { onNavigate: (event: { preventDefault: () => void }) => void; prefetch?: boolean }) =>
    <a {...props} onClick={event => onNavigate(event)} />,
}));

const draft = { id: "file.ts", filename: "file", fileExtension: "ts", content: "draft", originalContent: "saved", hasUnsavedChanges: true };
const back = () => screen.getByRole("link", { name: "Back to Dashboard" });
const action = (name: string) => screen.getByRole("button", { name });
const defaultProps = { projectId: "workspace", dirty: true, canSave: true };
beforeEach(() => {
  const store = useFileExplorer.getState();
  store.setPlaygroundId("workspace");
  store.setOpenFiles([draft]);
});
afterEach(() => {
  cleanup();
  useFileExplorer.getState().setPlaygroundId("");
});

it("navigates directly when clean and warns on browser unload only for current dirty files", () => {
  const view = render(<WorkspaceDashboardNavigation {...defaultProps} saveAll={vi.fn()} />);
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  useFileExplorer.getState().setOpenFiles([]);
  view.rerender(<WorkspaceDashboardNavigation {...defaultProps} dirty={false} saveAll={vi.fn()} />);
  fireEvent.click(back());
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith("/dashboard");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("cancels without touching the draft, then discards without requesting persistence", () => {
  const saveAll = vi.fn();
  render(<WorkspaceDashboardNavigation {...defaultProps} saveAll={saveAll} />);
  const link = back();
  fireEvent.click(link);
  fireEvent.click(action("Cancel"));
  expect(mocks.push).not.toHaveBeenCalled();
  expect(useFileExplorer.getState().openFiles).toEqual([draft]);
  fireEvent.click(link);
  fireEvent.click(action("Discard changes and leave"));
  expect(saveAll).not.toHaveBeenCalled();
  expect(mocks.push).toHaveBeenCalledOnce();
});

it("blocks repeated save requests and waits for every draft before leaving", async () => {
  const pending = deferred<"saved">();
  const saveAll = vi.fn().mockReturnValue(pending.promise);
  render(<WorkspaceDashboardNavigation {...defaultProps} saveAll={saveAll} />);
  fireEvent.click(back());
  const save = action("Save and leave");
  fireEvent.click(save);
  fireEvent.click(save);
  expect(saveAll).toHaveBeenCalledOnce();
  expect(mocks.push).not.toHaveBeenCalled();
  await act(async () => {
    useFileExplorer.getState().setOpenFiles([{ ...draft, hasUnsavedChanges: false }]);
    pending.resolve("saved");
  });
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith("/dashboard");
});

it("leaves remaining drafts open after a conflict, failed save, or observed role downgrade", async () => {
  const pending = deferred<"saved">();
  const saveAll = vi.fn().mockRejectedValueOnce(new Error("SAVE_CONFLICT")).mockReturnValueOnce(pending.promise);
  const view = render(<WorkspaceDashboardNavigation {...defaultProps} saveAll={saveAll} />);
  fireEvent.click(back());
  fireEvent.click(action("Save and leave"));
  await screen.findByText(/Save and leave could not complete/);
  expect(useFileExplorer.getState().openFiles).toEqual([draft]);
  fireEvent.click(action("Save and leave"));
  view.rerender(<WorkspaceDashboardNavigation {...defaultProps} canSave={false} saveAll={saveAll} />);
  expect(saveAll.mock.calls[1][0]()).toBe(false);
  await act(async () => pending.resolve("saved"));
  expect(mocks.push).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Save and leave" })).not.toBeInTheDocument();
  expect(action("Discard changes and leave")).toBeEnabled();
});

it("names all three permission roles with text", () => {
  render(<><WorkspaceRoleBadge role="OWNER"/><WorkspaceRoleBadge role="EDITOR"/><WorkspaceRoleBadge role="VIEWER"/></>);
  for (const name of ["Owner", "Editor", "Viewer"]) expect(screen.getByText(name)).toBeVisible();
});
