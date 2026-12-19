import { expect, test, type Page } from "@playwright/test";

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

function action(page: Page, name: string) {
  return page.getByRole("menuitem", { name, exact: true });
}

async function createFile(page: Page, filename: string) {
  await action(page, "New File").click();
  const dialog = page.getByRole("dialog", { name: "Create New File" });
  await dialog.getByLabel("Filename", { exact: true }).fill(filename);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
}

test("explorer menus target exact entries and stay usable in desktop and compact workspaces", async ({ page, context }) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(30_000);
  await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/auth/sign-in", { waitUntil: "domcontentloaded" });
  await button(page, "Continue as guest").click({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
  // This seed is disposable because each test server owns its mock database in memory.
  await page.goto("/playground/mock-playground-1", { waitUntil: "domcontentloaded", timeout: 150_000 });
  const root = page.getByText("Explorer", { exact: true });
  await expect(root).toBeVisible({ timeout: 150_000 });

  await root.click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Workspace root actions" })).toBeInViewport();
  await expect(action(page, "Delete")).toHaveCount(0);
  await page.mouse.click(1000, 35);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await root.click({ button: "right" });
  await action(page, "New Folder").click();
  const folderDialog = page.getByRole("dialog", { name: "Create New Folder" });
  await folderDialog.getByLabel("Folder Name").fill("fixtures");
  await folderDialog.getByRole("button", { name: "Create", exact: true }).click();
  const folder = button(page, "fixtures");
  await folder.click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Folder actions for fixtures" })).toBeInViewport();
  await expect(action(page, "Open File")).toHaveCount(0);
  await createFile(page, "Dockerfile");
  const nested = folder.locator("../..").getByRole("button", { name: "Dockerfile", exact: true });
  await expect(nested).toBeVisible();
  await root.click({ button: "right" });
  await createFile(page, "Dockerfile");
  await expect(button(page, "Dockerfile")).toHaveCount(2);

  await nested.click();
  const editor = page.locator(".monaco-editor");
  await editor.getByRole("textbox", { name: "Editor content" }).focus();
  await page.keyboard.insertText("nested draft");
  await expect(button(page, "Save all")).toBeEnabled();
  await nested.press("Shift+F10");
  await expect(action(page, "Open File")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(action(page, "Copy Relative Path")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(nested).toHaveAttribute("data-active", "true");
  await expect(editor).toContainText("nested draft");

  await nested.click({ button: "right" });
  await expect(page.getByRole("menu", { name: "File actions for fixtures/Dockerfile" })).toBeInViewport();
  await action(page, "Copy Relative Path").click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("fixtures/Dockerfile");
  await nested.click({ button: "right" });
  await action(page, "Rename").click();
  const rename = page.getByRole("dialog", { name: "Rename File" });
  await rename.getByLabel("Filename").fill(".gitignore");
  await rename.getByRole("button", { name: "Rename", exact: true }).click();
  const dotfile = button(page, ".gitignore");
  await expect(dotfile).toBeVisible();
  await expect(editor).toContainText("nested draft");
  await button(page, "Save all").click();
  await expect(button(page, "Save all")).toBeDisabled();

  await button(page, "Dockerfile").click({ button: "right" });
  await action(page, "Delete").click();
  const deletion = page.getByRole("alertdialog").filter({ has: page.getByRole("heading", { name: "Delete File" }) });
  await deletion.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(button(page, "Dockerfile")).toHaveCount(0);
  await expect(dotfile).toBeVisible();
  expect(await page.getByRole("link", { name: "Back to Dashboard", exact: true }).evaluate(link => (
    link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))
  ))).toBe(true);

  await page.reload();
  await expect(dotfile).toBeVisible({ timeout: 60_000 });
  await expect(button(page, "Dockerfile")).toHaveCount(0);
  await dotfile.click();
  await expect(editor).toContainText("nested draft");
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, "Toggle Sidebar").click();
  await button(page, "Actions for .gitignore").click();
  await expect(page.getByRole("menu", { name: "File actions for fixtures/.gitignore" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Back to Dashboard", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});
