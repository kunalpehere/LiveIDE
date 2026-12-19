import { expect, test, type Locator, type Page } from "@playwright/test";
import type * as Monaco from "monaco-editor";

test.skip(process.env.LIVEIDE_LIVE_TERMINAL !== "1", "Opt-in real WebContainer verification");

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const select = (page: Page) => page.getByRole("combobox", { name: "Terminal session" });
const terminal = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const row = (host: Locator, value: string) => host.locator(".xterm-rows").getByText(value, { exact: true });

async function enter(page: Page, host: Locator, command: string) {
  await host.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
}

async function openShell(page: Page) {
  const previous = await select(page).count() ? await select(page).inputValue() : "";
  // Match the UI's accidental-repeat window before requesting another shell.
  await page.waitForTimeout(375);
  await button(page, "New terminal").click();
  await expect(select(page)).not.toHaveValue(previous);
  await expect(select(page).locator("option:checked")).toHaveText(/ · Running$/, { timeout: 20_000 });
  const option = select(page).locator("option:checked");
  return { id: await option.getAttribute("value") ?? "", name: (await option.innerText()).replace(/ · Running$/, "") };
}

async function rename(page: Page, name: string) {
  await button(page, "Rename terminal").click();
  const dialog = page.getByRole("dialog", { name: "Rename terminal" });
  await dialog.getByRole("textbox", { name: "Terminal name" }).fill(name);
  await dialog.getByRole("button", { name: "Rename", exact: true }).click();
}

function runtimeOrigin(url: string) {
  if (!URL.canParse(url)) return null;
  const host = new URL(url).hostname;
  return /(^|\.)(webcontainer-api\.io|webcontainer\.io|stackblitz\.com|npmjs\.org)$/.test(host) ? host : null;
}

test("exercises independent live terminals in one disposable workspace", async ({ page }, testInfo) => {
  test.setTimeout(480_000);
  const tag = `live672_${Date.now()}`;
  const runtimeFailures = new Set<string>();
  const runtimeFrames = new Set();
  const viewportErrors: string[] = [];
  const browserEvents = new Set<string>();
  const classify = (message: string) => {
    if (/Yjs was already imported/i.test(message)) return "duplicate-yjs";
    if (/\bCanceled\b|\bCancellation\b/.test(message)) return "cancellation";
    if (/hydrat|did not match/i.test(message)) return "hydration";
    if (/content security policy/i.test(message)) return "csp";
    if (/cross.origin|cors/i.test(message)) return "cross-origin";
    return "other";
  };
  page.on("pageerror", error => {
    browserEvents.add(`pageerror:${error.name}:${classify(error.message)}`);
    if (error.message.includes("reading 'dimensions'")) viewportErrors.push(error.message);
  });
  page.on("console", message => {
    if (message.type() === "warning" || message.type() === "error") {
      browserEvents.add(`${message.type()}:${classify(message.text())}`);
    }
  });
  page.on("requestfailed", request => {
    const host = runtimeOrigin(request.url());
    if (host) runtimeFailures.add(`${host}: ${request.failure()?.errorText ?? "request failed"}`);
  });
  page.on("response", response => {
    const host = runtimeOrigin(response.url());
    if (host && response.status() >= 400) runtimeFailures.add(`${host}: HTTP ${response.status()}`);
  });
  page.on("framenavigated", frame => {
    if (runtimeOrigin(frame.url())) runtimeFrames.add(frame);
  });

  const landing = await page.goto("/");
  expect(landing?.status()).toBe(200);
  const storage = await page.request.get("/api/health/storage");
  expect(storage.status()).toBe(200);
  expect(await storage.json()).toMatchObject({ dependencies: { database: { code: "DEVELOPMENT_MOCK" } } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/auth/sign-in");
  await button(page, "Continue as guest").click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
  await button(page, "Create project").click();
  await page.getByRole("radio", { name: "React", exact: true }).press("Space");
  await button(page, "Continue").click();
  await page.getByRole("textbox", { name: "Project Name" }).fill(tag);
  await button(page, "Create Project").click();
  await expect(page).toHaveURL(/\/playground\/[^/]+$/, { timeout: 150_000 });
  await expect(page.getByRole("heading", { name: tag, exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Owner", { exact: true })).toBeVisible();

  const headers = (await page.request.get(page.url())).headers();
  expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
  expect(headers["cross-origin-embedder-policy"]).toBe("require-corp");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  const capabilities = await page.evaluate(() => ({
    secure: window.isSecureContext, isolated: window.crossOriginIsolated,
    sharedMemory: typeof SharedArrayBuffer !== "undefined", wasm: typeof WebAssembly !== "undefined",
    worker: typeof Worker !== "undefined", serviceWorker: "serviceWorker" in navigator,
  }));
  expect(Object.values(capabilities).every(Boolean)).toBe(true);
  console.info("[live terminal] guest workspace and browser capabilities verified");

  const preview = page.locator('iframe[title="WebContainer Preview"]');
  const previewHeading = page.frameLocator('iframe[title="WebContainer Preview"]').getByRole("heading", { name: "Welcome to React TypeScript Starter" });
  const runtimeAlert = page.getByRole("alert").filter({ has: page.getByRole("heading", { name: /Runtime error|Browser runtime unavailable/ }) });
  try {
    await expect.poll(async () => {
      if (await runtimeAlert.isVisible()) return "failed";
      return await preview.isVisible() ? "ready" : "waiting";
    }, { timeout: 175_000 }).not.toBe("waiting");
    expect(await runtimeAlert.isVisible(), await runtimeAlert.isVisible() ? await runtimeAlert.innerText() : undefined).toBe(false);
    await expect(previewHeading).toBeVisible({ timeout: 30_000 });
  } finally {
    console.info("[live terminal] startup evidence", JSON.stringify({
      capabilities, runtimeFrameCount: runtimeFrames.size, failures: Array.from(runtimeFailures),
      preview: await preview.isVisible(),
      startup: await page.getByTestId("runtime-startup").textContent({ timeout: 2000 }).catch(() => null),
    }));
  }

  const isolation = await page.frameLocator('iframe[title="WebContainer Preview"]').locator("body").evaluate(async (_, origin) => {
    const denied = (read: () => unknown) => {
      try { void read(); return false; } catch (error) { return error instanceof DOMException && error.name === "SecurityError"; }
    };
    let protectedRead = "blocked";
    try {
      const response = await fetch(`${origin}/api/github/connection`, {
        credentials: "include", signal: AbortSignal.timeout(5000),
      });
      protectedRead = `readable:${response.status}`;
    } catch (error) {
      if (!(error instanceof TypeError)) protectedRead = "probe-inconclusive";
    }
    return { distinctOrigin: location.origin !== origin, parentDomDenied: denied(() => parent.document),
      parentStorageDenied: denied(() => parent.localStorage), protectedRead };
  }, new URL(page.url()).origin);
  const previewLink = page.getByRole("link", { name: "Open preview in new tab" });
  await expect(previewLink).toHaveAttribute("rel", "noopener noreferrer");
  console.info("[live terminal] preview isolation", JSON.stringify({ ...isolation,
    https: new URL((await preview.getAttribute("src"))!).protocol === "https:", sandbox: await preview.getAttribute("sandbox") !== null }));
  expect(isolation).toEqual({ distinctOrigin: true, parentDomDenied: true, parentStorageDenied: true, protectedRead: "blocked" });

  await button(page, "App.tsx").click();
  const editor = page.locator(".monaco-editor");
  await expect(editor).toBeVisible();
  await editor.evaluate(node => node.setAttribute("data-live-test-editor", "original"));
  await page.evaluate(async marker => {
    const browser = window as unknown as {
      require: (modules: string[], callback: (monaco: typeof Monaco) => void) => void;
    };
    const monaco = await new Promise<typeof Monaco>(resolve => browser.require(["vs/editor/editor.main"], resolve));
    const editor = monaco.editor.getEditors()[0];
    const model = editor.getModel()!;
    const line = model.getLineCount(), column = model.getLineMaxColumn(line);
    editor.executeEdits("live-terminal-test", [{ range: new monaco.Range(line, column, line, column), text: `\n/* ${marker} */` }]);
    editor.revealLine(line + 1);
  }, tag);
  await preview.evaluate(node => node.setAttribute("data-live-test-preview", "original"));

  const command = terminal(page, "Project terminal");
  await enter(page, command, `echo ${tag}_LEGACY`);
  await expect(row(command, `${tag}_LEGACY`)).toBeVisible();
  const legacyId = await select(page).inputValue();
  const revisions = runtimeFrames.size;
  const a = await openShell(page);
  const b = await openShell(page);
  const c = await openShell(page);
  expect(new Set([legacyId, a.id, b.id, c.id]).size).toBe(4);
  const choose = (id: string) => select(page).selectOption(id);
  const host = (name: string) => terminal(page, `${name} terminal`);
  const execute = async (name: string, input: string, expected: string) => {
    const view = host(name);
    await enter(page, view, input);
    await expect(row(view, expected)).toBeVisible();
  };

  const runtime = page.locator("[data-runtime-run]");
  const generation = await runtime.getAttribute("data-runtime-run");
  const initialStartup = await page.getByTestId("runtime-startup").innerText();
  const initialUrl = await preview.getAttribute("src");
  await choose(a.id);
  await execute(a.name, "node -e \"console.log('INT_READY');setTimeout(()=>console.log('INT_ELAPSED'),25000)\"", "INT_READY");
  await host(a.name).locator(".xterm-helper-textarea").press("Control+c");
  await execute(a.name, "echo INTERRUPTED_SHELL_OK", "INTERRUPTED_SHELL_OK");
  await expect(row(host(a.name), "INT_ELAPSED")).toHaveCount(0);
  await choose(b.id);
  await execute(b.name, "echo PEER_AFTER_INTERRUPT", "PEER_AFTER_INTERRUPT");
  await expect(runtime).toHaveAttribute("data-runtime-run", generation!);
  await expect(previewHeading).toBeVisible();
  console.info("[live terminal] Ctrl+C interrupted the foreground command and preserved both shells and preview");

  await choose(c.id);
  await execute(c.name, "node -e \"const s=require('node:http').createServer((q,r)=>r.end('fixture'));s.listen(4399,'127.0.0.1',()=>console.log('SERVER_READY'));setTimeout(()=>process.exit(0),55000)\"", "SERVER_READY");
  const checkPort = "node -e \"const c=require('node:net').connect(4399,'127.0.0.1');c.setTimeout(1500);c.once('connect',()=>{console.log('PORT_OPEN');c.end()});c.once('error',e=>console.log(e.code==='ECONNREFUSED'?'PORT_CLOSED':'PORT_OTHER'));c.once('timeout',()=>{console.log('PORT_TIMEOUT');c.destroy()})\"";
  await choose(b.id);
  await execute(b.name, checkPort, "PORT_OPEN");
  await choose(c.id);
  await button(page, "Close terminal").click();
  await expect(select(page).locator(`option[value="${c.id}"]`)).toHaveCount(0);
  await choose(b.id);
  await enter(page, host(b.name), checkPort);
  const portResult = await row(host(b.name), "PORT_CLOSED").waitFor({ timeout: 4000 }).then(() => true, () => false);
  expect.soft(portResult, "Expected the owning shell's HTTP port to close before its safety timeout").toBe(true);
  await expect(previewHeading).toBeVisible();
  await expect(runtime).toHaveAttribute("data-runtime-run", generation!);
  console.info("[live terminal] shell-owned HTTP port closed promptly", portResult);

  await choose(a.id);
  await execute(a.name, `mkdir ${tag} && cd ${tag} && echo ${tag}_A > probe.txt && cat probe.txt`, `${tag}_A`);
  await execute(a.name, `node -e "console.log(process.cwd().endsWith('${tag}')?'A_CWD_OK':'A_CWD_BAD')"`, "A_CWD_OK");
  await choose(b.id);
  await execute(b.name, `node -e "console.log(process.cwd().endsWith('${tag}')?'B_CWD_BAD':'B_CWD_OK')"`, "B_CWD_OK");
  await execute(b.name, `cat ${tag}/probe.txt`, `${tag}_A`);
  await enter(page, host(b.name), `echo ${tag}_B >> ${tag}/probe.txt`);
  await choose(b.id);
  await execute(b.name, `cat ${tag}/probe.txt`, `${tag}_B`);
  const expectedBytes = Buffer.from(`${tag}_A\n${tag}_B\n`).toString("base64");
  await execute(b.name, `node -p "require('node:fs').readFileSync('${tag}/probe.txt').toString('base64')"`, expectedBytes);
  console.info("[live terminal] independent identities, working directories and exact shared file verified");

  await choose(a.id);
  await execute(a.name, "node -e \"console.log('LONG_BEGIN');setTimeout(()=>console.log('LONG_END'),25000)\"", "LONG_BEGIN");
  await rename(page, "Build shell");
  expect(await select(page).inputValue()).toBe(a.id);
  await button(page, "Minimize terminal").click();
  await button(page, "Show terminal").click();
  await choose(b.id);
  await execute(b.name, "echo SHORT_OK", "SHORT_OK");
  await expect(row(host(b.name), "LONG_BEGIN")).toHaveCount(0);
  await choose(a.id);
  await expect(row(host("Build shell"), "LONG_END")).toHaveCount(0);
  await expect(row(host("Build shell"), "LONG_END")).toBeVisible({ timeout: 32_000 });
  await expect(row(host("Build shell"), "SHORT_OK")).toHaveCount(0);
  await expect(previewHeading).toBeVisible();
  await expect(preview).toHaveAttribute("data-live-test-preview", "original");

  await button(page, "Split terminal").click();
  await expect(host(b.name)).toBeVisible();
  await execute("Build shell", "echo SPLIT_LEFT_OK", "SPLIT_LEFT_OK");
  await execute(b.name, "echo SPLIT_RIGHT_OK", "SPLIT_RIGHT_OK");
  await expect(row(host(b.name), "SPLIT_LEFT_OK")).toHaveCount(0);
  await expect(row(host("Build shell"), "SPLIT_RIGHT_OK")).toHaveCount(0);
  await button(page, "Unsplit terminal").click();
  await choose(a.id);
  const dimensions = host("Build shell").locator(".xterm-rows");
  await enter(page, host("Build shell"), "node -p '\"PTY_BEFORE_\"+process.stdout.columns+\"x\"+process.stdout.rows'");
  await expect(dimensions.getByText(/^PTY_BEFORE_(?:\d+|undefined)x(?:\d+|undefined)$/)).toBeVisible();
  const before = (await dimensions.textContent())?.match(/PTY_BEFORE_(\d+)x(\d+)/)?.[0];
  const visibleRows = await dimensions.locator(":scope > div").count();
  await page.getByRole("separator", { name: "Resize terminal height" }).press("ArrowUp");
  await expect.poll(() => dimensions.locator(":scope > div").count()).toBeGreaterThan(visibleRows);
  await enter(page, host("Build shell"), "node -p '\"PTY_AFTER_\"+process.stdout.columns+\"x\"+process.stdout.rows'");
  await expect(dimensions.getByText(/^PTY_AFTER_(?:\d+|undefined)x(?:\d+|undefined)$/)).toBeVisible();
  const after = (await dimensions.textContent())?.match(/PTY_AFTER_(\d+)x(\d+)/)?.[0];
  if (before && after) expect(after.replace("AFTER", "BEFORE")).not.toBe(before);
  console.info("[live terminal] PTY evidence", JSON.stringify({ before, after, visualRowsBefore: visibleRows }));
  await button(page, "Maximize terminal").click();
  await button(page, "Restore terminal size").click();
  await page.setViewportSize({ width: 768, height: 1024 });
  await button(page, "Preview & terminal").click();
  await expect(select(page)).toHaveValue(a.id);
  await execute("Build shell", `cat probe.txt && echo ${tag}_NARROW`, `${tag}_NARROW`);
  await button(page, "Editor").click();
  await expect(editor).toHaveAttribute("data-live-test-editor", "original");
  await expect(editor).toContainText(tag);
  await expect(page.getByRole("tab", { name: "App.tsx" })).toHaveAttribute("aria-selected", "true");
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, "Preview & terminal").click();
  await expect(select(page)).toHaveValue(a.id);
  await button(page, "Editor").click();
  await expect(editor).toHaveAttribute("data-live-test-editor", "original");
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(runtimeFrames.size).toBe(revisions);

  await button(page, "Save").click();
  await expect(button(page, "Save")).toBeDisabled();
  await execute("Build shell", `node -p "require('node:fs').readFileSync('../src/App.tsx','utf8').includes('${tag}')?'SAVED_RUNTIME_OK':'SAVED_RUNTIME_MISSING'"`, "SAVED_RUNTIME_OK");
  const editHeading = async (next: string) => editor.evaluate((_, value) => {
    const monaco = (window as unknown as { monaco: typeof Monaco }).monaco;
    const activeEditor = monaco.editor.getEditors()[0];
    const model = activeEditor.getModel()!;
    activeEditor.executeEdits("live-preview-heading", [{ range: model.getFullModelRange(),
      text: model.getValue().replace("Welcome to React TypeScript Starter", value) }]);
  }, next);
  const savedHeading = "Phase 6.7.2 saved heading";
  const runHeading = "Phase 6.7.2 unsaved Run heading";
  await editHeading(savedHeading);
  await button(page, "Save").click();
  const currentHeading = page.frameLocator('iframe[title="WebContainer Preview"]').getByRole("heading", { level: 1 });
  await expect(currentHeading).toHaveText(savedHeading);
  await choose(b.id);
  await execute(b.name, "node -v && echo NODE_OK", "NODE_OK");
  await execute(b.name, "node -e \"console.log('RUN_BEGIN');setTimeout(()=>console.log('RUN_DONE'),12000)\"", "RUN_BEGIN");
  await editor.evaluate((_, headings) => {
    const activeEditor = (window as unknown as { monaco: typeof Monaco }).monaco.editor.getEditors()[0];
    const model = activeEditor.getModel()!;
    activeEditor.executeEdits("explicit-run", [{ range: model.getFullModelRange(), text: model.getValue().replace(headings.savedHeading, headings.runHeading) }]);
  }, { savedHeading, runHeading });
  await button(page, "Run").click();
  await expect(currentHeading).toHaveText(runHeading);
  await expect(row(host(b.name), "RUN_DONE")).toHaveCount(0);
  const oldFrame = await preview.elementHandle();
  await button(page, "Reload preview").click();
  await expect.poll(() => oldFrame!.evaluate(frame => frame.isConnected)).toBe(false);
  await oldFrame?.dispose();
  await expect(currentHeading).toHaveText(runHeading);
  await expect(row(host(b.name), "RUN_DONE")).toBeVisible({ timeout: 18_000 });
  await expect(runtime).toHaveAttribute("data-runtime-run", generation!);
  await expect(preview).toHaveAttribute("src", initialUrl!);
  await expect(page.getByTestId("runtime-startup")).toHaveText(initialStartup);
  await expect(button(page, "Save")).toBeEnabled();
  console.info("[live terminal] source save, Run, active command and iframe-only Reload preserved the running server");

  await choose(a.id);
  await execute("Build shell", `cd .. && rm ${tag}/probe.txt && rmdir ${tag} && echo FIXTURE_REMOVED`, "FIXTURE_REMOVED");
  await choose(a.id);
  await button(page, "Close terminal").click();
  await expect(select(page)).toHaveValue(legacyId);
  await expect(currentHeading).toHaveText(runHeading);
  await choose(b.id);
  await enter(page, host(b.name), "exit 7");
  await expect(select(page).locator("option:checked")).toContainText("Exited (7)");
  await button(page, "Close terminal").click();

  const retiring = await openShell(page);
  await button(page, "Restart runtime").click();
  await expect(runtime).not.toHaveAttribute("data-runtime-run", generation!);
  await expect(select(page).locator("option", { hasText: `${retiring.name} · Stopped` })).toBeAttached();
  await expect(currentHeading).toHaveText(runHeading, { timeout: 120_000 });
  await choose(retiring.id);
  await button(page, "Close terminal").click();
  await button(page, "Close terminal").click();
  await expect(page.getByText(/No terminal sessions/)).toBeVisible();
  const reopened = await openShell(page);
  await execute(reopened.name, "echo REOPENED_OK", "REOPENED_OK");
  console.info("[live terminal] deliberate restart replaced the runtime generation and preserved the draft");

  const workspaceUrl = page.url();
  await page.getByRole("link", { name: "Back to Dashboard", exact: true }).click();
  await button(page, "Cancel").click();
  await expect(currentHeading).toHaveText(runHeading);
  await page.getByRole("link", { name: "Back to Dashboard", exact: true }).click();
  await button(page, "Discard changes and leave").click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(select(page)).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  const search = page.getByRole("textbox", { name: "Search projects" });
  await search.fill(tag);
  const project = page.getByRole("region", { name: "Projects table" }).getByRole("link", { name: tag, exact: true });
  await expect(project).toHaveCount(1);
  const projectRow = page.getByRole("row").filter({ has: project });
  const updatedBefore = await projectRow.locator("time").getAttribute("datetime");
  expect(updatedBefore).toBeTruthy();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(workspaceUrl).origin });
  await projectRow.getByRole("button", { name: "Open menu" }).press("Enter");
  await page.getByRole("menuitem", { name: "Copy URL" }).press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(workspaceUrl);
  await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
  await page.goto(workspaceUrl);
  await button(page, "App.tsx").click();
  await expect(editor).toContainText(savedHeading);
  await expect(editor).not.toContainText(runHeading);
  await editor.getByRole("textbox", { name: "Editor content" }).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("\n// phase672 save-and-leave fixture\n");
  await page.getByRole("link", { name: "Back to Dashboard", exact: true }).click();
  await button(page, "Save and leave").click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect.poll(async () => Date.parse((await projectRow.locator("time").getAttribute("datetime")) ?? "")).toBeGreaterThan(Date.parse(updatedBefore!));
  await page.goto(workspaceUrl);
  await button(page, "App.tsx").click();
  await expect(editor).toContainText("phase672 save-and-leave fixture");
  await page.getByRole("link", { name: "Back to Dashboard", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  const account = button(page, "Account menu");
  await account.press("Enter");
  await page.getByRole("menuitem", { name: "Sign out" }).press("Enter");
  await expect(page).toHaveURL("/");
  await page.goto(workspaceUrl);
  await expect(page).toHaveURL(/\/auth\/sign-in$/);
  expect((await page.request.get("/api/github/connection")).status()).toBe(401);
  console.info("[live terminal] browser observations", JSON.stringify([...browserEvents]));
  expect(viewportErrors).toEqual([]);
  await testInfo.attach("live-terminal-pty", { body: JSON.stringify({ before, after }), contentType: "application/json" });
});
