import { expect, test } from "@playwright/test";
import { E2E_OWNER } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  issueResetLink,
  signInThroughForm,
} from "./helpers.ts";

// "Sign out everywhere" ends every browser's session (FND-006), behind a confirmation (UI-012).
test("sign out everywhere ends sessions in other browsers", async ({ browser }) => {
  const first = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.18.9.1" } });
  const second = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": "198.18.9.2" },
  });
  const a = await first.newPage();
  const b = await second.newPage();

  await signInThroughForm(a);
  await expect(a).toHaveURL(/\/$/);
  await signInThroughForm(b);
  await expect(b).toHaveURL(/\/$/);

  await a.goto("/settings");
  await a.getByRole("tab", { name: "Password and sessions" }).click();
  // Both browsers are listed (the owner-setup browser may still be signed in too).
  await expect.poll(() => a.getByRole("listitem").count()).toBeGreaterThanOrEqual(2);

  await a.getByRole("button", { name: "Sign out everywhere" }).click();
  const dialog = a.getByRole("dialog", { name: "Sign out of every browser?" });
  await expect(dialog).toBeVisible();
  // Cancel first: nothing happens.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await b.reload();
  await expect(b).toHaveURL(/\/$/);

  await a.getByRole("button", { name: "Sign out everywhere" }).click();
  await a.getByRole("dialog").getByRole("button", { name: "Sign out everywhere" }).click();
  await expect(a).toHaveURL(/\/sign-in$/);

  await b.reload();
  await expect(b).toHaveURL(/\/sign-in$/);

  await first.close();
  await second.close();
});

// Changing the password in Settings, then losing it and setting a new one with a link from
// the command (P18-02, ADR-142). Ends with the original password again.
test("the password can be changed in Settings and reset from this computer", async ({
  browser,
}) => {
  const changed = "a changed e2e passphrase";
  const first = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.18.9.3" } });
  const second = await browser.newContext({
    viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { "x-forwarded-for": "198.18.9.4" },
  });
  const a = await first.newPage();
  const b = await second.newPage();
  const errors = collectConsoleErrors(b);
  await signInThroughForm(a);
  await expect(a).toHaveURL(/\/$/);
  await signInThroughForm(b);
  await expect(b).toHaveURL(/\/$/);

  await a.goto("/settings");
  await a.getByRole("tab", { name: "Password and sessions" }).click();
  await expectAccessible(a);
  const fill = async (current: string, next: string, confirm = next) => {
    await a.getByLabel("Current password").fill(current);
    await a.getByLabel("New password", { exact: true }).fill(next);
    await a.getByLabel("Confirm new password").fill(confirm);
    await a.getByRole("button", { name: "Change password" }).click();
  };
  await fill(E2E_OWNER.password, changed, "something else");
  await expect(a.getByText("Passwords don't match.")).toBeVisible();
  await fill("not the password", changed);
  await expect(a.getByText("The current password is incorrect.")).toBeVisible();
  await fill(E2E_OWNER.password, changed);
  await expect(a.getByText(/^Password changed\./)).toBeVisible();
  await expect(a.getByLabel("Current password")).toHaveValue("");
  await a.screenshot({ path: test.info().outputPath("change-password.png"), fullPage: true });

  // This browser stays signed in; the other one is out and needs the new password.
  await a.reload();
  await expect(a).toHaveURL(/\/settings/);
  await b.goto("/");
  await expect(b).toHaveURL(/\/sign-in$/);

  // Forgotten: the sign-in page says what to do, and a page without a link says so too.
  await b.getByText("Forgot your password?").click();
  await expect(b.getByText("node scripts/prod-reset-password.ts")).toBeVisible();
  await expectAccessible(b);
  await b.goto("/reset-password");
  await expect(b.getByText("This page needs a reset link.")).toBeVisible();

  const link = issueResetLink();
  await b.goto("about:blank");
  await b.goto(link);
  await expect(b.getByLabel("New password", { exact: true })).toBeVisible();
  await expect(b).toHaveURL(/\/reset-password$/);
  await expectAccessible(b);
  await expectNoHorizontalOverflow(b);
  await b.screenshot({ path: test.info().outputPath("reset-password.png") });
  await b.getByLabel("New password", { exact: true }).fill(E2E_OWNER.password);
  await b.getByLabel("Confirm new password").fill(E2E_OWNER.password);
  await b.getByRole("button", { name: "Set new password" }).click();
  await expect(b.getByText("Your new password is set")).toBeVisible();
  await a.reload();
  await expect(a).toHaveURL(/\/sign-in$/);
  await b.getByRole("link", { name: "Sign in with the new password" }).click();
  await signInThroughForm(b);
  await expect(b).toHaveURL(/\/$/);

  // Used once: the same link no longer works.
  await a.goto("about:blank");
  await a.goto(link);
  await a.getByLabel("New password", { exact: true }).fill(changed);
  await a.getByLabel("Confirm new password").fill(changed);
  await a.getByRole("button", { name: "Set new password" }).click();
  await expect(a.locator("form").getByRole("alert")).toContainText("already used or has expired");

  expect(errors).toEqual([]);
  await first.close();
  await second.close();
});
