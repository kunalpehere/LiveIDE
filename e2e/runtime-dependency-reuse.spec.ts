import { expect, test } from "@playwright/test";
import type * as Monaco from "monaco-editor";

test("keeps a real server and shell across source saves after terminal activity", async ({ page }) => {
  test.skip(process.env.LIVEIDE_LIVE_PREVIEW !== "1", "Opt-in real WebContainer check");
  test.setTimeout(420_000);
  page.setDefaultTimeout(30_000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const frameSelector = 'iframe[title="WebContainer Preview"]';
  const frame = page.locator(frameSelector);
  const heading = page.frameLocator(frameSelector).getByRole("heading", { level: 1 });
  const runtime = page.locator("[data-runtime-run]");
  const metrics = page.getByTestId("runtime-startup");
  await page.goto("/auth/sign-in", { waitUntil: "domcontentloaded" });
  await button("Continue as guest").click({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
  await page.goto("/playground/mock-playground-1", { waitUntil: "domcontentloaded", timeout: 150_000 });
  const workspaceUrl = page.url();
  const documentStart = await page.evaluate(() => performance.timeOrigin);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await button("App.tsx").click({ timeout: 90_000 });
  const editorHandle = await page.waitForFunction(() => {
    const monaco = (window as unknown as { monaco?: typeof Monaco }).monaco;
    const editor = monaco?.editor.getEditors()[0];
    const model = editor?.getModel();
    const libraries = monaco?.languages.typescript.typescriptDefaults.getExtraLibs();
    return editor && model?.uri.path.endsWith("/src/App.tsx") && libraries &&
      Object.keys(libraries).some(path => path.endsWith("/node_modules/@types/react/index.d.ts")) ? { editor, model } : null;
  }, undefined, { timeout: 60_000 });

  try {
    await expect(heading).toHaveText("Welcome to React TypeScript Starter", { timeout: 210_000 });
    const run = (await runtime.getAttribute("data-runtime-run"))!;
    const previewUrl = (await frame.getAttribute("src"))!;
    const startup = await metrics.innerText();
    expect(run).toBeTruthy();
    console.info("Runtime reuse startup", JSON.stringify({ run, startup }));
    const assertSameRuntime = async () => {
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart);
      await expect(runtime).toHaveAttribute("data-runtime-run", run);
      await expect(frame).toHaveAttribute("src", previewUrl);
      expect(await metrics.innerText()).toBe(startup);
    };

    await button("New terminal").click();
    const sessions = page.getByRole("combobox", { name: "Terminal session" });
    await expect(sessions.locator("option:checked")).toHaveText(/ · Running$/);
    const shellId = await sessions.inputValue();
    const name = (await sessions.locator("option:checked").innerText()).replace(/ · Running$/, "");
    const shell = page.getByRole("group", { name: `${name} terminal`, exact: true });
    const rows = shell.locator(".xterm-rows");
    const command = async (text: string) => {
      await shell.locator(".xterm-helper-textarea").focus();
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
    };
    await command("mkdir -p phase-shell && cd phase-shell && pwd");
    const directory = /^\/.*\/phase-shell$/;
    await expect(rows.getByText(directory)).toBeVisible();
    const workingDirectory = await rows.getByText(directory).innerText();
    await command("node -v && echo PHASE_NODE_OK");
    const version = rows.getByText(/^v\d+\.\d+\.\d+$/);
    await expect(version).toBeVisible();
    await expect(rows.getByText("PHASE_NODE_OK", { exact: true })).toBeVisible();
    console.info("Runtime shell", JSON.stringify({ shellId, runtimeNode: await version.innerText(), workingDirectory }));

    const edit = (from: string, to: string) => editorHandle.evaluate((snapshot, { from, to }) => {
      const { editor, model } = snapshot!;
      const content = model.getValue();
      if (!content.includes(from)) throw new Error("Expected React fixture text missing");
      editor.executeEdits("runtime-reuse-test", [{ range: model.getFullModelRange(), text: content.replace(from, to) }]);
    }, { from, to });
    const savedHeading = "LiveIDE reuse persisted source";
    await edit("Welcome to React TypeScript Starter", savedHeading);
    await expect(button("Save")).toBeEnabled();
    const start = await page.evaluate(() => performance.now());
    await button("Save").click();
    await expect(button("Save")).toBeDisabled();
    await expect(heading).toHaveText(savedHeading);
    console.info("Post-terminal Save", JSON.stringify({ elapsedMs: Math.round(await page.evaluate(() => performance.now()) - start) }));
    await assertSameRuntime();
    await expect(sessions).toHaveValue(shellId);
    await command("pwd && echo PHASE_SHELL_OK");
    await expect(rows.getByText("PHASE_SHELL_OK", { exact: true })).toBeVisible();
    expect(await rows.getByText(directory).last().innerText()).toBe(workingDirectory);

    await button("Explorer actions").click();
    await page.getByRole("menuitem", { name: "New File", exact: true }).click();
    const create = page.getByRole("dialog", { name: "Create New File" });
    await create.getByLabel("Filename", { exact: true }).fill("phase-reuse.txt");
    await create.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByText("Created file: phase-reuse.txt", { exact: true })).toBeVisible();
    await button("phase-reuse.txt").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const deletion = page.getByRole("alertdialog");
    await deletion.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(deletion).toBeHidden();
    await expect(button("phase-reuse.txt")).toHaveCount(0);
    await assertSameRuntime();
    await button("App.tsx").click();
    await expect.poll(() => editorHandle.evaluate(snapshot => snapshot!.editor.getModel() === snapshot!.model)).toBe(true);

    await command(`node -e "console.log('PHASE_ACTIVE');setTimeout(()=>console.log('PHASE_DONE'),15000)"`);
    await expect(rows.getByText("PHASE_ACTIVE", { exact: true })).toBeVisible();
    await expect(rows.getByText("PHASE_DONE", { exact: true })).toHaveCount(0);
    const draftHeading = "LiveIDE reuse unsaved draft";
    await edit(savedHeading, draftHeading);
    await button("Run").click();
    await expect(heading).toHaveText(draftHeading);
    await expect(button("Save")).toBeEnabled();
    await expect(rows.getByText("PHASE_DONE", { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(sessions).toHaveValue(shellId);
    await assertSameRuntime();
    expect(await editorHandle.evaluate(snapshot => snapshot!.editor.getModel() === snapshot!.model)).toBe(true);

    const oldFrame = await frame.elementHandle();
    await button("Reload preview").click();
    expect(await oldFrame!.evaluate(element => element.isConnected)).toBe(false);
    await oldFrame!.dispose();
    await expect(heading).toHaveText(draftHeading);
    await assertSameRuntime();
    await page.getByRole("link", { name: "Back to Dashboard", exact: true }).click();
    await button("Discard changes and leave").click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(frame).toHaveCount(0);

    // Read the saved source only after finishing the live runtime assertions.
    // The readback document cannot start another WebContainer.
    await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
    await page.goto(workspaceUrl, { waitUntil: "domcontentloaded" });
    await button("App.tsx").click();
    await expect(page.locator(".monaco-editor")).toContainText(savedHeading);
    await expect(page.locator(".monaco-editor")).not.toContainText(draftHeading);
  } finally {
    await editorHandle.dispose();
  }
});
