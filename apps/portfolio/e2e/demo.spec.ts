import { expect, test, type Page } from "@playwright/test";
import type * as Monaco from "monaco-editor";

async function editor(page: Page) {
  await expect(page.locator(".monaco-editor").first()).toBeVisible();
  return page.evaluateHandle(async () => {
    const browser = window as unknown as {
      require: (modules: string[], callback: (monaco: typeof Monaco) => void) => void;
    };
    const monaco = await new Promise<typeof Monaco>(resolve => browser.require(["vs/editor/editor.main"], resolve));
    return monaco.editor.getEditors()[0];
  });
}

test("portfolio navigation, project mutations and isolation without Run", async ({ page, request }) => {
  const requests: URL[] = [];
  page.on("request", outgoing => requests.push(new URL(outgoing.url())));
  const landing = await page.goto("/");
  expect(landing?.headers()["cross-origin-opener-policy"]).toBe("same-origin");
  expect(landing?.headers()["cross-origin-embedder-policy"]).toBe("require-corp");
  expect(landing?.headers()["content-security-policy"]).toMatch(/script-src 'self' 'nonce-/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ship code together, directly from your browser.");
  await page.getByRole("main").getByRole("link", { name: "Try Live Demo" }).click();
  await expect(page).toHaveURL(/\/demo$/);
  await expect(page.getByRole("heading", { name: "React TypeScript demo" })).toBeVisible();
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
  const monaco = await editor(page);
  await expect.poll(() => monaco.evaluate(instance => instance.getModel()?.uri.path)).toMatch(/\/src\/App\.tsx$/);
  await expect.poll(() => monaco.evaluate(instance => instance.getModel()?.getValue())).toContain("Welcome to React TypeScript Starter");
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  await expect(page.getByTitle("WebContainer Preview")).toHaveCount(0);

  await page.getByRole("button", { name: "Explorer actions" }).click();
  await page.getByRole("menuitem", { name: "New Folder" }).click();
  await page.getByLabel("Folder Name").fill("notes");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "Actions for notes" }).click();
  await page.getByRole("menuitem", { name: "New File" }).click();
  await page.getByLabel("Filename", { exact: true }).fill("draft.txt");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => monaco.evaluate(instance => instance.getModel()?.uri.path)).toMatch(/\/notes\/draft\.txt$/);
  await monaco.evaluate(instance => instance.executeEdits("portfolio-test", [{
    range: instance.getModel()!.getFullModelRange(), text: "Portfolio draft",
  }]));
  await page.getByRole("button", { name: "Save all" }).click();
  await expect(page.getByRole("button", { name: "Save all" })).toBeDisabled();
  await page.getByRole("button", { name: "Actions for draft.txt" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByLabel("Filename", { exact: true }).fill("example.txt");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByRole("button", { name: "Actions for notes" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByLabel("Folder Name").fill("examples");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect.poll(() => monaco.evaluate(instance => instance.getModel()?.uri.path)).toMatch(/\/examples\/example\.txt$/);
  await expect.poll(() => monaco.evaluate(instance => instance.getModel()?.getValue())).toBe("Portfolio draft");
  await page.getByRole("tab", { name: "App.tsx" }).click();
  await page.getByRole("tab", { name: "example.txt" }).click();
  await expect.poll(() => monaco.evaluate(instance => instance.getModel()?.getValue())).toBe("Portfolio draft");
  await page.getByRole("button", { name: "Actions for example.txt" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("tab", { name: "example.txt" })).toHaveCount(0);
  await page.getByRole("button", { name: "Actions for examples" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("button", { name: "Actions for examples" })).toHaveCount(0);

  expect(requests.filter(url => url.pathname.startsWith("/api/") || /stackblitz|webcontainer/.test(url.hostname))).toEqual([]);
  for (const path of ["/dashboard", "/auth/sign-in", "/playground/private", "/api/auth/session", "/api/template/private", "/api/collaboration/token"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status()).toBe(404);
  }
  expect((await request.get("/monaco/vs/loader.js")).ok()).toBe(true);
  expect((await request.get("/monaco/vs/base/worker/workerMain.js")).ok()).toBe(true);
  expect((await request.get("/monaco/react-19-types.json")).ok()).toBe(true);
});

test("unsupported runtime leaves Monaco usable without contacting a backend", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "crossOriginIsolated", { value: false }));
  const apiRequests: string[] = [];
  page.on("request", outgoing => {
    const path = new URL(outgoing.url()).pathname;
    if (path.startsWith("/api/")) apiRequests.push(path);
  });
  await page.goto("/demo");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Browser runtime unavailable" })).toContainText("cross-origin isolation");
  await editor(page);
  expect(apiRequests).toEqual([]);
});

test("explicit Run starts a real runtime and edits update the embedded preview", { tag: "@live-runtime" }, async ({ page }, testInfo) => {
  test.setTimeout(330_000);
  const failures: string[] = [];
  const localApiRequests: string[] = [];
  const policyViolations: string[] = [];
  page.on("console", message => {
    if (message.type() === "error" && message.text().includes("Content Security Policy")) {
      policyViolations.push(message.text().replace(/https?:\/\/[^\s'"]+/g, url => URL.canParse(url) ? new URL(url).origin : "[URL]"));
    }
  });
  page.on("requestfailed", request => {
    const url = new URL(request.url());
    failures.push(`${url.origin} ${request.failure()?.errorText}`);
  });
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.hostname === "localhost" && url.pathname.startsWith("/api/")) localApiRequests.push(url.pathname);
  });
  try {
    await page.goto("/demo");
    const monaco = await editor(page);
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.locator("[data-runtime-run]").first()).toBeVisible();
    const preview = page.frameLocator('iframe[title="WebContainer Preview"]');
    const runtimeError = page.getByRole("alert").filter({ hasText: /Runtime error|Browser runtime unavailable/ });
    const starterHeading = preview.getByRole("heading", { name: "Welcome to React TypeScript Starter" });
    await expect.poll(async () => {
      if (await runtimeError.isVisible()) return "failed";
      return await starterHeading.isVisible() ? "ready" : "starting";
    }, { timeout: 250_000 }).not.toBe("starting");
    if (await runtimeError.isVisible()) throw new Error(await runtimeError.innerText());
    await expect(starterHeading).toBeVisible();
    await expect(page.locator(".xterm-rows")).toContainText(/VITE|ready/i);
    await monaco.evaluate(instance => {
      const model = instance.getModel()!;
      instance.executeEdits("portfolio-preview", [{
        range: model.getFullModelRange(),
        text: model.getValue().replace("Welcome to React TypeScript Starter", "LiveIDE interactive preview"),
      }]);
    });
    await expect(preview.getByRole("heading", { name: "LiveIDE interactive preview" })).toBeVisible();
    const run = await page.locator("[data-runtime-run]").getAttribute("data-runtime-run");
    expect(run).not.toBeNull();
    await page.getByRole("button", { name: "Save all" }).click();
    await expect(page.getByText("Project saved in this browser.", { exact: true })).toBeVisible();
    await expect(page.locator("[data-runtime-run]")).toHaveAttribute("data-runtime-run", run!);
    await page.getByRole("button", { name: "Reset Workspace", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await expect(preview.getByRole("heading", { name: "LiveIDE interactive preview" })).toBeVisible();
    await expect(page.locator("[data-runtime-run]")).toHaveAttribute("data-runtime-run", run!);
    await page.getByRole("button", { name: "Reset Workspace", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Reset workspace" }).click();
    await expect(page.getByText("Workspace reset to the React starter.")).toBeVisible();
    await expect(page.locator("[data-runtime-run]")).toHaveCount(0);
    await expect(page.getByTitle("WebContainer Preview")).toHaveCount(0);
    await expect(page.locator(".xterm")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
    await page.getByRole("link", { name: "LiveIDE", exact: true }).click();
    await expect(page.getByTitle("WebContainer Preview")).toHaveCount(0);
    await page.getByRole("main").getByRole("link", { name: "Try Live Demo" }).click();
    await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
    await expect(page.locator("[data-runtime-run]")).toHaveCount(0);
    expect(localApiRequests).toEqual([]);
  } finally {
    await testInfo.attach("runtime-evidence", {
      body: JSON.stringify({
        failedRequests: [...new Set(failures)],
        policyViolations: [...new Set(policyViolations)],
        runtimeText: await page.getByRole("region", { name: "Preview and terminal" }).innerText({ timeout: 2000 }).catch(() => ""),
      }, null, 2),
      contentType: "application/json",
    });
  }
});
