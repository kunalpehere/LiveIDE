import { expect, test, type Page } from "@playwright/test";
import type * as Monaco from "monaco-editor";

async function createFile(page: Page, filename: string) {
  await page.getByRole("menuitem", { name: "New File", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create New File" });
  await dialog.getByLabel("Filename", { exact: true }).fill(filename);
  await expect(dialog.getByLabel("Extension (optional)", { exact: true })).toHaveValue("");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText(`Created file: ${filename}`, { exact: true }).last()).toBeVisible();
}

async function editorModel(page: Page, path: string, content?: string) {
  await expect(page.locator(".monaco-editor").first()).toBeVisible();
  const handle = await page.waitForFunction(expected => {
    const { monaco } = window as unknown as { monaco?: typeof Monaco };
    const editor = monaco?.editor.getEditors()[0];
    return editor?.getModel()?.uri.path === expected ? editor : null;
  }, `/mock-playground-1/${path}`);
  try {
    return await handle.evaluate((editor, content) => {
      const model = editor!.getModel()!;
      if (content !== undefined) {
        editor!.executeEdits("filename-path-test", [{ range: model.getFullModelRange(), text: content }]);
        editor!.focus();
      }
      return { language: model.getLanguageId(), content: model.getValue() };
    }, content);
  } finally {
    await handle.dispose();
  }
}

test("exact nested filenames stay isolated through rename, Save All, and reload", async ({ page }) => {
  test.slow(); // The project route can compile on first open and on reload in development.
  await page.addInitScript(() => {
    Object.defineProperty(window, "crossOriginIsolated", { value: false });
    Object.defineProperty(navigator, "platform", { value: "Win32" });
  });
  await page.goto("/auth/sign-in");
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 20_000 });
  await page.goto("/playground/mock-playground-1");

  const files = page.locator('[data-sidebar="sidebar"]');
  const src = files.getByRole("button", { name: "src", exact: true });
  await expect(src).toBeVisible({ timeout: 20_000 });
  const srcFiles = src.locator("..").locator("..");

  await files.locator('button[data-sidebar="group-action"]').click();
  await createFile(page, "Dockerfile");
  const rootFile = files.getByRole("button", { name: "Dockerfile", exact: true }).first();
  await rootFile.click();
  expect((await editorModel(page, "Dockerfile", "root Dockerfile draft")).language).toBe("plaintext");

  await src.locator("..").getByRole("button").last().click();
  await createFile(page, "Dockerfile");
  const nestedFile = srcFiles.getByRole("button", { name: "Dockerfile", exact: true });
  await nestedFile.click();
  expect((await editorModel(page, "src/Dockerfile", "nested Dockerfile draft")).language).toBe("plaintext");
  await page.keyboard.press("Control+Shift+S");
  await expect(page.getByRole("button", { name: "Save all", exact: true })).toBeDisabled();
  await expect(page.getByText("Saved 2 file(s)", { exact: true })).toBeVisible();

  await nestedFile.locator("..").getByRole("button").last().click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "Rename File" });
  await expect(rename.getByLabel("Filename")).toHaveValue("Dockerfile");
  await rename.getByLabel("Filename").fill(".gitignore");
  await rename.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(page.getByText("Renamed file to: .gitignore", { exact: true })).toBeVisible();
  expect(await editorModel(page, "src/.gitignore")).toEqual({ language: "plaintext", content: "nested Dockerfile draft" });

  await page.reload();
  await expect(rootFile).toBeVisible({ timeout: 20_000 });
  await rootFile.click();
  expect(await editorModel(page, "Dockerfile")).toEqual({ language: "plaintext", content: "root Dockerfile draft" });
  await srcFiles.getByRole("button", { name: ".gitignore", exact: true }).click();
  expect(await editorModel(page, "src/.gitignore")).toEqual({ language: "plaintext", content: "nested Dockerfile draft" });
});
