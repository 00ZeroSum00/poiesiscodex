// Backup manifest format shared by the backup scripts, the stack's backup service and
// scripts/restore.ts. Node built-ins only: the backup image carries this file.

export const BACKUP_FORMAT = "poiesiscodex-backup";
export const BACKUP_FORMAT_VERSION = 1;

/** Folder name of a finished backup: poiesiscodex-<UTC time>. */
export const BACKUP_NAME = /^poiesiscodex-(\d{8}T\d{6}Z)$/;

/**
 * Why a backup run went wrong, as stored in BackupRun.problem (P16-03). Codes only: the
 * database never stores error text, which could contain a path. The migration
 * 20261220010000_backup_runs checks the same list.
 */
export const BACKUP_PROBLEMS = [
  "destination_missing",
  "destination_unwritable",
  "destination_full",
  "database_dump_failed",
  "assets_copy_failed",
  /** The backup itself succeeded; removing old backups did not. */
  "retention_failed",
  "unexpected",
] as const;
export type BackupProblem = (typeof BACKUP_PROBLEMS)[number];

export const BACKUP_PURPOSES = ["routine", "pre-upgrade", "pre-recover"] as const;
export type BackupPurpose = (typeof BACKUP_PURPOSES)[number];

/**
 * Backups of the Windows edition name their books folder ("poiesiscodex-windows-1a2b3c4d").
 * They can be put back into any production installation, and the other way round (ADR-159).
 */
const WINDOWS_STACK = /^poiesiscodex-windows-[0-9a-f]{8}$/;
export const fromWindows = (stack: unknown): boolean =>
  typeof stack === "string" && WINDOWS_STACK.test(stack);

/** Top-level entries in the stored-files folder whose names start with this are not stored files. */
export const RECOVER_ASIDE_PREFIX = ".recover-";

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  createdAt: string;
  appVersion: string;
  /** Which installation made it: the Compose project for production, else "development". */
  stack?: string;
  source?: "production" | "development";
  /**
   * Why it was made (P16-04). "pre-upgrade" and "pre-recover" backups are the way back from
   * an upgrade or a recovery, so retention never removes them; absent means a routine backup.
   */
  purpose?: BackupPurpose;
  postgres: { serverVersion: string; database: string };
  /** Applied Prisma migrations at the moment of the snapshot. */
  migrations: string[];
  /** Row counts for every table in the public schema, taken in the same snapshot as the dump. */
  tableCounts: Record<string, number>;
  database: { file: string; bytes: number; sha256: string };
  assets: {
    root: string;
    files: { path: string; bytes: number; sha256: string }[];
    skippedLinks: string[];
  };
  notes: string[];
}

export type Stage = "destination" | "dump" | "assets";

/** Maps an error to a stored problem code: disk errors by their code, others by the step. */
export function classifyBackupError(error: unknown, stage: Stage): BackupProblem {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return "destination_full";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
    return stage === "assets" ? "assets_copy_failed" : "destination_unwritable";
  }
  if (stage === "destination") return code === "ENOENT" ? "destination_missing" : "unexpected";
  if (stage === "dump") return "database_dump_failed";
  return "assets_copy_failed";
}
