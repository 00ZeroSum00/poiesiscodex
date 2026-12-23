// Issues a one-time owner setup token (FND-005).
//   pnpm owner:setup-token          print a new token for the browser setup page
//   pnpm owner:setup-token --json   machine-readable output (used by E2E tests)
//
// The token is shown once, on this terminal only. The database stores only its SHA-256
// hash, it expires after 30 minutes, and issuing a new one cancels any earlier unused one.
// Refuses to run when an owner account already exists.
import { randomUUIDv7 } from "node:crypto";
import pg from "pg";
import {
  SETUP_TOKEN_TTL_MINUTES,
  generateSetupToken,
  hashSetupToken,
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
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(hashtext('poiesis.owner-bootstrap'))");
  const owners = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM "User" WHERE "role" = 'owner'`,
  );
  if (owners.rows[0]?.count !== "0") {
    await client.query("ROLLBACK");
    console.error("An owner account already exists. Setup tokens are only for first-time setup.");
    process.exit(2);
  }
  const token = generateSetupToken();
  const expiresAt = new Date(Date.now() + SETUP_TOKEN_TTL_MINUTES * 60_000);
  await client.query(`UPDATE "OwnerSetupToken" SET "usedAt" = now() WHERE "usedAt" IS NULL`);
  await client.query(
    `INSERT INTO "OwnerSetupToken" ("id", "tokenHash", "expiresAt") VALUES ($1, $2, $3)`,
    [randomUUIDv7(), hashSetupToken(token), expiresAt],
  );
  await client.query("COMMIT");

  const setupUrl = new URL("/setup", appUrl).toString();
  if (asJson) {
    console.log(JSON.stringify({ token, expiresAt: expiresAt.toISOString(), setupUrl }));
  } else {
    console.log("");
    console.log("PoiesisCodex owner setup");
    console.log(`  Open:    ${setupUrl}`);
    console.log(`  Token:   ${token}`);
    console.log(`  Expires: ${expiresAt.toLocaleString()} (${SETUP_TOKEN_TTL_MINUTES} minutes)`);
    console.log("");
    console.log("The token works once. Don't paste it anywhere except the setup page.");
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Could not issue a setup token: ${message}`);
  console.error(
    "Is the database running (docker compose -f compose.dev.yaml up -d) and migrated (pnpm db:migrate)?",
  );
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
