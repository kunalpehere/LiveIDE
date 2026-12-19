import { expect, test } from "@playwright/test";
import type * as Monaco from "monaco-editor";

test("preview reload and layout changes preserve the live app, shell and draft", async ({ page }) => {
  test.skip(process.env.LIVEIDE_LIVE_PREVIEW !== "1", "Opt-in real WebContainer check");
  test.setTimeout(420_000);
  page.setDefaultTimeout(30_000);
  const failures = new Set<string>();
  const navigations: string[] = [];
  const documents: number[] = [];
  const previewHost = (url: string) => URL.canParse(url) && /\.(webcontainer-api\.io|webcontainer\.io)$/.test(new URL(url).hostname);
  page.on("pageerror", error => failures.add(error.message));
  page.on("console", message => { if (message.type() === "error") failures.add(message.text()); });
  page.on("requestfailed", request => {
    if (previewHost(request.url())) failures.add(`${new URL(request.url()).hostname} · ${request.failure()?.errorText}`);
  });
  page.on("response", response => {
    if (previewHost(response.url()) && response.request().resourceType() === "document") documents.push(response.status());
  });
  page.on("framenavigated", frame => { if (previewHost(frame.url())) navigations.push(new URL(frame.url()).origin); });

  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const frameSelector = 'iframe[title="WebContainer Preview"]';
  const frame = page.locator(frameSelector);
  const heading = page.frameLocator(frameSelector).getByRole("heading", { level: 1 });
  const panel = page.locator("[data-runtime-run]");
  const metrics = page.getByTestId("runtime-startup");
  try {
    await page.goto("/auth/sign-in", { waitUntil: "domcontentloaded" });
    await button("Continue as guest").click({ timeout: 60_000 });
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
    await page.goto("/playground/mock-playground-1", { waitUntil: "domcontentloaded", timeout: 150_000 });
    expect(await page.evaluate(() => window.isSecureContext && window.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined")).toBe(true);
    const startupStates = new Set<string>();
    const runtimeError = page.getByRole("alert").filter({ has: page.getByRole("heading", { name: /Runtime error|Browser runtime unavailable/ }) });
    await expect.poll(async () => {
      const status = await metrics.textContent({ timeout: 3000 }).catch(() => "Preparing workspace");
      if (status) startupStates.add(status);
      if (await runtimeError.isVisible()) return "failed";
      return await frame.isVisible() ? "ready" : "waiting";
    }, { timeout: 240_000, intervals: [250, 500, 1000, 2500] }).not.toBe("waiting");
    console.info("Preview startup", JSON.stringify([...startupStates]));
    expect(await runtimeError.isVisible(), await runtimeError.isVisible() ? await runtimeError.innerText() : undefined).toBe(false);
    await expect(heading).toHaveText("Welcome to React TypeScript Starter", { timeout: 30_000 });
    await expect(page.getByText("Preview frame loaded", { exact: true })).toBeVisible();
    const run = await panel.getAttribute("data-runtime-run");
    expect(run).toBeTruthy();
    const startup = await metrics.innerText();
    const url = await frame.getAttribute("src");
    expect(url && previewHost(url)).toBe(true);

    await button("New terminal").click();
    const sessions = page.getByRole("combobox", { name: "Terminal session" });
    await expect(sessions.locator("option:checked")).toHaveText(/ · Running$/);
    const sessionId = await sessions.inputValue();
    const shellName = (await sessions.locator("option:checked").innerText()).replace(/ · Running$/, "");
    const shell = page.getByRole("group", { name: `${shellName} terminal`, exact: true });
    await shell.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(`node -e "console.log('PHASE_RUNNING');setTimeout(()=>console.log('PHASE_DONE'),15000)"`);
    await page.keyboard.press("Enter");
    const output = shell.locator(".xterm-rows");
    await expect(output.getByText("PHASE_RUNNING", { exact: true })).toBeVisible();
    expect(await output.getByText("PHASE_DONE", { exact: true }).count()).toBe(0);
    const beforeReload = await frame.elementHandle();
    await button("Reload preview").click();
    expect(await beforeReload!.evaluate(element => element.isConnected)).toBe(false);
    await beforeReload!.dispose();
    await expect(frame).toHaveAttribute("src", url!);
    await expect(heading).toHaveText("Welcome to React TypeScript Starter");
    await expect(output.getByText("PHASE_DONE", { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(sessions).toHaveValue(sessionId);
    await expect(panel).toHaveAttribute("data-runtime-run", run!);
    expect(await metrics.innerText()).toBe(startup);
    console.info("Preview reload preserved the run and shell", JSON.stringify({ run, startup }));

    await button("App.tsx").click();
    const editorHandle = await page.waitForFunction(() => {
      const monaco = (window as unknown as { monaco?: typeof Monaco }).monaco;
      const editor = monaco?.editor.getEditors()[0];
      const model = editor?.getModel();
      const declarations = monaco?.languages.typescript.typescriptDefaults.getExtraLibs();
      return editor && model?.uri.path.endsWith("/src/App.tsx") && declarations &&
        Object.keys(declarations).some(path => path.endsWith("/node_modules/@types/react/index.d.ts")) ? { editor, model } : null;
    });
    const edit = (from: string, to: string) => editorHandle.evaluate((snapshot, { from, to }) => {
      const { editor, model } = snapshot!;
      const content = model.getValue();
      if (!content.includes(from)) throw new Error("The expected React fixture text is missing");
      editor.executeEdits("preview-reliability-test", [{ range: model.getFullModelRange(), text: content.replace(from, to) }]);
    }, { from, to });
    try {
      await edit("Welcome to React TypeScript Starter", "Phase preview runtime draft");
      await expect(button("Save")).toBeEnabled();
      await button("Run").click();
      await expect(heading).toHaveText("Phase preview runtime draft");
      await expect(button("Save")).toBeEnabled();
      await edit("Phase preview runtime draft", "Phase preview unsaved draft");
      await button("Maximize terminal").click();
      await button("Restore terminal size").click();
      await page.setViewportSize({ width: 800, height: 920 });
      await button("Preview & terminal").click();
      await expect(sessions).toHaveValue(sessionId);
      await expect(heading).toHaveText("Phase preview runtime draft");
      await button("Editor").click();
      expect(await editorHandle.evaluate(snapshot => {
        const { editor, model } = snapshot!;
        return editor.getModel() === model && !model.isDisposed() && model.getValue().includes("Phase preview unsaved draft");
      })).toBe(true);
      await expect(button("Save")).toBeEnabled();
      await expect(panel).toHaveAttribute("data-runtime-run", run!);
      await page.setViewportSize({ width: 1680, height: 960 });
      await page.getByRole("link", { name: "Back to Dashboard", exact: true }).click();
      await button("Discard changes and leave").click();
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(frame).toHaveCount(0);
    } finally {
      await editorHandle.dispose();
    }
    console.info("Preview evidence", JSON.stringify({ run, url, startup, navigations, documents }));
  } finally {
    console.info("Preview navigation observations", JSON.stringify({ navigations, documents }));
    console.info("Preview console and network observations", JSON.stringify([...failures]));
  }
});
