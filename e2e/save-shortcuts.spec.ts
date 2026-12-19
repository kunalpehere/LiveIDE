import { expect, test, type Page } from "@playwright/test";
import type * as Monaco from "monaco-editor";

async function openWorkspace(page: Page) {
  // Exercise persistence without depending on a running WebContainer.
  await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
  await page.goto("/auth/sign-in");
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 20_000 });
  await page.goto("/playground/mock-playground-1");
  await expect(page.getByRole("button", { name: "App.tsx", exact: true })).toBeVisible({ timeout: 20_000 });
}

async function editFile(page: Page, file: string, marker: string) {
  await page.getByRole("button", { name: file, exact: true }).click();
  await expect(page.locator(".monaco-editor").first()).toBeVisible();
  await page.evaluate(async ({ file, marker }) => {
    const browser = window as unknown as {
      require: (modules: string[], callback: (monaco: typeof Monaco) => void) => void;
    };
    const monaco = await new Promise<typeof Monaco>(resolve => browser.require(["vs/editor/editor.main"], resolve));
    const editor = monaco.editor.getEditors()[0];
    const model = editor.getModel();
    if (!model?.uri.path.endsWith(file)) throw new Error(`Expected Monaco to open ${file}`);
    const line = model.getLineCount();
    const column = model.getLineMaxColumn(line);
    editor.executeEdits("save-shortcut-test", [{
      range: new monaco.Range(line, column, line, column),
      text: `\n/* ${marker} */`,
    }]);
    editor.focus();
  }, { file, marker });
}

test("Ctrl+S saves one file and Ctrl+Shift+S saves all dirty files from the workspace", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "Win32" }));
  await openWorkspace(page);

  const writes: string[] = [];
  let holdSave: Promise<void> | undefined;
  let rejectSave = false;
  await page.route("**/playground/mock-playground-1", async route => {
    const request = route.request();
    const body = request.postData();
    if (request.method() === "POST" && request.headers()["next-action"] && body?.includes('"folderName"')) {
      writes.push(body);
      if (holdSave) await holdSave;
      if (rejectSave) return route.abort();
    }
    await route.continue();
  });

  const save = page.getByRole("button", { name: "Save", exact: true });
  const saveAll = page.getByRole("button", { name: "Save all", exact: true });
  const toast = page.locator("[data-sonner-toast]");

  await editFile(page, "App.tsx", "shortcut-tsx-first");
  await editFile(page, "App.css", "shortcut-css-first");
  await expect(save).toBeEnabled();
  await page.keyboard.press("Control+s");
  await expect(save).toBeDisabled();
  await expect(saveAll).toBeEnabled();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toContain("shortcut-css-first");
  expect(writes[0]).not.toContain("shortcut-tsx-first");

  await editFile(page, "App.css", "shortcut-css-second");
  await page.keyboard.press("Control+Shift+S");
  await expect(saveAll).toBeDisabled();
  await expect(toast.getByText("Saved 2 files", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(3);
  expect(writes[1]).toContain("shortcut-tsx-first");
  expect(writes[1]).not.toContain("shortcut-css-second");
  expect(writes[2]).toContain("shortcut-css-second");

  const toolbar = page.getByRole("button", { name: "Workspace settings" });
  await toolbar.focus();
  await page.keyboard.press("Control+Shift+S");
  await expect(toast.getByText("No unsaved changes", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(3);

  await editFile(page, "App.tsx", "shortcut-notes-boundary");
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  const closeNotes = page.getByRole("button", { name: "Close notes" });
  await closeNotes.focus();
  await page.keyboard.press("Control+s");
  await page.keyboard.press("Control+Shift+S");
  await expect(save).toBeEnabled();
  expect(writes).toHaveLength(3);
  await closeNotes.click();

  rejectSave = true;
  await toolbar.focus();
  await page.keyboard.press("Control+Shift+S");
  await expect(toast.getByText("Failed to save some files", { exact: true })).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(saveAll).toBeEnabled();
  expect(writes).toHaveLength(4);
  rejectSave = false;

  const pending = Promise.withResolvers<void>();
  holdSave = pending.promise;
  try {
    await page.keyboard.press("Control+Shift+S");
    await expect.poll(() => writes.length).toBe(5);
    await editFile(page, "App.tsx", "shortcut-newer-draft");
  } finally {
    holdSave = undefined;
    pending.resolve();
  }
  await expect(toast.getByText("Saved 1 file", { exact: true })).toBeVisible();
  expect(writes[4]).not.toContain("shortcut-newer-draft");
  await expect(save).toBeEnabled();
  await expect(saveAll).toBeEnabled();

  await saveAll.focus();
  await page.keyboard.press("Control+Shift+S");
  await expect(saveAll).toBeDisabled();
  expect(writes).toHaveLength(6);
  expect(writes[5]).toContain("shortcut-newer-draft");
});

test("macOS routes Meta shortcuts through the same save handlers", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
  await openWorkspace(page);
  await editFile(page, "App.tsx", "meta-shortcut-tsx");
  await editFile(page, "App.css", "meta-shortcut-css");

  const save = page.getByRole("button", { name: "Save", exact: true });
  const saveAll = page.getByRole("button", { name: "Save all", exact: true });
  await page.keyboard.press("Meta+s");
  await expect(save).toBeDisabled();
  await expect(saveAll).toBeEnabled();
  await page.keyboard.press("Meta+Shift+S");
  await expect(saveAll).toBeDisabled();
});
