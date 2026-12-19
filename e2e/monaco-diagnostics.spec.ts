import { expect, test } from "@playwright/test";
import type * as Monaco from "monaco-editor";

test("Monaco diagnoses React and tracks workspace model changes", async ({ page }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(30_000);
  const browserErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.stack || error.message));
  page.on("console", message => {
    if (message.type() === "error" || message.type() === "warning") browserErrors.push(message.text());
  });
  page.on("requestfailed", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/monaco/")) browserErrors.push(`${path} ${request.failure()?.errorText}`);
  });
  await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
  await page.goto("/auth/sign-in", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Continue as guest" }).click({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
  await page.goto("/playground/mock-playground-1", { waitUntil: "domcontentloaded", timeout: 150_000 });
  const app = page.getByRole("button", { name: "App.tsx", exact: true });
  await app.click({ timeout: 100_000 });
  const activeModel = await page.waitForFunction(() => {
    const { monaco } = window as unknown as { monaco?: typeof Monaco };
    const editor = monaco?.editor.getEditors()[0];
    const model = editor?.getModel();
    return monaco && editor && model?.uri.path.endsWith("/src/App.tsx") ? { monaco, editor, model } : null;
  }, undefined, { timeout: 60_000 });
  try {
    const markers = () => activeModel.evaluate(snapshot => {
      const { monaco, model } = snapshot!;
      return monaco.editor.getModelMarkers({ resource: model.uri }).map(({ code, severity, owner, source, message }) => ({
        code: typeof code === "object" ? code.value : code, severity, owner, source, message,
      }));
    });
    const errors = async () => (await markers()).filter(marker => marker.severity === 8);
    const original = await activeModel.evaluate(snapshot => snapshot!.model.getValue());
    const edit = (text: string) => activeModel.evaluate((snapshot, value) => snapshot!.model.setValue(value), text);
    await expect.poll(() => activeModel.evaluate(snapshot => (
      Object.keys(snapshot!.monaco.languages.typescript.typescriptDefaults.getExtraLibs())
        .some(path => path.endsWith("/node_modules/@types/react/index.d.ts"))
    )), { timeout: 30_000 }).toBe(true);
    const diagnosticEvidence = [];
    for (const [source, code] of [
      ['const phaseNumber: number = "wrong";', "2322"],
      ["const phaseSyntax = ;", "1109"],
      ['import { absent } from "./missing-phase-fixture"; export const probe = absent;', "2307"],
    ]) {
      await edit(`${original}\n${source}`);
      await expect.poll(errors, { timeout: 30_000 }).toEqual(expect.arrayContaining([
        expect.objectContaining({ code, owner: "typescript", severity: 8 }),
      ]));
      diagnosticEvidence.push((await markers()).find(marker => marker.code === code));
      await edit(original);
      await expect.poll(errors, { timeout: 30_000 }).toEqual([]);
    }
    // The sibling file exists in the persisted tree and has never been opened.
    const relativeImport = '\nimport * as entry from "./index"; export const probe = entry;';
    await edit(`${original}${relativeImport}\nconst mismatch: number = "wrong";`);
    await expect.poll(errors).toEqual([expect.objectContaining({ code: "2322" })]);
    await edit(original);
    await expect.poll(errors).toEqual([]);
    console.log("Monaco diagnostic evidence", JSON.stringify({ diagnosticEvidence, validReactMarkers: await markers() }));

    const css = page.getByRole("button", { name: "App.css", exact: true });
    for (let index = 0; index < 3; index++) {
      await css.click();
      await app.click();
    }
    await activeModel.evaluate(async snapshot => {
      const { editor } = snapshot!;
      editor.focus();
      editor.setPosition({ lineNumber: 1, column: 10 });
      await editor.getAction("editor.action.wordHighlight.trigger")?.run();
    });
    const lineEnding = await activeModel.evaluate(snapshot => snapshot!.model.getEOL());
    const requestedDraft = `${original}${lineEnding}// retained directory draft`;
    await edit(requestedDraft);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Preview & terminal", exact: true }).click();
    await page.getByRole("button", { name: "Editor", exact: true }).click();
    expect(await activeModel.evaluate(snapshot => snapshot!.editor.getModel() === snapshot!.model)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 960 });
    const beforeRename = await activeModel.evaluate(snapshot => snapshot!.model.getValue());
    expect(beforeRename).toBe(requestedDraft);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

    await page.getByRole("button", { name: "src", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename Folder" });
    await rename.getByLabel("Folder Name").fill("renamed-src");
    await rename.getByRole("button", { name: "Rename", exact: true }).click();
    await expect.poll(() => activeModel.evaluate(snapshot => {
      const { editor, model } = snapshot!;
      return { path: editor.getModel()?.uri.path, value: editor.getValue(), disposed: model.isDisposed() };
    })).toEqual({ path: "/mock-playground-1/renamed-src/App.tsx", value: beforeRename, disposed: true });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

    await page.getByRole("button", { name: "Explorer actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "New File", exact: true }).click();
    const create = page.getByRole("dialog", { name: "Create New File" });
    await create.getByLabel("Filename", { exact: true }).fill("App.tsx");
    await create.getByRole("button", { name: "Create", exact: true }).click();
    const currentPath = () => activeModel.evaluate(snapshot => snapshot!.editor.getModel()?.uri.path);
    await expect.poll(currentPath).toBe("/mock-playground-1/App.tsx");
    expect(await activeModel.evaluate(snapshot => snapshot!.editor.getValue())).toBe("");
    await expect(page.getByRole("button", { name: "App.tsx", exact: true })).toHaveCount(2);
    const duplicate = page.locator('[data-sidebar="sidebar"] button[data-active="true"]').getByText("App.tsx", { exact: true });
    await duplicate.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const renameFile = page.getByRole("dialog", { name: "Rename File" });
    await renameFile.getByLabel("Filename", { exact: true }).fill("phase-fixture");
    await renameFile.getByRole("button", { name: "Rename", exact: true }).click();
    await expect.poll(currentPath).toBe("/mock-playground-1/phase-fixture");
    expect(await activeModel.evaluate(snapshot => snapshot!.editor.getModel()?.getLanguageId())).toBe("plaintext");
    await page.getByRole("tab", { name: "phase-fixture", exact: true }).locator(".lucide-x").click();
    await expect.poll(() => activeModel.evaluate(snapshot => snapshot!.monaco.editor.getModels().map(model => model.uri.path)))
      .not.toContain("/mock-playground-1/phase-fixture");
    await page.getByRole("button", { name: "phase-fixture", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByRole("button", { name: "phase-fixture", exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "Back to Dashboard" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect.poll(() => activeModel.evaluate(snapshot => (
      snapshot!.monaco.editor.getModels().some(model => model.uri.path.startsWith("/mock-playground-1/")) ||
      Object.keys(snapshot!.monaco.languages.typescript.typescriptDefaults.getExtraLibs()).some(path => path.includes("/mock-playground-1/"))
    ))).toBe(false);
    expect(pageErrors.filter(error => !(
      /^Canceled: Canceled\b/.test(error) && /\bcancel .*\/monaco\/vs\/editor\/editor\.main\.js/.test(error) &&
      /\brestoreViewState .*\/monaco\/vs\/editor\/editor\.main\.js/.test(error)
    ))).toEqual([]);
  } finally {
    console.log("Monaco page errors", JSON.stringify(pageErrors));
    if (browserErrors.length) console.log("Monaco browser warnings", JSON.stringify(browserErrors));
    await activeModel.dispose();
  }
});
