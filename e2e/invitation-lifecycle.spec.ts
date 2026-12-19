import { expect, test, type Page } from "@playwright/test";
import type * as Monaco from "monaco-editor";
import { collaborator, collaboratorContext, confirmCollaboratorRemoval, createReactProject, expectWorkspaceRole, signInGuest } from "./workspace-fixture";

async function sourceEditor(page: Page, id: string) {
  await page.getByRole("button", { name: "App.tsx", exact: true }).click();
  const editorPath = "/" + id + "/src/App.tsx";
  return page.waitForFunction(path => {
    const { monaco } = window as unknown as { monaco?: typeof Monaco };
    if (!monaco) return null;
    const editor = monaco.editor.getEditors().find(candidate =>
      candidate.getModel()?.uri.path === path && candidate.getDomNode()?.isConnected);
    return editor ? { editor, readOnly: editor.getOption(monaco.editor.EditorOption.readOnly) } : null;
  }, editorPath);
}

for (const role of ["VIEWER", "EDITOR"] as const) {
  test("owner grants " + role + " via a one-use invitation and can revoke access", async ({ page, browser }, info) => {
    test.skip(info.project.name !== "chromium", "Uses the development database fixture");
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => Object.defineProperty(globalThis, "crossOriginIsolated", { value: false }));
    await signInGuest(page);
    const projectId = await createReactProject(page, role + " invitation");
    const projectUrl = page.url();
    const context = await collaboratorContext(browser, new URL(projectUrl).origin);
    const recipient = await context.newPage();
    recipient.on("pageerror", error => errors.push(error.message));
    try {
      await expectWorkspaceRole(recipient, projectUrl, null);
      const shareButton = page.getByRole("button", { name: "Share", exact: true });
      await shareButton.click();
      const share = page.getByRole("dialog", { name: "Share playground" });
      await share.getByRole("combobox", { name: "Invitation role" }).selectOption(role);
      await share.getByRole("combobox", { name: "Invitation expiry" }).selectOption("1");
      await share.getByRole("button", { name: "Create invitation", exact: true }).click();
      const field = share.getByRole("textbox", { name: "Invitation link", exact: true });
      await expect(field).toHaveValue(/\/invitations\/[A-Za-z0-9_-]{43}$/);
      const link = await field.inputValue();
      await recipient.goto(link);
      await expect(recipient.getByRole("button", { name: "Accept invitation", exact: true })).toBeVisible();
      await expectWorkspaceRole(recipient, projectUrl, null);
      await recipient.getByRole("button", { name: "Accept invitation", exact: true }).click();
      await expect(recipient).toHaveURL(projectUrl);
      await expectWorkspaceRole(recipient, projectUrl, role);
      await expect(recipient.locator('[data-slot="badge"]').filter({ hasText: role === "VIEWER" ? /^Viewer$/ : /^Editor$/ })).toBeVisible();

      const source = await sourceEditor(recipient, projectId);
      try {
        expect(await source.evaluate(value => value!.readOnly)).toBe(role === "VIEWER");
        if (role === "VIEWER") {
          const readSource = () => source.evaluate(value => value!.editor.getModel()!.getValue());
          const baseline = await readSource();
          await source.evaluate(value => { value!.editor.focus(); value!.editor.setPosition({ lineNumber: 1, column: 1 }); });
          await recipient.keyboard.press("x");
          expect(await readSource()).toBe(baseline);
          await expect(recipient.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
          await expect(recipient.getByRole("button", { name: "Save all", exact: true })).toBeDisabled();

          // Compare the actual save action response for the owner and the Viewer on this mock project.
          await page.keyboard.press("Escape");
          const ownerSource = await sourceEditor(page, projectId);
          try {
            await ownerSource.evaluate(value => {
              value!.editor.focus();
              value!.editor.setPosition({ lineNumber: 1, column: 1 });
            });
            await page.keyboard.type("// owner fixture");
            await page.keyboard.press("Enter");
            const response = page.waitForResponse(response => {
              const request = response.request();
              return request.url() === projectUrl && request.method() === "POST" &&
                Boolean(request.headers()["next-action"]) && Boolean(request.postData()?.includes("// owner fixture"));
            });
            await page.getByRole("button", { name: "Save", exact: true }).click();
            const ownerSave = await response;
            expect(await ownerSave.text()).toContain('"success":true');
            const request = ownerSave.request();
            const headers = request.headers();
            const denied = await context.request.post(projectUrl, {
              headers: { "next-action": headers["next-action"], "content-type": headers["content-type"], origin: new URL(projectUrl).origin },
              data: request.postDataBuffer()!,
            });
            expect(await denied.text()).toContain('"code":"FORBIDDEN"');
          } finally { await ownerSource.dispose(); }
        } else {
          await page.keyboard.press("Escape");
        }
      } finally { await source.dispose(); }

      await recipient.getByRole("button", { name: "Share", exact: true }).click();
      await expect(recipient.getByRole("button", { name: "Create invitation", exact: true })).toHaveCount(0);
      await recipient.keyboard.press("Escape");
      await recipient.goto(link);
      await expect(recipient.getByRole("status").filter({ hasText: "This invitation is used" })).toBeVisible();
      await expect(recipient.getByRole("button", { name: "Accept invitation", exact: true })).toHaveCount(0);

      await shareButton.click();
      await expect(share.getByText(collaborator.name, { exact: true })).toBeVisible();
      const invitations = share.getByRole("region", { name: "Invitation links" });
      await expect(invitations.getByText(/· used/)).toBeVisible();
      await confirmCollaboratorRemoval(page);
      await expectWorkspaceRole(recipient, projectUrl, null);
      await recipient.goto(projectUrl);
      await expect(recipient.getByRole("heading", { name: "Workspace unavailable" })).toBeVisible();

      await share.getByRole("button", { name: "Create invitation", exact: true }).click();
      await expect(field).toHaveValue(/\/invitations\//);
      const revokedLink = await field.inputValue();
      await invitations.getByRole("button", { name: /^Revoke / }).click();
      await expect(field).toHaveCount(0);
      await expect(invitations.getByText(/· revoked/)).toBeVisible();
      await recipient.goto(revokedLink);
      await expect(recipient.getByRole("status").filter({ hasText: "This invitation is revoked" })).toBeVisible();
      await expect(recipient.getByRole("button", { name: "Accept invitation", exact: true })).toHaveCount(0);
      await info.attach("invitation-management", { body: await page.screenshot(), contentType: "image/png" });
      expect(errors).toEqual([]);
    } finally { await context.close(); }
  });
}

test("anonymous invitation visitor signs in and returns to the invitation", async ({ page }) => {
  const path = "/invitations/" + "a".repeat(43);
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Project invitation", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Sign in to continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue as guest", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(path + "$"));
  await expect(page.getByRole("status").filter({ hasText: "Invitation not found" })).toBeVisible();
});
