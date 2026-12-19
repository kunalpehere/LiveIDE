import { expect, test } from "@playwright/test";
import { collaboratorContext, confirmViewerRole, createReactProject, expectWorkspaceRole, signInGuest } from "./workspace-fixture";

test("shared runtime presence survives panel changes, resets controls offline and enforces viewers", async ({ page, browser }, info) => {
  test.skip(info.project.name !== "collaboration-chromium", "Requires authenticated collaboration service");
  test.setTimeout(180_000);
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.stack ?? error.message));
  await page.addInitScript(() => Object.defineProperty(globalThis, "crossOriginIsolated", { value: false }));
  await signInGuest(page);
  const projectId = await createReactProject(page, "Shared runtime");
  const projectUrl = page.url();
  await expect(page.getByRole("button", { name: "Share", exact: true })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("textbox", { name: "Collaborator email" }).fill("collaborator@example.com");
  await page.getByRole("button", { name: "Add member", exact: true }).click();
  await expect(page.getByText("Project Collaborator", { exact: true })).toBeVisible(); await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Shared runtime", exact: true }).click();
  await expect(page.getByText("Runtime sharing: connected", { exact: true })).toBeVisible();
  const controls = page.getByRole("checkbox", { name: "Allow editors to control my runtime" });
  await expect(controls).not.toBeChecked();
  const context = await collaboratorContext(browser, new URL(projectUrl).origin);
  const peer = await context.newPage(); peer.on("pageerror", error => errors.push(error.stack ?? error.message));
  try {
    await peer.goto(projectUrl);
    await expectWorkspaceRole(peer, projectUrl, "EDITOR");
    await peer.getByRole("button", { name: "Shared runtime", exact: true }).click();
    await expect(peer.getByText("Runtime sharing: connected", { exact: true })).toBeVisible();
    await expect(peer.getByText("Runtime sharing disconnected. Remote controls are disabled.", { exact: true })).toHaveCount(0);
    const hostRuntime = peer.getByRole("region", { name: "Runtime hosted by Local Developer", exact: true });
    await expect(hostRuntime.getByText("Process: unsupported · Preview: not ready", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Runtime hosted by Project Collaborator", exact: true })).toBeVisible();
    await expect(hostRuntime.getByText("Remote controls disabled", { exact: true })).toBeVisible();
    // Opt-in belongs to the current connection and clears if that connection drops.
    await controls.check();
    await expect(controls).toBeChecked();
    await expect(hostRuntime.getByText("Remote controls enabled by host", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Shared runtimes", exact: true })).toHaveCount(0);
    await expect(page.getByText("Notes: connected", { exact: true })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Project notes", exact: true }).locator(".monaco-editor")).toBeVisible();
    await expect(hostRuntime.getByText("Remote controls enabled by host", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Shared runtime", exact: true }).click();
    await page.context().setOffline(true); await expect(page.getByText("Runtime sharing: offline", { exact: true })).toBeVisible();
    await page.context().setOffline(false); await expect(page.getByText("Runtime sharing: connected", { exact: true })).toBeVisible();
    await expect(controls).not.toBeChecked(); await expect(hostRuntime.getByText("Remote controls disabled", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close shared runtimes", exact: true }).click();
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await confirmViewerRole(page);
    await page.keyboard.press("Escape");
    await expectWorkspaceRole(peer, projectUrl, "VIEWER");
    await expect(peer.getByText("Runtime sharing: connected", { exact: true })).toBeVisible();
    await expect(peer.getByRole("checkbox", { name: "Allow editors to control my runtime" })).toHaveCount(0);
    await expect(peer.getByRole("button", { name: /Request (start|stop|restart)/ })).toHaveCount(0);
    await expect(peer.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
    expect((await peer.request.post("/api/collaboration/runtime-control", { data: { action: "request", playgroundId: projectId, targetUserId: "mock-user-1", targetClientId: 1, targetNonce: "a0472283-f0b9-42f3-9126-13885873facf", revision: 1, operation: "stop" } })).status()).toBe(403);
    await info.attach("shared-runtime-viewer", { body: await peer.screenshot(), contentType: "image/png" });
    expect(errors).toEqual([]);
  } finally { await page.context().setOffline(false); await context.close(); }
});
