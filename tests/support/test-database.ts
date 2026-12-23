// Disposable databases for integration and E2E tests, created inside the dev Postgres
// container. Only databases whose names end in _test or _e2e may be dropped.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";

function devDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  let parsed: NodeJS.Dict<string> = {};
  try {
    parsed = parseEnv(readFileSync(".env", "utf8"));
  } catch {
    // fall through to the error below
  }
  const url = parsed.DATABASE_URL;
  if (!url || url.includes("__generated_by_setup__")) {
    throw new Error("DATABASE_URL is not configured. Run `pnpm setup:env` and `pnpm db:up` first.");
  }
  return url;
}

/** The dev connection with the database name swapped for a disposable one. */
export function testDatabaseUrl(name: string): string {
  const url = new URL(devDatabaseUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}

export function assertDisposable(url: string): string {
  const name = databaseName(url);
  if (!/^[a-z0-9_]+_(test|e2e)$/.test(name)) {
    throw new Error(`Refusing to reset "${name}": only *_test or *_e2e databases are disposable.`);
  }
  return name;
}

/** Drops and recreates a disposable database, then applies all migrations. */
export async function recreateAndMigrate(url: string): Promise<void> {
  const name = assertDisposable(url);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }
  const result = spawnSync(process.execPath, ["scripts/run.ts", "prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: url },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `prisma migrate deploy failed for ${name}:\n${result.stdout}\n${result.stderr}`,
    );
  }
}
