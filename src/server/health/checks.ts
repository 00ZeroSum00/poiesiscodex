import "server-only";
import { readdir, statfs, mkdir } from "node:fs/promises";
import path from "node:path";
import type { Db } from "@/server/db/client.ts";

// Readiness checks (FND-010): database reachable, migrations fully applied, disk space.
// Results carry states and counts only — no connection strings, paths or error text.

export type CheckState = "ok" | "warn" | "fail";
export interface CheckResult {
  state: CheckState;
  detail?: Record<string, number | string | boolean>;
}
export interface Readiness {
  status: "ready" | "degraded" | "not_ready";
  checks: { database: CheckResult; migrations: CheckResult; disk: CheckResult };
}

export const DISK_WARN_BYTES = 2 * 1024 ** 3; // 2 GiB
export const DISK_FAIL_BYTES = 256 * 1024 ** 2; // 256 MiB

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("timeout"));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkDatabase(client: Db): Promise<CheckResult> {
  try {
    await withTimeout(client.$queryRaw`SELECT 1`, 3000);
    return { state: "ok" };
  } catch {
    return { state: "fail" };
  }
}

/** Compares migrations shipped with the app against those recorded as applied. */
export async function checkMigrations(
  client: Db,
  migrationsDir = path.join(process.cwd(), "prisma", "migrations"),
): Promise<CheckResult> {
  let expected: string[];
  try {
    // The path is fixed at runtime; tell the bundler not to trace the whole project for it.
    const entries = await readdir(/*turbopackIgnore: true*/ migrationsDir, { withFileTypes: true });
    expected = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return { state: "fail", detail: { reason: "migrations_missing_from_app" } };
  }
  try {
    const rows = await withTimeout(
      client.$queryRaw<
        { migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }[]
      >`
        SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations`,
      3000,
    );
    const applied = new Set(
      rows
        .filter((row) => row.finished_at !== null && row.rolled_back_at === null)
        .map((row) => row.migration_name),
    );
    const failed = rows.filter(
      (row) => row.finished_at === null && row.rolled_back_at === null,
    ).length;
    const pending = expected.filter((name) => !applied.has(name)).length;
    const state: CheckState = failed > 0 || pending > 0 ? "fail" : "ok";
    return { state, detail: { expected: expected.length, applied: applied.size, pending, failed } };
  } catch {
    return { state: "fail", detail: { reason: "migration_table_unreadable" } };
  }
}

export async function checkDisk(dir: string): Promise<CheckResult> {
  try {
    await mkdir(dir, { recursive: true });
    const stats = await statfs(dir);
    const free = stats.bavail * stats.bsize;
    const state: CheckState =
      free < DISK_FAIL_BYTES ? "fail" : free < DISK_WARN_BYTES ? "warn" : "ok";
    return {
      state,
      detail: {
        freeMiB: Math.floor(free / 1024 ** 2),
        totalMiB: Math.floor((stats.blocks * stats.bsize) / 1024 ** 2),
      },
    };
  } catch {
    return { state: "fail", detail: { reason: "unreadable" } };
  }
}

export async function readiness(client: Db, assetRoot: string): Promise<Readiness> {
  const [database, migrations, disk] = await Promise.all([
    checkDatabase(client),
    checkMigrations(client),
    checkDisk(assetRoot),
  ]);
  const states = [database.state, migrations.state, disk.state];
  const status = states.includes("fail")
    ? "not_ready"
    : states.includes("warn")
      ? "degraded"
      : "ready";
  return { status, checks: { database, migrations, disk } };
}
