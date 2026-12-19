// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SharePlaygroundDialog } from "@/features/playground/components/share-playground-dialog";
import { deferred } from "./fixtures/webcontainer";

const mocks = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn(), remove: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@/features/playground/components/invitation-manager", () => ({ InvitationManager: () => null }));
vi.mock("@/features/playground/actions/collaboration", () => ({
  listPlaygroundCollaborators: mocks.list,
  updatePlaygroundCollaborator: mocks.update,
  removePlaygroundCollaborator: mocks.remove,
  invitePlaygroundCollaborator: vi.fn(),
}));

const email = "member@example.test";
const membership = {
  id: "member", role: "EDITOR", user: { id: "user", name: "Test member", email, image: null },
};
const roster = (role?: string) => ({
  success: true, data: { currentRole: "OWNER", owner: null, members: role ? [{ ...membership, role }] : [] },
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.list.mockResolvedValue(roster("EDITOR"));
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
});
afterEach(cleanup);

async function share() {
  const user = userEvent.setup();
  render(<SharePlaygroundDialog playgroundId="project" />);
  await user.click(screen.getByRole("button", { name: "Share" }));
  await screen.findByRole("combobox", { name: `Role for ${email}` });
  return user;
}

async function chooseRole(user: ReturnType<typeof userEvent.setup>, next: string) {
  const trigger = screen.getByRole("combobox", { name: `Role for ${email}` });
  trigger.focus();
  await user.keyboard("{Enter}");
  const option = await screen.findByRole("option", { name: next });
  fireEvent.keyDown(option, { key: "Enter" });
  return screen.findByRole("alertdialog");
}

it.each([["EDITOR", "Viewer"], ["VIEWER", "Editor"]])("confirms a %s change once and refreshes before reflecting %s", async (current, next) => {
  mocks.list.mockResolvedValueOnce(roster(current)).mockResolvedValueOnce(roster(next.toUpperCase()));
  const request = deferred<{ success: true }>();
  mocks.update.mockReturnValue(request.promise);
  const user = await share();
  const dialog = await chooseRole(user, next);
  expect(within(dialog).getByText("Test member")).toBeVisible();
  expect(within(dialog).getByText(new RegExp(`Proposed role: ${next}`))).toBeVisible();
  expect(mocks.update).not.toHaveBeenCalled();
  const confirm = within(dialog).getByRole("button", { name: "Confirm role change" });
  act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
  expect(confirm).toBeDisabled();
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith("project", "member", next.toUpperCase());
  expect(mocks.success).not.toHaveBeenCalled();
  await act(async () => { request.resolve({ success: true }); });
  expect(mocks.success).toHaveBeenCalledExactlyOnceWith(`Role changed to ${next}`);
  expect(mocks.list).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("combobox", { name: `Role for ${email}` })).toHaveTextContent(next);
});

it("cancels with Escape, restores focus, and keeps success feedback absent on failure", async () => {
  const user = await share();
  await chooseRole(user, "Viewer");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(screen.getByRole("combobox", { name: `Role for ${email}` })).toHaveFocus());
  expect(mocks.update).not.toHaveBeenCalled();
  mocks.update.mockResolvedValueOnce({ success: false, message: "Permission changed" });
  const dialog = await chooseRole(user, "Viewer");
  await user.click(within(dialog).getByRole("button", { name: "Confirm role change" }));
  expect(mocks.error).toHaveBeenCalledWith("Permission changed");
  expect(mocks.success).not.toHaveBeenCalled();
  expect(screen.getByRole("combobox", { name: `Role for ${email}` })).toHaveTextContent("Editor");
});

it("removes only after explicit confirmation and only once", async () => {
  mocks.list.mockResolvedValueOnce(roster("EDITOR")).mockResolvedValueOnce(roster());
  const request = deferred<{ success: true }>();
  mocks.remove.mockReturnValue(request.promise);
  const user = await share();
  const removeTrigger = () => screen.getByRole("button", { name: `Remove ${email}` });
  await user.click(removeTrigger());
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
  expect(mocks.remove).not.toHaveBeenCalled();
  await user.click(removeTrigger());
  const confirm = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove collaborator" });
  act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
  expect(confirm).toBeDisabled();
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("project", "member");
  await act(async () => { request.resolve({ success: true }); });
  expect(mocks.success).toHaveBeenCalledExactlyOnceWith("Collaborator removed");
  expect(screen.queryByRole("button", { name: `Remove ${email}` })).toBeNull();
});
