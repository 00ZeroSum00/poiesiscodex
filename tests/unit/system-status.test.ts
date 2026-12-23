import { describe, expect, it } from "vitest";
import { BACKUP_PROBLEMS } from "../../scripts/lib/backup-format.ts";
import { BACKUP_PROBLEM_CODES, type SystemStatusDto } from "@/shared/schemas/system.ts";
import {
  ago,
  backupDriveSummary,
  backupProblemText,
  backupSummary,
  diskSummary,
  lastAttemptSummary,
  migrationSummary,
  systemProblems,
} from "@/shared/system/status-text.ts";

// Settings → System wording (P16-01): every state the server can report has a plain sentence,
// worst first, and an all-clear only when nothing is wrong.

const GiB = 1024 ** 3;
// Times in the fixture are relative to the real clock, so the P16-01 tests (which use the
// default "now") see a backup from 3 hours ago.
const NOW = new Date();
const hoursBefore = (now: Date, hours: number) =>
  new Date(now.getTime() - hours * 3_600_000).toISOString();

function status(change: (s: SystemStatusDto) => void = () => undefined): SystemStatusDto {
  const s: SystemStatusDto = {
    status: "ready",
    app: { version: "1.0.0", startedAt: "2026-12-20T08:00:00.000Z", nodeVersion: "26.15.0" },
    database: { state: "ok", serverVersion: "18.7", sizeBytes: 40 * 1024 ** 2 },
    migrations: {
      state: "ok",
      expected: 24,
      applied: 24,
      pending: 0,
      failed: 0,
      latest: { name: "20261219_family", appliedAt: "2026-12-19T10:00:00.000Z" },
    },
    disk: {
      state: "ok",
      freeBytes: 120 * GiB,
      totalBytes: 480 * GiB,
      warnBelowBytes: 2 * GiB,
      failBelowBytes: 256 * 1024 ** 2,
    },
    backups: {
      available: true,
      lastRun: {
        status: "succeeded",
        startedAt: hoursBefore(NOW, 3.1),
        finishedAt: hoursBefore(NOW, 3),
        problem: null,
      },
      lastSuccess: {
        finishedAt: hoursBefore(NOW, 3),
        bytes: 2 * GiB,
        files: 34,
        destinationFreeBytes: 300 * GiB,
        destinationTotalBytes: 900 * GiB,
      },
    },
  };
  change(s);
  return s;
}

describe("Settings → System wording (P16-01)", () => {
  it("says everything works only when nothing is wrong", () => {
    expect(systemProblems(status())).toEqual([{ tone: "ok", text: "Everything is working." }]);
  });

  it("names an unreachable database, waiting and failed migrations", () => {
    const down = systemProblems(
      status((s) => {
        s.database = { state: "fail", serverVersion: null, sizeBytes: null };
        s.migrations = {
          ...s.migrations,
          state: "fail",
          expected: 24,
          applied: null,
          pending: null,
          failed: null,
        };
      }),
    );
    expect(down).toEqual([
      { tone: "danger", text: "The database can't be reached. Writing is not possible." },
    ]);
    const waiting = systemProblems(
      status((s) => {
        s.migrations = { ...s.migrations, state: "fail", applied: 22, pending: 2 };
      }),
    );
    expect(waiting[0]?.text).toBe(
      "The database needs 2 updates this version expects. Run the upgrade step.",
    );
    const failed = systemProblems(
      status((s) => {
        s.migrations = { ...s.migrations, state: "fail", applied: 23, pending: 1, failed: 1 };
      }),
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]?.text).toMatch(/^A database update failed part way \(1 migration\)/);
  });

  it("warns about low disk space and alarms when almost none is left", () => {
    const low = systemProblems(
      status((s) => {
        s.disk = { ...s.disk, state: "warn", freeBytes: 1.5 * GiB };
      }),
    );
    expect(low).toEqual([
      { tone: "warn", text: "Disk space is low: 1.5 GB free. The app warns below 2 GB." },
    ]);
    const full = systemProblems(
      status((s) => {
        s.disk = { ...s.disk, state: "fail", freeBytes: 100 * 1024 ** 2 };
      }),
    );
    expect(full[0]).toMatchObject({ tone: "danger" });
    expect(full[0]?.text).toContain("100 MB free");
    const unreadable = systemProblems(
      status((s) => {
        s.disk = { ...s.disk, state: "fail", freeBytes: null, totalBytes: null };
      }),
    );
    expect(unreadable[0]?.text).toBe("The storage folder can't be read.");
  });

  it("lists every problem, worst first", () => {
    const lines = systemProblems(
      status((s) => {
        s.migrations = { ...s.migrations, state: "fail", applied: 23, pending: 1 };
        s.disk = { ...s.disk, state: "warn", freeBytes: GiB };
      }),
    );
    expect(lines.map((line) => line.tone)).toEqual(["danger", "warn"]);
  });

  it("summarises migrations and disk space", () => {
    expect(migrationSummary(status().migrations)).toBe("All 24 applied");
    expect(migrationSummary({ ...status().migrations, applied: 22, pending: 2, failed: 0 })).toBe(
      "22 of 24 applied, 2 waiting",
    );
    expect(migrationSummary({ ...status().migrations, applied: 23, pending: 1, failed: 1 })).toBe(
      "23 of 24 applied, 1 waiting, 1 failed",
    );
    expect(migrationSummary({ ...status().migrations, expected: null, applied: null })).toBe(
      "Unknown",
    );
    expect(diskSummary(status().disk)).toBe("120 GB free of 480 GB (25%)");
    expect(diskSummary({ ...status().disk, totalBytes: null })).toBe("Unknown");
  });
});

describe("backups in Settings → System (P16-03)", () => {
  it("is quiet about a recent, healthy backup and summarises it", () => {
    expect(systemProblems(status(), NOW)).toEqual([{ tone: "ok", text: "Everything is working." }]);
    const s = status();
    expect(backupSummary(s.backups, NOW)).toBe("3 hours ago, 2 GB, 34 stored files");
    expect(lastAttemptSummary(s.backups, NOW)).toBeNull();
    expect(backupDriveSummary(s.backups)).toBe("300 GB free of 900 GB (33%)");
  });

  it("warns when no backup has been made", () => {
    const s = status((x) => {
      x.backups = { available: true, lastRun: null, lastSuccess: null };
    });
    expect(systemProblems(s, NOW)).toEqual([
      {
        tone: "warn",
        text: "No backup has been made yet. Run node scripts/prod-backup.ts in the PoiesisCodex folder and add the daily scheduled backup.",
      },
    ]);
    expect(backupSummary(s.backups, NOW)).toBe("None yet");
    expect(backupDriveSummary(s.backups)).toBeNull();
  });

  it("warns after 26 hours without a successful backup, not before", () => {
    const at = (hours: number) =>
      status((x) => {
        const finishedAt = hoursBefore(NOW, hours);
        x.backups.lastRun = {
          status: "succeeded",
          startedAt: finishedAt,
          finishedAt,
          problem: null,
        };
        if (x.backups.lastSuccess) x.backups.lastSuccess.finishedAt = finishedAt;
      });
    expect(systemProblems(at(25.9), NOW)[0]?.tone).toBe("ok");
    expect(systemProblems(at(26.1), NOW)).toEqual([
      {
        tone: "warn",
        text: "The last successful backup was 26 hours ago. Daily backups may not be running.",
      },
    ]);
    expect(systemProblems(at(80), NOW)[0]?.text).toContain("3 days ago");
  });

  it("names a failed backup and why, and still says how old the last good one is", () => {
    const s = status((x) => {
      x.backups.lastRun = {
        status: "failed",
        startedAt: hoursBefore(NOW, 2),
        finishedAt: hoursBefore(NOW, 2),
        problem: "destination_full",
      };
      if (x.backups.lastSuccess) x.backups.lastSuccess.finishedAt = hoursBefore(NOW, 50);
    });
    expect(systemProblems(s, NOW).map((l) => l.text)).toEqual([
      "The last backup, 2 hours ago, failed: the backup drive is full.",
      "The last successful backup was 2 days ago. Daily backups may not be running.",
    ]);
    expect(lastAttemptSummary(s.backups, NOW)).toBe("Failed 2 hours ago: the backup drive is full");
  });

  it("treats a run that never finished as interrupted, after 2 hours only", () => {
    const running = (hours: number) =>
      status((x) => {
        x.backups.lastRun = {
          status: "running",
          startedAt: hoursBefore(NOW, hours),
          finishedAt: null,
          problem: null,
        };
      });
    expect(systemProblems(running(0.5), NOW)[0]?.tone).toBe("ok");
    expect(systemProblems(running(5), NOW)[0]?.text).toBe(
      "A backup started 5 hours ago and didn't finish.",
    );
  });

  it("warns when old backups couldn't be removed or the drive is filling up", () => {
    const retention = status((x) => {
      if (x.backups.lastRun) x.backups.lastRun.problem = "retention_failed";
    });
    expect(systemProblems(retention, NOW)[0]?.text).toContain("old backups couldn't be removed");
    const full = status((x) => {
      if (x.backups.lastSuccess) x.backups.lastSuccess.destinationFreeBytes = 3 * GiB;
    });
    expect(systemProblems(full, NOW)[0]?.text).toBe(
      "The backup drive has 3 GB free, not enough for two more backups.",
    );
  });

  it("says when the record can't be read", () => {
    const s = status((x) => {
      x.backups = { available: false, lastRun: null, lastSuccess: null };
    });
    expect(systemProblems(s, NOW)[0]?.text).toContain("can't be read");
    expect(backupSummary(s.backups, NOW)).toBe("Unknown");
  });

  it("has a sentence for every problem code the scripts can store", () => {
    expect([...BACKUP_PROBLEM_CODES]).toEqual([...BACKUP_PROBLEMS]);
    for (const code of BACKUP_PROBLEM_CODES)
      expect(backupProblemText(code).length).toBeGreaterThan(10);
  });

  it("says how long ago in plain words", () => {
    expect(ago(NOW.toISOString(), NOW)).toBe("just now");
    expect(ago(hoursBefore(NOW, 0.2), NOW)).toBe("12 minutes ago");
    expect(ago(hoursBefore(NOW, 1), NOW)).toBe("1 hour ago");
    expect(ago(hoursBefore(NOW, 49), NOW)).toBe("2 days ago");
  });
});
