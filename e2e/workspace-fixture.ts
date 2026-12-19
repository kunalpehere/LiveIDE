import { randomUUID } from "node:crypto";
import { expect, type Browser, type Page } from "@playwright/test";
import { encode } from "next-auth/jwt";

export async function signInGuest(page: Page) {
  await page.goto("/auth/sign-in");
  const submission = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/auth/sign-in" && response.request().method() === "POST");
  await page.getByRole("button", { name: "Continue as guest", exact: true }).click();
  const response = await submission;
  expect(response.ok() || response.status() === 303).toBe(true);
  await expect(page).toHaveURL(/\/dashboard$/);
  const session = await page.request.get("/api/auth/session");
  expect(session.ok()).toBe(true);
  expect(await session.json()).toMatchObject({ user: { id: "mock-user-1", email: "developer@localhost" } });
}

export async function createReactProject(page: Page, label: string) {
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  await page.getByRole("radio", { name: "React", exact: true }).press("Space");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const title = `${label} ${randomUUID()}`;
  await page.getByRole("textbox", { name: "Project Name" }).fill(title);
  const created = page.waitForResponse(response => {
    const request = response.request();
    return request.method() === "POST" && new URL(request.url()).pathname === "/dashboard" &&
      Boolean(request.headers()["next-action"]) && Boolean(request.postData()?.includes(title));
  });
  await page.getByRole("button", { name: "Create Project", exact: true }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const body = await response.text();
  const result = body.split("\n").find(line => /^[a-f\d]+:\{"success":true,"data":\{/.test(line));
  expect(result, "Project creation must acknowledge the persisted fixture").toBeDefined();
  const { data } = JSON.parse(result!.slice(result!.indexOf(":") + 1));
  expect(data).toMatchObject({ title, template: "REACT", id: expect.any(String) });
  // Let the creation form finish its navigation rather than starting a second load.
  await expect(page).toHaveURL(new URL(`/playground/${encodeURIComponent(data.id)}`, response.url()).href);
  await expect(page.locator('[data-slot="badge"]').filter({ hasText: /^Owner$/ })).toBeVisible();
  return data.id as string;
}

export const collaborator = { id: "mock-user-2", name: "Project Collaborator", email: "collaborator@example.com" };

export async function collaboratorContext(browser: Browser, origin: string) {
  const name = "authjs.session-token";
  const value = await encode({ secret: "playwright-local-only-secret", salt: name,
    token: { sub: collaborator.id, name: collaborator.name, email: collaborator.email, role: "USER" } });
  const context = await browser.newContext();
  await context.addInitScript(() => Object.defineProperty(globalThis, "crossOriginIsolated", { value: false }));
  await context.addCookies([{ name, value, url: origin, httpOnly: true, sameSite: "Lax" }]);
  const session = await context.request.get(new URL("/api/auth/session", origin).href);
  expect(session.ok()).toBe(true);
  expect((await session.json()).user).toMatchObject(collaborator);
  return context;
}

export async function expectWorkspaceRole(page: Page, projectUrl: string, role: "EDITOR" | "VIEWER" | null) {
  const id = new URL(projectUrl).pathname.split("/").at(-1)!;
  const response = await page.request.get(new URL(`/api/playground/${id}/permission`, projectUrl).href);
  expect(response.status()).toBe(role ? 200 : 404);
  expect(await response.json()).toEqual(role ? { role } : { code: "ACCESS_UNAVAILABLE" });
}

export async function confirmViewerRole(page: Page) {
  const share = page.getByRole("dialog", { name: "Share playground" });
  await share.getByRole("combobox", { name: `Role for ${collaborator.email}`, exact: true }).click();
  await page.getByRole("option", { name: "Viewer", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Confirm role change" });
  await confirmation.getByRole("button", { name: "Confirm role change", exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(share.getByRole("combobox", { name: `Role for ${collaborator.email}`, exact: true })).toHaveText("Viewer");
}

export async function confirmCollaboratorRemoval(page: Page) {
  const share = page.getByRole("dialog", { name: "Share playground" });
  const member = share.getByText(collaborator.name, { exact: true });
  await expect(member).toBeVisible();
  await share.getByRole("button", { name: `Remove ${collaborator.email}`, exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Remove collaborator?" });
  await expect(confirmation.getByText(collaborator.name, { exact: true })).toBeVisible();
  await confirmation.getByRole("button", { name: "Remove collaborator", exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(member).toHaveCount(0);
}
