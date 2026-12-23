import "server-only";
import type { Db } from "@/server/db/client.ts";
import {
  DISK_FAIL_BYTES,
  DISK_WARN_BYTES,
  checkDatabase,
  checkDisk,
  checkMigrations,
  type CheckResult,
} from "@/server/health/checks.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { appVersion } from "@/server/version.ts";
import {
  BACKUP_PROBLEM_CODES,
  type BackupProblemCode,
  type SystemStatusDto,
} from "@/shared/schemas/system.ts";

// Settings → System (P16-01, FND-026): version, database, migrations and disk for the instance
// owner, and the last backup (P16-03). Built on the readiness checks, so the page and
// `/api/ready` can't disagree. Reading it changes nothing and records nothing.

const STARTED_AT = new Date();
const MiB = 1024 ** 2;

const num = (check: CheckResult, key: string): number | null => {
  const value = check.detail?.[key];
  return typeof value === "number" ? value : null;
};

async function databaseFacts(
  client: Db,
): Promise<{ serverVersion: string | null; sizeBytes: number | null }> {
  try {
    const [row] = await client.$queryRaw<{ version: string; size: bigint }[]>`
      SELECT current_setting('server_version') AS version,
             pg_database_size(current_database()) AS size`;
    if (!row) return { serverVersion: null, sizeBytes: null };
    // "18.7 (Debian 18.7-1.pgdg13+1)" → "18.7": the build details say nothing useful here.
    return { serverVersion: row.version.split(" ")[0] ?? null, sizeBytes: Number(row.size) };
  } catch {
    return { serverVersion: null, sizeBytes: null };
  }
}

async function latestMigration(client: Db): Promise<{ name: string; appliedAt: string } | null> {
  try {
    const [row] = await client.$queryRaw<{ migration_name: string; finished_at: Date }[]>`
      SELECT migration_name, finished_at FROM _prisma_migrations
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      ORDER BY migration_name DESC LIMIT 1`;
    return row ? { name: row.migration_name, appliedAt: row.finished_at.toISOString() } : null;
  } catch {
    return null;
  }
}

const asNumber = (value: bigint | number | null): number | null =>
  value === null ? null : Number(value);

const asProblem = (value: string | null): BackupProblemCode | null =>
  (BACKUP_PROBLEM_CODES as readonly string[]).includes(value ?? "")
    ? (value as BackupProblemCode)
    : value === null
      ? null
      : "unexpected";

/** The newest backup attempt and the newest success (P16-03). Never a path or error text. */
async function backupFacts(client: Db): Promise<SystemStatusDto["backups"]> {
  try {
    const [lastRun, lastSuccess] = await Promise.all([
      client.backupRun.findFirst({
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        select: { status: true, startedAt: true, finishedAt: true, problem: true },
      }),
      client.backupRun.findFirst({
        where: { status: "succeeded" },
        orderBy: [{ finishedAt: "desc" }, { id: "desc" }],
        select: {
          finishedAt: true,
          bytes: true,
          files: true,
          destFreeBytes: true,
          destTotalBytes: true,
        },
      }),
    ]);
    return {
      available: true,
      lastRun: lastRun && {
        status: lastRun.status,
        startedAt: lastRun.startedAt.toISOString(),
        finishedAt: lastRun.finishedAt?.toISOString() ?? null,
        problem: asProblem(lastRun.problem),
      },
      lastSuccess: !lastSuccess?.finishedAt
        ? null
        : {
            finishedAt: lastSuccess.finishedAt.toISOString(),
            bytes: asNumber(lastSuccess.bytes),
            files: lastSuccess.files,
            destinationFreeBytes: asNumber(lastSuccess.destFreeBytes),
            destinationTotalBytes: asNumber(lastSuccess.destTotalBytes),
          },
    };
  } catch {
    return { available: false, lastRun: null, lastSuccess: null };
  }
}

export async function systemStatus(
  client: Db,
  actor: Actor,
  assetRoot: string,
): Promise<SystemStatusDto> {
  assertCan(actor, "system.read", { type: "workspace", id: actor.workspace?.id ?? "" });
  const [version, database, migrations, disk, facts, latest, backups] = await Promise.all([
    appVersion(),
    checkDatabase(client),
    checkMigrations(client),
    checkDisk(assetRoot),
    databaseFacts(client),
    latestMigration(client),
    backupFacts(client),
  ]);
  const states = [database.state, migrations.state, disk.state];
  const free = num(disk, "freeMiB");
  const total = num(disk, "totalMiB");
  return {
    status: states.includes("fail") ? "not_ready" : states.includes("warn") ? "degraded" : "ready",
    app: { version, startedAt: STARTED_AT.toISOString(), nodeVersion: process.versions.node },
    database: { state: database.state, ...facts },
    migrations: {
      state: migrations.state,
      expected: num(migrations, "expected"),
      applied: num(migrations, "applied"),
      pending: num(migrations, "pending"),
      failed: num(migrations, "failed"),
      latest,
    },
    disk: {
      state: disk.state,
      freeBytes: free === null ? null : free * MiB,
      totalBytes: total === null ? null : total * MiB,
      warnBelowBytes: DISK_WARN_BYTES,
      failBelowBytes: DISK_FAIL_BYTES,
    },
    backups,
  };
}
