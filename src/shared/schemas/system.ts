// Settings → System (P16-01, FND-026): the state of this server for its owner. Counts, sizes,
// versions and states only: never paths, connection strings, secrets or error text.

export type SystemState = "ok" | "warn" | "fail";

/** Why a backup went wrong (same list as BACKUP_PROBLEMS in scripts/lib/backup-format.ts). */
export const BACKUP_PROBLEM_CODES = [
  "destination_missing",
  "destination_unwritable",
  "destination_full",
  "database_dump_failed",
  "assets_copy_failed",
  "retention_failed",
  "unexpected",
] as const;
export type BackupProblemCode = (typeof BACKUP_PROBLEM_CODES)[number];

/** Warn when the newest successful backup is older than this (ADR-134). */
export const BACKUP_STALE_HOURS = 26;
/** A run still "running" after this long is treated as interrupted. */
export const BACKUP_UNFINISHED_HOURS = 2;

export interface SystemStatusDto {
  /** ready: all fine; degraded: something to look at (low disk); not_ready: the app can't work. */
  status: "ready" | "degraded" | "not_ready";
  app: {
    version: string;
    /** When this server process started (ISO time). */
    startedAt: string;
    nodeVersion: string;
  };
  database: {
    state: SystemState;
    /** PostgreSQL major.minor, or null when the database can't be reached. */
    serverVersion: string | null;
    sizeBytes: number | null;
  };
  migrations: {
    state: SystemState;
    expected: number | null;
    applied: number | null;
    pending: number | null;
    failed: number | null;
    /** Name of the newest applied migration and when it ran. */
    latest: { name: string; appliedAt: string } | null;
  };
  /** Where uploaded files are stored. */
  disk: {
    state: SystemState;
    freeBytes: number | null;
    totalBytes: number | null;
    /** Below this, the server warns; below `failBelowBytes` it stops accepting work. */
    warnBelowBytes: number;
    failBelowBytes: number;
  };
  /** Backups recorded by `pnpm prod:backup` and `pnpm backup` (P16-03). */
  backups: {
    /** False when the record can't be read (for example, before its migration). */
    available: boolean;
    lastRun: {
      status: "running" | "succeeded" | "failed";
      startedAt: string;
      finishedAt: string | null;
      problem: BackupProblemCode | null;
    } | null;
    lastSuccess: {
      finishedAt: string;
      bytes: number | null;
      files: number | null;
      /** Free and total space where backups are written, measured after that run. */
      destinationFreeBytes: number | null;
      destinationTotalBytes: number | null;
    } | null;
  };
}
