import { expect, test, type Locator, type Page } from "@playwright/test";
import type * as Monaco from "monaco-editor";
import { readFile } from "node:fs/promises";

const mobile = { width: 360, height: 800 };
const largeMobile = { width: 390, height: 844 };
const tablet = { width: 768, height: 1024 };
const laptop = { width: 1280, height: 720 };
const desktop = { width: 1440, height: 900 };
const hero = "Ship code together, directly from your browser.";

test("terminal split presents both panes only when the container has room", async ({ page }) => {
  const css = await readFile("features/webcontainers/components/terminal-panel.module.css", "utf8");
  await page.setViewportSize(desktop);
  await page.setContent(`
    <style>${css}
      .sessions { width: min(560px, 100%); }
      .panes { display: grid; }
      .pane { min-width: 0; min-height: 80px; }
    </style>
    <section class="sessions">
      <div class="panes" data-split="true">
        <div id="primary" class="pane" data-active="true" data-side="left">Build shell</div>
        <div id="secondary" class="pane" data-active="false" data-side="right">Preview shell</div>
      </div>
    </section>
  `);
  const primary = page.getByText("Build shell");
  const secondary = page.getByText("Preview shell");
  await expect(secondary).toBeVisible();
  expect((await primary.boundingBox())!.width).toBeGreaterThanOrEqual(250);
  expect((await secondary.boundingBox())!.width).toBeGreaterThanOrEqual(250);

  await page.setViewportSize(largeMobile);
  await expect(primary).toBeVisible();
  await expect(secondary).toBeHidden();
  expect((await primary.boundingBox())!.width).toBeGreaterThan(350);
  await expectNoPageOverflow(page);
  await page.setViewportSize(laptop);
  await expect(secondary).toBeVisible();
});

async function expectNoPageOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  )).toBe(true);
}

async function expectDialogFits(page: Page, dialog: Locator) {
  const viewport = page.viewportSize()!;
  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
}

function collectClientErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" && /hydrat|did not match/i.test(message.text())) errors.push(message.text());
  });
  return errors;
}

async function signIn(page: Page) {
  await page.goto("/auth/sign-in");
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test("compact landing and authentication keep their navigation and fit the viewport", async ({ page }) => {
  await page.setViewportSize(mobile);
  const errors = collectClientErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: hero })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Architecture" }).click();
  await expect(page).toHaveURL(/#architecture$/);
  await expectNoPageOverflow(page);
  await page.getByRole("main").getByRole("link", { name: "Get started" }).click();
  await expect(page).toHaveURL(/\/auth\/sign-in$/);
  await expect(page.getByRole("button", { name: "Continue as guest" })).toBeInViewport();
  await expectNoPageOverflow(page);
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.setViewportSize(largeMobile);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeInViewport();
  await expectNoPageOverflow(page);
  await page.goto("/auth/sign-in");
  await expect(page).toHaveURL("/");
  expect(errors).toEqual([]);
});

test("mobile dashboard keeps project controls and dialogs usable", async ({ page }) => {
  await page.setViewportSize(largeMobile);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/auth\/sign-in$/);
  await signIn(page);
  await expectNoPageOverflow(page);

  const sidebar = page.getByRole("button", { name: "Toggle project navigation" });
  await sidebar.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Sidebar" });
  await expect(drawer.getByRole("link", { name: "Projects" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(sidebar).toBeFocused();

  await page.getByRole("textbox", { name: "Search projects" }).fill("React");
  await page.getByRole("button", { name: "REACT", exact: true }).click();
  await expect(page.getByRole("link", { name: "React TypeScript Starter", exact: true })).toBeVisible();
  const table = page.getByRole("region", { name: "Projects table" });
  expect(await table.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  const rowMenu = table.getByRole("button", { name: "Open menu" }).first();
  await rowMenu.click();
  await page.getByRole("menuitem", { name: "Edit Project" }).click();
  const edit = page.getByRole("dialog", { name: "Edit Project" });
  await expectDialogFits(page, edit);
  await page.keyboard.press("Escape");
  await expect(rowMenu).toBeFocused();

  const create = page.getByRole("button", { name: "Create project", exact: true });
  await create.click();
  const templates = page.getByRole("dialog", { name: "Select a Template" });
  await expectDialogFits(page, templates);
  await templates.getByRole("textbox", { name: "Search templates" }).fill("React");
  const choice = templates.getByRole("radio", { name: /React/ }).first();
  await choice.press("Space");
  await templates.getByRole("button", { name: "Continue" }).click();
  const configuration = page.getByRole("dialog");
  await expectDialogFits(page, configuration);
  await page.keyboard.press("Escape");
  await expect(configuration).toBeHidden();
  await expect(create).toBeFocused();

  await page.setViewportSize(tablet);
  await expect(sidebar).toBeHidden();
  await expect(page.getByRole("link", { name: "Projects", exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
});

test("workspace keeps one editor, its draft and its terminal across layout changes", async ({ page }) => {
  test.setTimeout(240_000); // Cold Webpack compiles the workspace and template API on demand.
  await page.setViewportSize(desktop);
  // Exercise the native capability checks while keeping runtime downloads outside this UI test.
  await page.route(/^(https?|wss?):\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, route => route.abort());
  const errors = collectClientErrors(page);
  await signIn(page);
  await page.goto("/playground/mock-playground-1", { waitUntil: "domcontentloaded" });
  expect(await page.evaluate(() => window.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined")).toBe(true);
  await page.getByRole("button", { name: "App.tsx", exact: true }).click({ timeout: 60_000 });
  const editor = page.locator(".monaco-editor");
  await expect(editor).toBeVisible();
  await editor.evaluate(node => node.setAttribute("data-retained", "true"));
  const draft = "phase-6-2-viewport-draft";
  await page.evaluate(async marker => {
    const browser = window as unknown as {
      require: (modules: string[], callback: (monaco: typeof Monaco) => void) => void;
    };
    const monaco = await new Promise<typeof Monaco>(resolve => browser.require(["vs/editor/editor.main"], resolve));
    const editor = monaco.editor.getEditors()[0];
    const model = editor.getModel()!;
    const line = model.getLineCount();
    const column = model.getLineMaxColumn(line);
    editor.executeEdits("responsive-test", [{ range: new monaco.Range(line, column, line, column), text: `\n/* ${marker} */` }]);
    editor.setPosition({ lineNumber: line + 1, column: 1 });
    editor.revealLine(line + 1);
  }, draft);
  const terminal = page.getByLabel("Project terminal");
  await expect(terminal).toBeVisible();
  await terminal.evaluate(node => node.setAttribute("data-retained", "true"));
  const terminalPanel = page.getByRole("region", { name: "Terminal panel" });
  const height = async () => (await terminalPanel.boundingBox())?.height ?? 0;
  const beforeResize = await height();
  await page.getByRole("separator", { name: "Resize terminal height" }).press("ArrowUp");
  await expect.poll(height).toBeGreaterThan(beforeResize);
  const resized = await height();
  await page.getByRole("button", { name: "Maximize terminal" }).click();
  await expect.poll(height).toBeGreaterThan(resized);
  await expect(editor).toContainText(draft);
  await page.getByRole("button", { name: "Restore terminal size" }).click();
  await expect.poll(async () => Math.abs(await height() - resized)).toBeLessThan(2);
  await page.getByRole("button", { name: "Minimize terminal" }).click();
  await expect(terminal).toBeHidden();
  const reopen = page.getByRole("button", { name: "Show terminal" });
  await expect(reopen).toBeFocused();
  await reopen.press("Enter");
  await expect(terminal).toBeVisible();
  await expect(terminal).toHaveAttribute("data-retained", "true");
  await expect.poll(async () => Math.abs(await height() - resized)).toBeLessThan(2);
  const previewSwitch = page.getByRole("button", { name: "Preview", exact: true });
  await previewSwitch.click();
  await expect(terminal).toBeHidden();
  await previewSwitch.click();
  await expect(terminal).toHaveAttribute("data-retained", "true");
  await expectNoPageOverflow(page);

  await page.setViewportSize(laptop);
  await expect(editor).toBeVisible();
  await expect(terminal).toBeVisible();
  await expectNoPageOverflow(page);

  for (const viewport of [tablet, largeMobile]) {
    await page.setViewportSize(viewport);
    await expect(editor).toBeVisible();
    await page.getByRole("button", { name: "Preview & terminal" }).click();
    await expect(editor).toBeHidden();
    await expect(terminal).toBeVisible();
    await expect(terminal).toHaveAttribute("data-retained", "true");
    await page.getByRole("button", { name: "Editor", exact: true }).click();
    await expect(page.getByRole("tab", { name: "App.tsx" })).toHaveAttribute("aria-selected", "true");
    await expect(editor).toContainText(draft);
    await expect(editor).toHaveAttribute("data-retained", "true");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await expectNoPageOverflow(page);
  }

  await page.setViewportSize(desktop);
  await expect(editor).toContainText(draft);
  await expect(terminal).toHaveAttribute("data-retained", "true");
  expect(errors).toEqual([]);
});

test("missing cross-origin isolation explains the runtime limit and leaves files accessible", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize(mobile);
  await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
  await signIn(page);
  await page.goto("/playground/mock-playground-1", { waitUntil: "domcontentloaded" });
  const notice = page.getByRole("alert").filter({ hasText: "Browser runtime unavailable" });
  await expect(notice).toContainText("cross-origin isolation", { timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Toggle Sidebar", exact: true }).click();
  await page.getByRole("button", { name: "App.tsx", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeHidden();
  await expect(page.locator(".monaco-editor").first()).toBeVisible();
  await expectNoPageOverflow(page);
  await page.getByRole("button", { name: "Preview & terminal" }).click();
  await expect(page.getByRole("button", { name: "New terminal" })).toBeDisabled();
  await page.getByRole("button", { name: "Rename terminal" }).press("Enter");
  const rename = page.getByRole("dialog", { name: "Rename terminal" });
  await rename.getByRole("textbox", { name: "Terminal name" }).fill("Local commands");
  await rename.getByRole("button", { name: "Rename", exact: true }).press("Enter");
  await expect(page.getByRole("combobox", { name: "Terminal session" })).toContainText("Local commands");
  await page.getByRole("button", { name: "Close terminal", exact: true }).click();
  await expect(page.getByText(/No terminal sessions/)).toBeVisible();
  await page.getByRole("link", { name: "Back to Dashboard", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});
