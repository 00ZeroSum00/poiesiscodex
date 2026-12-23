import { expect, test } from "@playwright/test";
import { E2E_OWNER } from "./env.ts";
import { collectConsoleErrors, expectAccessible, issueSetupToken } from "./helpers.ts";

// One-time owner bootstrap through the real UI (FND-005), against a fresh database.
test("first run: no default account, owner created with a one-time token", async ({ page }) => {
  const errors = collectConsoleErrors(page);

  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Finish setting up" })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("link", { name: "Create the owner account" }).click();
  await expect(page.getByRole("heading", { name: "Create the owner account" })).toBeVisible();
  await expectAccessible(page);

  // A made-up token is rejected.
  await page.getByLabel("Setup token").fill("x".repeat(43));
  await page.getByLabel("Your name").fill(E2E_OWNER.name);
  await page.getByLabel("Email").fill(E2E_OWNER.email);
  await page.getByLabel("Password", { exact: true }).fill(E2E_OWNER.password);
  await page.getByLabel("Confirm password").fill(E2E_OWNER.password);
  await page.getByRole("button", { name: "Create owner account" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("not valid or has expired");

  // Mismatched confirmation is caught before submitting.
  await page.getByLabel("Setup token").fill(issueSetupToken());
  await page.getByLabel("Confirm password").fill("something else entirely");
  await page.getByRole("button", { name: "Create owner account" }).click();
  await expect(page.getByText("Passwords don't match.")).toBeVisible();

  await page.getByLabel("Confirm password").fill(E2E_OWNER.password);
  await page.getByRole("button", { name: "Create owner account" }).click();

  await expect(page).toHaveURL(/\/$/);
  // First visit: an onboarding empty state that offers the first steps.
  await expect(page.getByRole("heading", { name: "Welcome to your library" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create your first novel" })).toBeVisible();
  await expectAccessible(page);

  // Setup cannot be repeated.
  await page.goto("/setup");
  await expect(page.getByRole("heading", { name: "Setup is complete" })).toBeVisible();

  expect(errors).toEqual([]);
});
