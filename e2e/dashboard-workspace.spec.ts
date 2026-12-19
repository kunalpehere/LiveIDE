import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const table = (page: Page) => page.getByRole("region", { name: "Projects table" });
const back = (page: Page) => page.getByRole("link", { name: "Back to Dashboard" });
const dashboard = /\/dashboard$/;

async function openAccount(page: Page) {
  const account = button(page, "Account menu");
  const menu = page.getByRole("menu");
  await expect(async () => {
    if (!await menu.isVisible()) {
      await account.focus();
      await account.press("Enter");
    }
    await expect(menu).toBeVisible({ timeout: 1800 });
  }).toPass({ timeout: 25_000 });
  return menu;
}

async function draft(page: Page, marker: string) {
  const editor = page.locator(".monaco-editor");
  await editor.getByRole("textbox", { name: "Editor content" }).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(`// ${marker}`);
  await expect(editor).toContainText(marker);
}

test("dashboard and workspace navigation protect drafts and report persisted updates", async ({ page, context }) => {
  test.setTimeout(420_000);
  // Exercise the workspace UI without starting a browser VM or downloading starter dependencies.
  await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
  const name = `Phase 6.4 disposable ${Date.now()}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/auth/sign-in", { waitUntil: "domcontentloaded" });
  await button(page, "Continue as guest").click({ timeout: 60_000 });
  await expect(page).toHaveURL(dashboard, { timeout: 60_000 });
  const accountMenu = await openAccount(page);
  await expect(accountMenu.getByText("developer@localhost")).toBeVisible();
  await page.keyboard.press("Escape");
  console.info("[dashboard workspace] desktop account menu verified");

  await button(page, "Create project").click();
  await page.getByRole("radio", { name: "React", exact: true }).press("Space");
  await button(page, "Continue").click();
  await page.getByRole("textbox", { name: "Project Name" }).fill(name);
  await button(page, "Create Project").click();
  await expect(back(page)).toBeVisible({ timeout: 150_000 });
  const workspaceUrl = page.url();
  await expect(page.getByText("Owner", { exact: true })).toBeVisible();
  await back(page).click();
  await expect(page).toHaveURL(dashboard, { timeout: 60_000 });
  expect(await page.getByRole("dialog").count()).toBe(0);
  const project = table(page).getByRole("link", { name });
  const projectRow = table(page).getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
  const timestamp = projectRow.locator("time");
  await expect(timestamp).toBeVisible();
  const originalTimestamp = await timestamp.getAttribute("datetime");
  expect(originalTimestamp).toBeTruthy();
  console.info("[dashboard workspace] clean navigation and baseline timestamp verified");

  await project.click();
  await button(page, "App.tsx").click({ timeout: 65_000 });
  const editor = page.locator(".monaco-editor");
  const terminal = page.getByLabel("Project terminal", { exact: true });
  await expect(terminal).toBeVisible();
  await terminal.evaluate(element => element.setAttribute("data-test-session", "original"));
  await draft(page, "phase64-discarded-draft");
  const beforeUnload = await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(beforeUnload).toBe(true);
  await back(page).click();
  await button(page, "Cancel").click();
  await expect(editor).toContainText("phase64-discarded-draft");
  await expect(terminal).toHaveAttribute("data-test-session", "original");
  await back(page).click();
  await button(page, "Discard changes and leave").click();
  await expect(page).toHaveURL(dashboard);
  await expect(terminal).toHaveCount(0);
  await expect(timestamp).toHaveAttribute("datetime", originalTimestamp!);
  console.info("[dashboard workspace] cancel and discard verified");

  await project.click();
  await button(page, "App.tsx").click();
  await expect(editor).not.toContainText("phase64-discarded-draft");
  await draft(page, "phase64-persisted-draft");
  await back(page).click();
  await button(page, "Save and leave").click();
  await expect(page).toHaveURL(dashboard);
  await expect(page.getByText("Saved 1 file", { exact: true })).toBeVisible();
  await expect.poll(async () => Date.parse((await timestamp.getAttribute("datetime", { timeout: 2500 })) ?? "")).toBeGreaterThan(Date.parse(originalTimestamp!));
  console.info("[dashboard workspace] save and timestamp verified");

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await projectRow.getByRole("button", { name: "Open menu" }).press("Enter");
  await page.getByRole("menuitem", { name: "Copy URL" }).press("Enter");
  await expect(page.getByText("Project URL copied to clipboard")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(workspaceUrl);
  await project.click();
  await button(page, "App.tsx").click();
  await expect(editor).toContainText("phase64-persisted-draft");
  await expect(editor).not.toContainText("phase64-discarded-draft");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("Owner", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Workspace panels" })).toBeVisible();
  await back(page).click();
  await expect(page).toHaveURL(dashboard);
  await button(page, "Toggle project navigation").click();
  await expect(page.getByRole("dialog", { name: "Sidebar" }).getByRole("link", { name: "Projects" })).toBeVisible();
  await page.keyboard.press("Escape");
  const mobileMenu = await openAccount(page);
  await mobileMenu.getByRole("menuitem", { name: "Sign out" }).press("Enter");
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: "Ship code together, directly from your browser." })).toBeVisible();
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/auth\/sign-in$/);
  await page.goto(workspaceUrl);
  await expect(page).toHaveURL(/\/auth\/sign-in$/);
});
