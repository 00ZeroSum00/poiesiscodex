// Issues a one-time link to set a new owner password (P18-02, ADR-142).
//   pnpm owner:reset-password          development copy; production: pnpm prod:reset-password
//   pnpm owner:reset-password --json   machine-readable output (used by tests)
//
// The link is shown once, on this terminal only. The database stores only a SHA-256 hash of
// its token, it expires after 30 minutes, and a new one cancels the earlier one. Nothing
// changes until the link is used: the password is typed in the browser, never here. The
// token is in the part of the link after "#", which browsers don't send to servers.
import { randomUUIDv7 } from "node:crypto";
import pg from "pg";
import {
  PASSWORD_RESET_IDENTIFIER,
  PASSWORD_RESET_TTL_MINUTES,
  generateSetupToken,
  hashResetToken,
} from "../src/server/auth/setup-token-hash.ts";
import { loadDotEnv } from "./lib/env.ts";

loadDotEnv();
const asJson = process.argv.includes("--json");
const databaseUrl = process.env.DATABASE_URL;
const appUrl = process.env.APP_URL ?? "http://localhost:3210";

if (!databaseUrl || databaseUrl.includes("__generated_by_setup__")) {
  console.error("DATABASE_URL is not configured. Run `pnpm setup:env` first.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: databaseUrl });
try {
  await client.connect();
  const owner = await client.query<{ email: string }>(
    `SELECT "email"::text AS email FROM "User" WHERE "role" = 'owner'`,
  );
  const email = owner.rows[0]?.email;
  if (email === undefined) {
    console.error("There is no owner account yet, so there is no password to reset.");
    process.exitCode = 2;
  } else {
    const token = generateSetupToken();
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60_000);
    await client.query("BEGIN");
    await client.query(`DELETE FROM "Verification" WHERE "identifier" = $1`, [
      PASSWORD_RESET_IDENTIFIER,
    ]);
    await client.query(
      `INSERT INTO "Verification" ("id", "identifier", "value", "expiresAt", "updatedAt") VALUES ($1, $2, $3, $4, now())`,
      [randomUUIDv7(), PASSWORD_RESET_IDENTIFIER, hashResetToken(token), expiresAt],
    );
    await client.query("COMMIT");
    const resetUrl = `${new URL("/reset-password", appUrl).toString()}#${token}`;
    if (asJson) {
      console.log(JSON.stringify({ token, expiresAt: expiresAt.toISOString(), resetUrl }));
    } else {
      console.log("");
      console.log("PoiesisCodex password reset");
      console.log(`  Account: ${email}`);
      console.log(`  Open:    ${resetUrl}`);
      console.log(
        `  Expires: ${expiresAt.toLocaleString()} (${String(PASSWORD_RESET_TTL_MINUTES)} minutes)`,
      );
      console.log("");
      console.log("The link works once. Open it in a browser on this computer and don't share it.");
      console.log("Your current password keeps working until you set the new one.");
    }
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Could not issue a reset link: ${message}`);
  console.error("Is the database running, and up to date?");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
