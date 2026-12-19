// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import ProjectTable from "@/features/dashboard/components/project-table";
import { deferred } from "./fixtures/webcontainer";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/features/dashboard/components/toggle-star", async () => {
  const { forwardRef } = await import("react");
  return { MarkedToggleButton: forwardRef<HTMLButtonElement, React.ComponentProps<"button"> & { markedForRevision?: boolean }>(
    function MockFavorite({ markedForRevision, ...props }, ref) {
      return <button {...props} ref={ref}> {markedForRevision ? "Remove favorite" : "Favorite"}</button>;
    },
  ) };
});
afterEach(cleanup);

it("shows the saved file instant and reports a clipboard denial without an early success", async () => {
  const user = userEvent.setup();
  const pending = deferred<void>();
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockReturnValue(pending.promise);
  const metadata = new Date("2026-12-01T12:00:00Z");
  const saved = new Date("2026-12-02T12:00:00Z");
  render(<ProjectTable referenceTime={saved.getTime() + 60_000} projects={[{
    id: "project-1", title: "Example", description: null, userId: "owner", template: "REACT",
    createdAt: metadata, updatedAt: metadata, lastUpdatedAt: saved, Starmark: [],
    user: { id: "owner", name: "Owner", email: "owner@example.test", image: null, role: "USER", createdAt: metadata, updatedAt: metadata },
  }]} />);
  expect(screen.getByText("1 minute ago").closest("time")).toHaveAttribute("datetime", saved.toISOString());
  screen.getByRole("button", { name: "Open menu" }).focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitem", { name: "Copy URL" }));
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/playground/project-1`);
  expect(toast.success).not.toHaveBeenCalled();
  await act(async () => pending.reject(new Error("Clipboard denied")));
  expect(toast.error).toHaveBeenCalledWith("Could not copy the project URL", expect.anything());
  expect(toast.success).not.toHaveBeenCalled();
  clipboard.mockRestore();
});
