import { expect, test } from "@playwright/test";

const hero = "Ship code together, directly from your browser.";

test("visitors can explore the home page while protected endpoints deny access", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: hero })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/auth/sign-in");
  await expect(page.getByRole("button", { name: "Account menu" })).toHaveCount(0);
  await page.getByRole("link", { name: "Explore capabilities" }).click();
  await expect(page).toHaveURL(/\/#capabilities$/);
  await page.getByRole("main").getByRole("link", { name: "Get started" }).click();
  await expect(page).toHaveURL(/\/auth\/sign-in$/);

  for (const path of ["/dashboard", "/playground/mock-playground-1"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/auth\/sign-in$/);
  }

  const proxyProtected = await page.request.post("/api/collaboration/token", { maxRedirects: 0 });
  expect(proxyProtected.status()).toBe(307);
  expect(proxyProtected.headers().location).toMatch(/\/auth\/sign-in$/);
  const handlerProtected = await page.request.get("/api/collaboration/snapshot");
  expect(handlerProtected.status()).toBe(401);
});

test("signed-in users can open the dashboard and sign out to the public home page", async ({ page }) => {
  const hydrationErrors: string[] = [];
  page.on("pageerror", error => {
    if (/hydrat/i.test(error.message)) hydrationErrors.push(error.message);
  });
  page.on("console", message => {
    if (message.type() === "error" && /hydrat|did not match/i.test(message.text())) {
      hydrationErrors.push(message.text());
    }
  });

  await page.goto("/auth/sign-in?returnTo=https%3A%2F%2Fexample.invalid");
  await page.getByRole("button", { name: "Continue as guest" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();

  await page.goto("/auth/sign-in");
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: hero })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Get started" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open workspace" })).toHaveAttribute("href", "/dashboard");
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto("/");
  const account = page.getByRole("button", { name: "Account menu" });
  await account.focus();
  await account.press("Enter");
  const signOut = page.getByRole("menuitem", { name: "Sign out" });
  await expect(signOut).toBeVisible();
  await signOut.press("Enter");
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
  await expect(account).toHaveCount(0);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/auth\/sign-in$/);
  expect(hydrationErrors).toEqual([]);
});
