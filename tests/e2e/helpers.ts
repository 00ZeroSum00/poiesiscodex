import { spawnSync } from "node:child_process";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { testDatabaseUrl } from "../support/test-database.ts";
import { E2E_DATABASE, E2E_ORIGIN, E2E_OWNER } from "./env.ts";

/** Runs the real `owner-setup-token` script against the E2E database. */
export function issueSetupToken(): string {
  const result = spawnSync(process.execPath, ["scripts/owner-setup-token.ts", "--json"], {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl(E2E_DATABASE), APP_URL: E2E_ORIGIN },
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`owner-setup-token failed: ${result.stderr}`);
  return (JSON.parse(result.stdout) as { token: string }).token;
}

/** A one-time password reset link, from the command the owner would run. */
export function issueResetLink(): string {
  const result = spawnSync(process.execPath, ["scripts/owner-reset-password.ts", "--json"], {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl(E2E_DATABASE), APP_URL: E2E_ORIGIN },
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`owner-reset-password failed: ${result.stderr}`);
  return (JSON.parse(result.stdout) as { resetUrl: string }).resetUrl;
}

export async function signInThroughForm(page: Page, password = E2E_OWNER.password): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(E2E_OWNER.email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** No serious or critical WCAG 2.x A/AA violations (UI-017). */
export async function expectAccessible(page: Page): Promise<void> {
  // After a client navigation the title can arrive a moment after the page content; wait for
  // it (a page that never gets one still fails here) so axe sees the settled page.
  await expect(page).toHaveTitle(/\S/);
  // Links, buttons and tabs fade between colours (120 ms, also when the theme changes): measure
  // the colours they settle on, not one on the way. Endless ones (spinners) are left alone.
  await page.evaluate(async () => {
    const ending = document
      .getAnimations()
      .filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
    await Promise.allSettled(ending.map((a) => a.finished));
  });
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
  ).toEqual([]);
}

/** The page never scrolls sideways at this viewport. */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    // Expected 4xx answers (e.g. a rejected token or wrong password) are logged by the
    // browser as resource errors; they are asserted on directly. 5xx and script errors count.
    if (message.type() === "error" && !/status of 4\d\d/.test(text)) errors.push(text);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}
