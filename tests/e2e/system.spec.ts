import { E2E_DATABASE } from "./env.ts";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { testDatabaseUrl } from "../support/test-database.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 16, P16-01: Settings → System shows the owner the server's version, database,
// migrations and disk space, and says when everything works. P16-03 adds the last backup
// (a recorded run, as `pnpm prod:backup` writes it, seeded into the E2E database).

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.32.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

const VERSION = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;

test.beforeAll(async () => {
  const client = new pg.Client({ connectionString: testDatabaseUrl(E2E_DATABASE) });
  await client.connect();
  try {
    // One finished backup from about three hours ago (idempotent across the 8 projects).
    await client.query(
      `INSERT INTO "BackupRun" ("id", "source", "status", "startedAt", "finishedAt", "appVersion",
         "name", "bytes", "files", "removed", "destFreeBytes", "destTotalBytes")
       VALUES ('0193f0e0-0000-7000-8000-000000000016', 'production', 'succeeded',
         now() - interval '3 hours', now() - interval '3 hours' + interval '1 minute', $1,
         'poiesiscodex-20261220T030000Z', 52428800, 12, 0, 500000000000, 1000000000000)
       ON CONFLICT ("id") DO NOTHING`,
      [VERSION],
    );
  } finally {
    await client.end();
  }
});

test("system: version, database, updates and disk space for the owner", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await page.goto("/settings");
  await page.getByRole("tab", { name: "System" }).click();

  const panel = page.getByRole("tabpanel", { name: "System" });
  await expect(panel.getByRole("heading", { name: "System" })).toBeVisible();
  await expect(panel.getByRole("list", { name: "Status" })).toContainText(
    /Everything is working\.|Disk space is low/,
  );
  const value = (term: string) => panel.locator("dt", { hasText: term }).locator("+ dd");
  await expect(value("Version")).toHaveText(VERSION);
  await expect(value("Database").first()).toHaveText(/^PostgreSQL \d+\.\d+$/);
  await expect(value("Database updates")).toHaveText(/^All \d+ applied$/);
  await expect(value("Disk space for files")).toHaveText(/ free of .+ \(\d+%\)$/);
  await expect(value("Last backup")).toHaveText(/^\d+ hours ago, 50 MB, 12 stored files$/);
  await expect(value("Backup drive")).toHaveText(/ free of .+ \(50%\)$/);
  await expect(panel.locator("dt", { hasText: "Last attempt" })).toHaveCount(0);

  await panel.getByRole("button", { name: "Check again" }).click();
  await expect(value("Version")).toHaveText(VERSION);

  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);
  expect(errors).toEqual([]);
});
