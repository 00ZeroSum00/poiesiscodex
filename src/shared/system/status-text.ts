import type { Edition } from "@/shared/system/edition.ts";
import {
  BACKUP_STALE_HOURS,
  BACKUP_UNFINISHED_HOURS,
  type BackupProblemCode,
  type SystemStatusDto,
} from "@/shared/schemas/system.ts";
import { formatBytes } from "@/shared/text/bytes.ts";

// Wording for Settings → System (P16-01). Kept apart from the page so each case is tested.

export interface StatusLine {
  tone: "ok" | "warn" | "danger";
  text: string;
}

/** One sentence per thing that needs the owner's attention, worst first; one OK line if none. */
export function systemProblems(
  status: SystemStatusDto,
  now: Date = new Date(),
  edition: Edition = "server",
): StatusLine[] {
  const lines: StatusLine[] = [];
  if (status.database.state === "fail")
    lines.push({ tone: "danger", text: "The database can't be reached. Writing is not possible." });
  const { migrations: m } = status;
  if (m.failed !== null && m.failed > 0)
    lines.push({
      tone: "danger",
      text: `A database update failed part way (${plural(m.failed, "migration")}). Restore from a backup before using the app.`,
    });
  else if (m.pending !== null && m.pending > 0)
    lines.push({
      tone: "danger",
      text: `The database needs ${plural(m.pending, "update")} this version expects. Run the upgrade step.`,
    });
  else if (m.state === "fail" && status.database.state !== "fail")
    lines.push({ tone: "danger", text: "The database's update history can't be read." });
  const { disk } = status;
  if (disk.state === "fail")
    lines.push({
      tone: "danger",
      text:
        disk.freeBytes === null
          ? "The storage folder can't be read."
          : `Almost no disk space left for files (${formatBytes(disk.freeBytes)} free). Free some space now.`,
    });
  else if (disk.state === "warn" && disk.freeBytes !== null)
    lines.push({
      tone: "warn",
      text: `Disk space is low: ${formatBytes(disk.freeBytes)} free. The app warns below ${formatBytes(disk.warnBelowBytes)}.`,
    });
  lines.push(...backupProblems(status.backups, now, edition));
  if (lines.length === 0) lines.push({ tone: "ok", text: "Everything is working." });
  return lines;
}

const PROBLEM_TEXT: Record<BackupProblemCode, string> = {
  destination_missing: "the backup folder or its drive isn't available",
  destination_unwritable: "the backup folder can't be written to",
  destination_full: "the backup drive is full",
  database_dump_failed: "the database couldn't be copied",
  assets_copy_failed: "the stored files couldn't be copied",
  retention_failed: "old backups couldn't be removed",
  unexpected: "something unexpected went wrong (see the backup's output)",
};

export function backupProblemText(problem: BackupProblemCode): string {
  return PROBLEM_TEXT[problem];
}

/** Backup warnings (ADR-134): failed, unfinished, missing, too old, drive filling up. */
export function backupProblems(
  backups: SystemStatusDto["backups"],
  now: Date,
  edition: Edition = "server",
): StatusLine[] {
  if (!backups.available) {
    return [
      { tone: "warn", text: "The backup record can't be read, so backups can't be checked." },
    ];
  }
  const lines: StatusLine[] = [];
  const { lastRun, lastSuccess } = backups;
  if (lastRun?.status === "failed") {
    lines.push({
      tone: "warn",
      text: `The last backup, ${ago(lastRun.startedAt, now)}, failed: ${PROBLEM_TEXT[lastRun.problem ?? "unexpected"]}.`,
    });
  } else if (
    lastRun?.status === "running" &&
    hoursSince(lastRun.startedAt, now) > BACKUP_UNFINISHED_HOURS
  ) {
    lines.push({
      tone: "warn",
      text: `A backup started ${ago(lastRun.startedAt, now)} and didn't finish.`,
    });
  } else if (lastRun?.status === "succeeded" && lastRun.problem === "retention_failed") {
    lines.push({
      tone: "warn",
      text: "The last backup worked, but old backups couldn't be removed. Check the backup folder.",
    });
  }
  if (lastSuccess === null) {
    lines.push({
      tone: "warn",
      text:
        edition === "windows"
          ? "No backup has been made yet."
          : "No backup has been made yet. Run node scripts/prod-backup.ts in the PoiesisCodex folder and add the daily scheduled backup.",
    });
  } else {
    if (hoursSince(lastSuccess.finishedAt, now) > BACKUP_STALE_HOURS) {
      lines.push({
        tone: "warn",
        text: `The last successful backup was ${ago(lastSuccess.finishedAt, now)}. Daily backups may not be running.`,
      });
    }
    const free = lastSuccess.destinationFreeBytes;
    if (free !== null && lastSuccess.bytes !== null && free < lastSuccess.bytes * 2) {
      lines.push({
        tone: "warn",
        text: `The backup drive has ${formatBytes(free)} free, not enough for two more backups.`,
      });
    }
  }
  return lines;
}

/** "Today… 1.2 GB, 34 stored files" for the Last backup row. */
export function backupSummary(backups: SystemStatusDto["backups"], now: Date): string {
  if (!backups.available) return "Unknown";
  const s = backups.lastSuccess;
  if (s === null) return "None yet";
  const parts = [ago(s.finishedAt, now)];
  if (s.bytes !== null) parts.push(formatBytes(s.bytes));
  if (s.files !== null) parts.push(plural(s.files, "stored file"));
  return parts.join(", ");
}

/** "Failed 2 hours ago: the backup drive is full", or null when it is the last success. */
export function lastAttemptSummary(backups: SystemStatusDto["backups"], now: Date): string | null {
  const run = backups.lastRun;
  if (run === null || (run.status === "succeeded" && run.problem === null)) return null;
  if (run.status === "running") return `Started ${ago(run.startedAt, now)}, not finished`;
  if (run.status === "succeeded")
    return `Worked ${ago(run.startedAt, now)}; ${PROBLEM_TEXT[run.problem ?? "unexpected"]}`;
  return `Failed ${ago(run.startedAt, now)}: ${PROBLEM_TEXT[run.problem ?? "unexpected"]}`;
}

export function backupDriveSummary(backups: SystemStatusDto["backups"]): string | null {
  const s = backups.lastSuccess;
  if (!s || s.destinationFreeBytes === null || s.destinationTotalBytes === null) return null;
  return diskSummary({
    state: "ok",
    freeBytes: s.destinationFreeBytes,
    totalBytes: s.destinationTotalBytes,
    warnBelowBytes: 0,
    failBelowBytes: 0,
  });
}

function hoursSince(iso: string, now: Date): number {
  return (now.getTime() - new Date(iso).getTime()) / 3_600_000;
}

/** "just now", "12 minutes ago", "5 hours ago", "3 days ago". */
export function ago(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${plural(hours, "hour")} ago`;
  return `${plural(Math.floor(hours / 24), "day")} ago`;
}

/** "18 of 24 applied, 6 waiting" or "All 24 applied". */
export function migrationSummary(m: SystemStatusDto["migrations"]): string {
  if (m.expected === null || m.applied === null) return "Unknown";
  const waiting = m.pending ?? 0;
  if (waiting === 0 && (m.failed ?? 0) === 0) return `All ${String(m.expected)} applied`;
  const parts = [`${String(m.applied)} of ${String(m.expected)} applied`];
  if (waiting > 0) parts.push(`${String(waiting)} waiting`);
  if ((m.failed ?? 0) > 0) parts.push(`${String(m.failed)} failed`);
  return parts.join(", ");
}

/** "120 GB free of 476 GB (25%)". */
export function diskSummary(disk: SystemStatusDto["disk"]): string {
  if (disk.freeBytes === null || disk.totalBytes === null || disk.totalBytes <= 0) return "Unknown";
  const percent = Math.round((disk.freeBytes / disk.totalBytes) * 100);
  return `${formatBytes(disk.freeBytes)} free of ${formatBytes(disk.totalBytes)} (${String(percent)}%)`;
}

function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? "" : "s"}`;
}
