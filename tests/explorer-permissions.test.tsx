// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TemplateFileTree } from "@/features/playground/components/playground-explorer";
import { copyExplorerPath } from "@/features/playground/components/explorer-entry-menu";
import { toast } from "sonner";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const dialogs = vi.hoisted(() => ({
  create: undefined as ((name: string, extension: string) => void) | undefined,
  rename: undefined as ((name: string, extension: string) => void) | undefined,
}));

vi.mock("@/features/playground/components/dialogs/new-file-dialog", () => ({
  default: ({ isOpen, onCreateFile }: { isOpen: boolean; onCreateFile: NonNullable<typeof dialogs.create> }) => {
    if (!isOpen) return null;
    dialogs.create = onCreateFile;
    return <div role="dialog" aria-label="Create New File" />;
  },
}));

vi.mock("@/features/playground/components/dialogs/rename-file-dialog", () => ({
  default: ({ isOpen, onRename }: { isOpen: boolean; onRename: NonNullable<typeof dialogs.rename> }) => {
    if (!isOpen) return null;
    dialogs.rename = onRename;
    return <div role="dialog" aria-label="Rename File" />;
  },
}));

const source = { filename: "App", fileExtension: "tsx", content: "export {}" };
const tree = { folderName: "Root", items: [{ folderName: "src", items: [source] }] };
type Role = "OWNER" | "EDITOR" | "VIEWER";

function fixture() {
  const actions = {
    onFileSelect: vi.fn(),
    onAddFile: vi.fn(),
    onAddFolder: vi.fn(),
    onRenameFile: vi.fn(),
    onRenameFolder: vi.fn(),
    onDeleteFile: vi.fn(),
    onDeleteFolder: vi.fn(),
  };
  const view = (role: Role, workspace = "workspace-1") => (
    <SidebarProvider>
      <TemplateFileTree key={workspace} data={tree} canEdit={role !== "VIEWER"} {...actions} />
    </SidebarProvider>
  );
  return { view, actions, user: userEvent.setup() };
}

beforeEach(() => {
  vi.clearAllMocks();
  dialogs.create = dialogs.rename = undefined;
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

it("copies a dotfile's exact relative path and reports clipboard rejection", async () => {
  userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText");
  try {
    await copyExplorerPath("src/.gitignore");
    expect(write).toHaveBeenCalledWith("src/.gitignore");
    expect(toast.success).toHaveBeenCalledOnce();
    write.mockRejectedValueOnce(new Error("Clipboard denied"));
    await copyExplorerPath("src/Dockerfile");
    await copyExplorerPath("C:/private/.env");
    expect(write).toHaveBeenCalledTimes(2);
    expect(toast.success).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenCalledTimes(2);
  } finally {
    write.mockRestore();
  }
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["OWNER", "EDITOR"] as const)("%s can open New File and submit a creation callback", async role => {
  const { view, actions, user } = fixture();
  render(view(role));
  await user.click(screen.getByRole("button", { name: "Explorer actions" }));
  expect(screen.getByRole("menu", { name: "Workspace root actions" })).toBeVisible();
  await user.click(screen.getByRole("menuitem", { name: "New File" }));
  expect(screen.getByRole("dialog", { name: "Create New File" })).toBeVisible();
  act(() => dialogs.create?.("Dockerfile", ""));
  expect(actions.onAddFile).toHaveBeenCalledWith({ filename: "Dockerfile", fileExtension: "", content: "" }, "");
});

it("runs nested creation in the selected folder and clears an open menu on workspace change", async () => {
  const { view, actions, user } = fixture();
  const { rerender } = render(view("OWNER"));
  fireEvent.contextMenu(screen.getByRole("button", { name: "src" }));
  expect(screen.getByRole("menu", { name: "Folder actions for src" })).toBeVisible();
  expect(actions.onAddFolder).not.toHaveBeenCalled();
  expect(actions.onAddFile).not.toHaveBeenCalled();
  await user.click(screen.getByRole("menuitem", { name: "New Folder" }));
  await user.type(screen.getByLabelText("Folder Name"), "nested");
  await user.click(screen.getByRole("button", { name: "Create" }));
  expect(actions.onAddFolder).toHaveBeenCalledWith({ folderName: "nested", items: [] }, "src");
  fireEvent.contextMenu(screen.getByRole("button", { name: "src" }));
  expect(screen.getByRole("menu")).toBeVisible();
  rerender(view("OWNER", "workspace-2"));
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(actions.onAddFolder).toHaveBeenCalledOnce();
});

it("hides every root and nested mutation menu for a Viewer while keeping nested browsing usable", async () => {
  const { view, actions, user } = fixture();
  render(view("VIEWER"));
  expect(screen.queryByRole("button", { name: "Explorer actions" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: /New File|New Folder|Rename|Delete/ })).not.toBeInTheDocument();
  const folder = screen.getByRole("button", { name: "src" });
  await user.click(folder);
  expect(folder).toHaveAttribute("aria-expanded", "false");
  await user.click(folder);
  await user.click(screen.getByRole("button", { name: "App.tsx" }));
  expect(actions.onFileSelect).toHaveBeenCalledWith({ ...source, id: "src/App.tsx" });
  fireEvent.contextMenu(screen.getByRole("button", { name: "App.tsx" }));
  expect(screen.getByRole("menuitem", { name: "Copy Relative Path" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Open File" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: /Rename|Delete/ })).not.toBeInTheDocument();
});

it.each(["OWNER", "EDITOR"] as const)("revokes the %s dialog and rejects an old callback after restore", async role => {
  const { view, actions, user } = fixture();
  const { rerender } = render(view(role));
  await user.click(screen.getByRole("button", { name: "Explorer actions" }));
  await user.click(screen.getByRole("menuitem", { name: "New File" }));
  const oldSubmit = dialogs.create;
  expect(oldSubmit).toBeTypeOf("function");
  rerender(view("VIEWER"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  act(() => oldSubmit?.("Dockerfile", ""));
  rerender(view(role));
  expect(screen.getByRole("button", { name: "Explorer actions" })).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  act(() => oldSubmit?.("Dockerfile", ""));
  expect(actions.onAddFile).not.toHaveBeenCalled();
});

it.each([
  ["a Viewer downgrade", "VIEWER", "workspace-1"],
  ["a switch between editable workspaces", "OWNER", "workspace-2"],
] as const)("rejects a pending nested rename after %s", async (_scenario, nextRole, workspace) => {
  const { view, actions, user } = fixture();
  const { rerender } = render(view("EDITOR"));
  await user.click(screen.getByRole("button", { name: "Actions for App.tsx" }));
  await user.click(screen.getByRole("menuitem", { name: "Rename" }));
  const staleRename = dialogs.rename;
  expect(staleRename).toBeTypeOf("function");
  rerender(view(nextRole, workspace));
  act(() => staleRename?.("Renamed", "tsx"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(actions.onRenameFile).not.toHaveBeenCalled();
  if (nextRole === "VIEWER") {
    await user.click(screen.getByRole("button", { name: "Actions for App.tsx" }));
    expect(screen.queryByRole("menuitem", { name: "Rename" })).not.toBeInTheDocument();
  } else {
    expect(screen.getByRole("button", { name: "Actions for App.tsx" })).toBeVisible();
  }
});
