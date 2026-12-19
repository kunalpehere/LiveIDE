import { expect, test } from "@playwright/test";
import type * as Monaco from "monaco-editor";

test("measures warm operations and recovers from one dependency-sensitive restart", async ({ page, browser }) => {
  test.skip(process.env.LIVEIDE_LIVE_PREVIEW !== "1", "Opt-in real WebContainer check");
  test.setTimeout(420_000);
  page.setDefaultTimeout(30_000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const clock = () => page.evaluate(() => performance.now());
  const selector = 'iframe[title="WebContainer Preview"]';
  const frame = page.locator(selector);
  const heading = page.frameLocator(selector).getByRole("heading", { level: 1 });
  const runtime = page.locator("[data-runtime-run]");
  const metrics = page.getByTestId("runtime-startup");
  const select = page.getByRole("combobox", { name: "Terminal session" });
  const editor = page.locator(".monaco-editor");
  const original = "Welcome to React TypeScript Starter";
  const control = "Recovery profile ordinary Save";
  const saved = "Recovery profile post-terminal Save";
  const draft = "Recovery profile unsaved React draft";
  const manifestDescription = "LiveIDE disposable dependency-sensitive recovery";

  await page.goto("/auth/sign-in", { waitUntil: "domcontentloaded" });
  await button("Continue as guest").click({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
  await page.goto("/playground/mock-playground-1", { waitUntil: "domcontentloaded", timeout: 150_000 });
  const workspaceUrl = page.url();
  const documentTiming = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    return { documentStart: performance.timeOrigin, responseStart: Math.round(nav.responseStart), isolated: crossOriginIsolated };
  });
  expect(documentTiming.isolated).toBe(true);
  // Poll the first observable preview publication while opening Monaco in parallel.
  const publication = page.waitForFunction(selector => document.querySelector(selector)?.getAttribute("src") ? performance.now() : null,
    selector, { timeout: 210_000 });
  void publication.catch(() => undefined);
  await button("App.tsx").click({ timeout: 90_000 });
  const handle = await page.waitForFunction(() => {
    const monaco = (window as unknown as { monaco?: typeof Monaco }).monaco;
    const editor = monaco?.editor.getEditors()[0];
    const model = editor?.getModel();
    const declarations = monaco?.languages.typescript.typescriptDefaults.getExtraLibs();
    return editor && model?.uri.path.endsWith("/src/App.tsx") && declarations &&
      Object.keys(declarations).some(path => path.endsWith("/node_modules/@types/react/index.d.ts")) ? { editor, model } : null;
  }, undefined, { timeout: 60_000 });

  const openShell = async () => {
    await button("New terminal").click();
    await expect(select.locator("option:checked")).toHaveText(/ · Running$/);
    const label = (await select.locator("option:checked").innerText()).replace(/ · Running$/, "");
    const shell = page.getByRole("group", { name: `${label} terminal`, exact: true });
    return { id: await select.inputValue(), rows: shell.locator(".xterm-rows"), command: async (text: string) => {
      await shell.locator(".xterm-helper-textarea").focus();
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
    } };
  };
  try {
    const published = await publication;
    const urlObserved = await published.jsonValue();
    await published.dispose();
    await expect(heading).toHaveText(original, { timeout: 30_000 });
    const rendered = await clock();
    const run = (await runtime.getAttribute("data-runtime-run"))!;
    const url = (await frame.getAttribute("src"))!;
    const startup = await metrics.innerText();
    expect(run).toBeTruthy();
    console.info("RECOVERY_COLD", JSON.stringify({ browser: browser.version(), ttfbMs: documentTiming.responseStart, run,
      startup, previewAddressObservedMs: Math.round(urlObserved ?? 0), headingObservedMs: Math.round(rendered),
      previewToHeadingMs: Math.round(rendered - (urlObserved ?? 0)) }));

    const assertSameRuntime = async () => {
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentTiming.documentStart);
      await expect(runtime).toHaveAttribute("data-runtime-run", run);
      await expect(frame).toHaveAttribute("src", url);
      expect(await metrics.innerText()).toBe(startup);
    };
    const measure = async (name: string, perform: () => Promise<void>) => {
      const start = await clock();
      await perform();
      console.info("RECOVERY_WARM", JSON.stringify({ name, elapsedMs: Math.round(await clock() - start), run }));
      await assertSameRuntime();
    };
    const edit = (from: string, to: string) => handle.evaluate((snapshot, { from, to }) => {
      const { editor, model } = snapshot!;
      if (!model.getValue().includes(from)) throw new Error("Expected React fixture source missing");
      editor.executeEdits("recovery-profile", [{ range: model.getFullModelRange(), text: model.getValue().replace(from, to) }]);
    }, { from, to });
    const save = async (text: string) => {
      await expect(button("Save")).toBeEnabled();
      await button("Save").click();
      await expect(button("Save")).toBeDisabled();
      await expect(heading).toHaveText(text);
    };

    await edit(original, control);
    await measure("ordinary Save", () => save(control));
    const shell = await openShell();
    await shell.command("node -v && echo RECOVERY_NODE_OK");
    const version = shell.rows.getByText(/^v\d+\.\d+\.\d+$/);
    await expect(version).toBeVisible();
    await expect(shell.rows.getByText("RECOVERY_NODE_OK", { exact: true })).toBeVisible();
    console.info("RECOVERY_SHELL", JSON.stringify({ node: await version.innerText(), shellId: shell.id }));
    await edit(control, saved);
    await measure("post-terminal Save", () => save(saved));
    await expect(select).toHaveValue(shell.id);

    await shell.command(`node -e "console.log('RECOVERY_ACTIVE');setTimeout(()=>console.log('RECOVERY_DONE'),15000)"`);
    await expect(shell.rows.getByText("RECOVERY_ACTIVE", { exact: true })).toBeVisible();
    await expect(shell.rows.getByText("RECOVERY_DONE", { exact: true })).toHaveCount(0);
    await edit(saved, draft);
    await measure("Run", async () => {
      await button("Run").click();
      await expect(heading).toHaveText(draft);
      await expect(button("Save")).toBeEnabled();
    });
    await expect(shell.rows.getByText("RECOVERY_DONE", { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(select).toHaveValue(shell.id);

    const oldFrame = await frame.elementHandle();
    await measure("Preview Reload", async () => {
      await button("Reload preview").click();
      expect(await oldFrame!.evaluate(element => element.isConnected)).toBe(false);
      await expect(heading).toHaveText(draft);
    });
    await oldFrame!.dispose();

    await button("package.json").click();
    await expect(editor).toContainText("react-ts-starter");
    await handle.evaluate((snapshot, description) => {
      const editor = snapshot!.editor;
      const model = editor.getModel()!;
      if (!model.uri.path.endsWith("/package.json")) throw new Error("Expected active manifest model");
      const manifest = JSON.parse(model.getValue());
      editor.executeEdits("recovery-manifest", [{ range: model.getFullModelRange(), text: JSON.stringify({ ...manifest, description }, null, 2) }]);
    }, manifestDescription);
    await expect(button("Save")).toBeEnabled();
    const restartStarted = await clock();
    await button("Restart runtime").click();
    await expect(runtime).not.toHaveAttribute("data-runtime-run", run);
    await expect(select.locator("option").filter({ hasText: / · Stopped$/ })).toHaveCount(1);
    await expect(heading).toHaveText(draft, { timeout: 160_000 });
    await expect(metrics).toHaveText(/Install: \d+\.\d+s/);
    console.info("RECOVERY_RESTART", JSON.stringify({ elapsedMs: Math.round(await clock() - restartStarted),
      run: await runtime.getAttribute("data-runtime-run"), startup: await metrics.innerText() }));
    await expect(editor).toContainText(manifestDescription);
    const replacement = await openShell();
    expect(replacement.id).not.toBe(shell.id);
    await replacement.command("node -p '1+1' && echo RESTART_SHELL_OK");
    await expect(replacement.rows.getByText("RESTART_SHELL_OK", { exact: true })).toBeVisible();

    const back = page.getByRole("link", { name: "Back to Dashboard", exact: true });
    await back.click();
    await button("Cancel").click();
    await expect(page).toHaveURL(workspaceUrl);
    await expect(heading).toHaveText(draft);
    await back.click();
    await button("Discard changes and leave").click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(frame).toHaveCount(0);
    await expect(select).toHaveCount(0);

    // Read persisted data after leaving the live runtime, with browser execution disabled only here.
    await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
    await page.goto(workspaceUrl, { waitUntil: "domcontentloaded" });
    await button("App.tsx").click();
    await expect(editor).toContainText(saved);
    await expect(editor).not.toContainText(draft);
    await button("package.json").click();
    await expect(editor).toContainText("react-ts-starter");
    await expect(editor).not.toContainText(manifestDescription);
    await expect(frame).toHaveCount(0);
  } finally {
    await handle.dispose();
  }
});
