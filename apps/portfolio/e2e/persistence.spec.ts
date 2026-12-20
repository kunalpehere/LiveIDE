import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import type * as Monaco from "monaco-editor";

async function model(page: Page) {
  await expect(page.locator(".monaco-editor").first()).toBeVisible();
  return page.evaluateHandle(async () => {
    const browser = window as unknown as { require: (modules: string[], callback: (monaco: typeof Monaco) => void) => void };
    const monaco = await new Promise<typeof Monaco>(resolve => browser.require(["vs/editor/editor.main"], resolve));
    return monaco.editor.getEditors()[0];
  });
}
async function edit(page: Page, content: string) {
  const instance = await model(page);
  await instance.evaluate((editor, text) => {
    editor.executeEdits("persistence-check", [{ range: editor.getModel()!.getFullModelRange(), text }]);
  }, content);
  await instance.dispose();
}
async function expectContent(page: Page, content: string) {
  const instance = await model(page);
  await expect.poll(() => instance.evaluate(editor => editor.getModel()?.getValue())).toBe(content);
  await instance.dispose();
}
async function menu(page: Page, target: string, action: string) {
  await page.getByRole("button", { name: target, exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
async function createFolder(page: Page, name: string) {
  await menu(page, "Explorer actions", "New Folder");
  await page.getByLabel("Folder Name").fill(name);
  await page.getByRole("button", { name: "Create", exact: true }).click();
}
async function createFile(page: Page, target: string, name: string) {
  await menu(page, target, "New File");
  await page.getByLabel("Filename", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create", exact: true }).click();
}
async function save(page: Page) {
  await page.getByRole("button", { name: "Save all", exact: true }).click();
  await expect(page.getByText("Project saved in this browser.", { exact: true })).toBeVisible();
}
function allowReload(page: Page) {
  page.on("dialog", dialog => dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss());
}

test("D-2C saves nested files and empty folders, and restores renamed and deleted paths", async ({ page, context }) => {
  await page.goto("/demo");
  await createFolder(page, "notes");
  await createFolder(page, "empty");
  await createFile(page, "Actions for notes", "draft.txt");
  await edit(page, "Saved nested text");
  await save(page);
  await page.reload();
  await expectContent(page, "Saved nested text");
  const instance = await model(page);
  expect(await instance.evaluate(editor => editor.getModel()?.uri.path)).toMatch(/\/notes\/draft\.txt$/);
  await instance.dispose();
  await expect(page.getByRole("button", { name: "empty", exact: true })).toBeVisible();
  await menu(page, "Actions for draft.txt", "Rename");
  await page.getByLabel("Filename", { exact: true }).fill("renamed.txt");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await menu(page, "Actions for notes", "Rename");
  await page.getByLabel("Folder Name").fill("examples");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await menu(page, "Actions for empty", "Delete");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await save(page);
  const reopened = await context.newPage();
  await reopened.goto("/demo");
  await expectContent(reopened, "Saved nested text");
  const renamed = await model(reopened);
  expect(await renamed.evaluate(editor => editor.getModel()?.uri.path)).toMatch(/\/examples\/renamed\.txt$/);
  await expect(reopened.getByRole("button", { name: "empty", exact: true })).toHaveCount(0);
  await expect(reopened.getByRole("button", { name: "notes", exact: true })).toHaveCount(0);
});

test("D-2C recovers this tab's unsaved draft, cancels reset by keyboard and clears only the demo", async ({ page, context }) => {
  allowReload(page);
  await page.goto("/demo");
  await edit(page, "saved content");
  await save(page);
  await page.evaluate(() => sessionStorage.setItem("unrelated", "keep"));
  await edit(page, "unsaved content");
  // Verify that the draft restores as dirty and the durable baseline stays separate.
  await page.reload();
  await expectContent(page, "unsaved content");
  await expect(page.getByText(/Unsaved draft restored/)).toBeVisible();
  const independent = await context.newPage();
  await independent.goto("/demo");
  await expectContent(independent, "saved content");
  const reset = page.getByRole("button", { name: "Reset Workspace", exact: true });
  await reset.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(reset).toBeFocused();
  await expectContent(page, "unsaved content");
  await reset.click();
  await dialog.getByRole("button", { name: "Reset workspace" }).click();
  await expect(page.getByText("Workspace reset to the React starter.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save all", exact: true })).toBeDisabled();
  await page.reload();
  const initial = await model(page);
  expect(await initial.evaluate(editor => editor.getModel()?.getValue())).toContain("Welcome to React TypeScript Starter");
  expect(await page.evaluate(() => sessionStorage.getItem("unrelated"))).toBe("keep");
  await expect(page.locator("[data-runtime-run]")).toHaveCount(0);
});

test("D-2C a quota failure preserves the buffer and previous commit", async ({ page, context }) => {
  await page.goto("/demo");
  await edit(page, "previous commit");
  await save(page);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      IDBObjectStore.prototype.put = original;
      throw new DOMException("test quota", "QuotaExceededError");
    };
  });
  await edit(page, "kept after quota failure");
  await page.getByRole("button", { name: "Save all" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Browser storage is full" })).toBeVisible();
  await expectContent(page, "kept after quota failure");
  const reopened = await context.newPage();
  await reopened.goto("/demo");
  await expectContent(reopened, "previous commit");
  await save(page);
});

test("D-2C rejects stale saves and preserves incompatible records", async ({ page, context }) => {
  await page.goto("/demo");
  await edit(page, "initial commit");
  await save(page);
  const other = await context.newPage();
  await other.goto("/demo");
  await expectContent(other, "initial commit");
  await edit(page, "newer commit");
  await save(page);
  await edit(other, "stale tab draft");
  await other.getByRole("button", { name: "Save all" }).click();
  await expect(other.getByRole("alert").filter({ hasText: "changed in another tab" })).toBeVisible();
  await expectContent(other, "stale tab draft");
  await page.reload();
  await expectContent(page, "newer commit");
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("liveide-portfolio", 1);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("projects", "readwrite");
      tx.objectStore("projects").put({ version: 99, marker: "preserve" }, "react-ts");
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  }));
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "uses an unsupported format" })).toBeVisible();
  await edit(page, "in-memory fallback");
  await expect(page.getByRole("button", { name: "Save all" })).toBeDisabled();
  await page.getByRole("button", { name: "Reset Workspace", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reset workspace" }).click();
  const record = await page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const request = indexedDB.open("liveide-portfolio", 1);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("projects").objectStore("projects").get("react-ts");
      read.onsuccess = () => { db.close(); resolve(read.result); };
      read.onerror = () => reject(read.error);
    };
    request.onerror = () => reject(request.error);
  }));
  expect(record).toEqual({ version: 99, marker: "preserve" });
});

test("D-2C works in memory with denied storage and exports exact current files safely", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { get() { throw new DOMException("test", "SecurityError"); } });
  });
  await page.goto("/demo");
  await expect(page.getByRole("alert").filter({ hasText: "Browser storage is unavailable" })).toBeVisible();
  await createFolder(page, "notes");
  await createFolder(page, "empty");
  await createFolder(page, "node_modules");
  await createFile(page, "Actions for notes", "nested.txt");
  await edit(page, "Unsaved export text");
  await createFile(page, "Explorer actions", ".env");
  await edit(page, "DEMO_PLACEHOLDER=excluded");
  await createFile(page, "Explorer actions", ".npmrc");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export ZIP" }).click();
  const archive = await download;
  expect(archive.suggestedFilename()).toBe("liveide-react-ts.zip");
  const files = unzipSync(await readFile((await archive.path())!));
  expect(strFromU8(files["notes/nested.txt"])).toBe("Unsaved export text");
  expect(Object.keys(files)).toEqual(expect.arrayContaining(["empty/", "src/App.tsx", "package.json", "package-lock.json", "vite.config.mjs"]));
  expect(Object.keys(files).some(path => /node_modules|\.env|\.npmrc|\.next/.test(path))).toBe(false);
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "nested.txt" }).click();
  await expectContent(page, "Unsaved export text");
});

test("D-2C landing and workspace are responsive with demo-only navigation", async ({ page, request }) => {
  const calls: string[] = [];
  page.on("request", outgoing => {
    if (new URL(outgoing.url()).pathname.startsWith("/api/")) calls.push(outgoing.url());
  });
  for (const viewport of [{ width: 768, height: 1024 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.getByRole("main").getByRole("link", { name: "Try Live Demo" })).toBeVisible();
    await expect(page.getByText(/without accounts, cloud sync, live collaboration or hosted AI/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
  }
  await page.getByRole("main").getByRole("link", { name: "Try Live Demo" }).click();
  for (const viewport of [{ width: 390, height: 844 }, { width: 1100, height: 700 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    for (const name of ["Save all", "Run", "Reset Workspace", "Export ZIP"]) {
      await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "Full application on GitHub" })).toHaveAttribute("href", "https://github.com/kunalpehere/LiveIDE");
    await expect(page.getByText(/Use a current desktop Chromium browser/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
  }
  expect(calls).toEqual([]);
  expect((await request.get("/api/auth/session")).status()).toBe(404);
});
