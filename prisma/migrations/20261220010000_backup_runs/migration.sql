-- P16-03 (ADR-134): one row per backup attempt, shown in Settings → System.
-- Adds a table only; nothing existing changes.

-- CreateEnum
CREATE TYPE "BackupRunStatus" AS ENUM ('running', 'succeeded', 'failed');

-- CreateTable
CREATE TABLE "BackupRun" (
    "id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "status" "BackupRunStatus" NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),
    "appVersion" TEXT NOT NULL,
    "name" TEXT,
    "bytes" BIGINT,
    "files" INTEGER,
    "removed" INTEGER,
    "destFreeBytes" BIGINT,
    "destTotalBytes" BIGINT,
    "problem" TEXT,

    CONSTRAINT "BackupRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BackupRun_startedAt_idx" ON "BackupRun"("startedAt" DESC);

-- Hand-written checks Prisma cannot express. The problem codes are BACKUP_PROBLEMS in
-- scripts/lib/backup-format.ts; free text (which could carry a path) is never stored.
ALTER TABLE "BackupRun"
  ADD CONSTRAINT "BackupRun_source_check" CHECK ("source" IN ('production', 'development')),
  ADD CONSTRAINT "BackupRun_problem_check" CHECK ("problem" IS NULL OR "problem" IN (
    'destination_missing', 'destination_unwritable', 'destination_full',
    'database_dump_failed', 'assets_copy_failed', 'retention_failed', 'unexpected')),
  ADD CONSTRAINT "BackupRun_finished_check" CHECK (
    ("status" = 'running') = ("finishedAt" IS NULL)),
  ADD CONSTRAINT "BackupRun_failed_problem_check" CHECK (
    "status" <> 'failed' OR "problem" IS NOT NULL),
  ADD CONSTRAINT "BackupRun_name_check" CHECK (
    "name" IS NULL OR "name" ~ '^poiesiscodex-[0-9]{8}T[0-9]{6}Z$'),
  ADD CONSTRAINT "BackupRun_sizes_check" CHECK (
    ("bytes" IS NULL OR "bytes" >= 0) AND ("files" IS NULL OR "files" >= 0)
    AND ("removed" IS NULL OR "removed" >= 0)
    AND ("destFreeBytes" IS NULL OR "destFreeBytes" >= 0)
    AND ("destTotalBytes" IS NULL OR "destTotalBytes" >= 0));
