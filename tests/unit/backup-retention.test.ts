// Backup retention and recognition (P16-03, ADR-134): which old backups may be removed, and
// that nothing but complete backups of the same installation is ever a candidate.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recognisedBackups } from "../../scripts/lib/backup-core.ts";
import { classifyBackupError } from "../../scripts/lib/backup-format.ts";
import { BACKUP_NAME, RECOVER_ASIDE_PREFIX } from "../../scripts/lib/backup-format.ts";
import { copyTree } from "../../scripts/lib/proc.ts";
import { planRetention, weekKey, type RetentionCandidate } from "../../scripts/lib/retention.ts";

const DAY = 86_400_000;
const at = (iso: string, name?: string): RetentionCandidate => {
  const createdAt = new Date(iso);
  return { name: name ?? backupName(createdAt), createdAt };
};
const backupName = (d: Date) =>
  `poiesiscodex-${d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z")}`;

/** One backup a day at 03:00 UTC for `days` days, ending on `last`. */
function daily(last: string, days: number): RetentionCandidate[] {
  const end = new Date(last).getTime();
  return Array.from({ length: days }, (_, i) => at(new Date(end - i * DAY).toISOString()));
}

describe("retention: 7 daily, 4 weekly, 6 monthly", () => {
  it("keeps everything while there are only a few backups", () => {
    const plan = planRetention(daily("2026-12-20T03:00:00Z", 5));
    expect(plan.remove).toEqual([]);
    expect(plan.keep).toHaveLength(5);
  });

  it("after a year of daily backups keeps 7 days, then weeks, then months", () => {
    const all = daily("2026-12-20T03:00:00Z", 365);
    const plan = planRetention(all);
    const kept = plan.keep.map((name) =>
      all
        .find((c) => c.name === name)
        ?.createdAt.toISOString()
        .slice(0, 10),
    );
    // Newest first: the last 7 days…
    expect(kept.slice(0, 7)).toEqual([
      "2026-12-20",
      "2026-12-19",
      "2026-12-18",
      "2026-12-17",
      "2026-12-16",
      "2026-12-15",
      "2026-12-14",
    ]);
    // …the newest of each of the last 4 ISO weeks (2026-12-20 is a Sunday: weeks end on Sundays,
    // so weeks 51 and 50 are already kept by the daily rule) and of the last 6 months.
    expect(kept).toEqual(
      expect.arrayContaining([
        "2026-12-13",
        "2026-12-06",
        "2026-11-30",
        "2026-10-31",
        "2026-09-30",
        "2026-08-31",
        "2026-07-31",
      ]),
    );
    expect(plan.keep.length).toBeLessThanOrEqual(7 + 4 + 6);
    expect(plan.keep.length + plan.remove.length).toBe(365);
    // Nothing older than six months survives.
    for (const date of kept) expect(date && date >= "2026-07-01").toBe(true);
  });

  it("keeps only the newest backup of a day when several were made", () => {
    const plan = planRetention([
      at("2026-12-20T03:00:00Z"),
      at("2026-12-20T12:00:00Z"),
      at("2026-12-20T18:30:00Z"),
      at("2026-12-19T03:00:00Z"),
    ]);
    expect(plan.remove).toEqual(["poiesiscodex-20261220T120000Z", "poiesiscodex-20261220T030000Z"]);
  });

  it("always keeps the newest backup, however old", () => {
    const plan = planRetention([at("2020-01-01T03:00:00Z")], { daily: 0, weekly: 0, monthly: 0 });
    expect(plan.keep).toEqual(["poiesiscodex-20200101T030000Z"]);
  });

  it("uses ISO weeks", () => {
    expect(weekKey(new Date("2026-12-20T03:00:00Z"))).toBe("2026-W51");
    expect(weekKey(new Date("2026-12-21T03:00:00Z"))).toBe("2026-W52");
    expect(weekKey(new Date("2027-01-01T03:00:00Z"))).toBe("2026-W53");
    expect(weekKey(new Date("2027-01-04T03:00:00Z"))).toBe("2027-W01");
  });
});

describe("which folders count as backups of this installation", () => {
  let root = "";

  async function backup(
    name: string,
    manifest: object | string | null,
    files = ["SHA256SUMS", "db.dump"],
  ) {
    const dir = path.join(root, name);
    await mkdir(dir, { recursive: true });
    if (manifest !== null) {
      await writeFile(
        path.join(dir, "manifest.json"),
        typeof manifest === "string" ? manifest : JSON.stringify(manifest),
      );
    }
    for (const file of files) await writeFile(path.join(dir, file), "x");
  }
  const good = (createdAt: string, stack = "poiesiscodex") => ({
    format: "poiesiscodex-backup",
    createdAt,
    stack,
    database: { file: "db.dump" },
  });

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "poiesis-retention-"));
    await backup("poiesiscodex-20261219T030000Z", good("2026-12-19T03:00:00Z"));
    await backup("poiesiscodex-20261219T120000Z", {
      ...good("2026-12-19T12:00:00Z"),
      purpose: "routine",
    });
    // Kept until the owner removes them (P16-04): the way back from an upgrade or recovery.
    await backup("poiesiscodex-20261219T150000Z", {
      ...good("2026-12-19T15:00:00Z"),
      purpose: "pre-upgrade",
    });
    await backup("poiesiscodex-20261219T160000Z", {
      ...good("2026-12-19T16:00:00Z"),
      purpose: "pre-recover",
    });
    await backup("poiesiscodex-20261220T030000Z", good("2026-12-20T03:00:00Z"));
    // Never candidates:
    await backup("poiesiscodex-20261218T030000Z.partial", good("2026-12-18T03:00:00Z"));
    await backup("poiesiscodex-20261217T030000Z", good("2026-12-17T03:00:00Z", "development"));
    await backup(
      "poiesiscodex-20261216T030000Z",
      good("2026-12-16T03:00:00Z", "poiesiscodex-rehearsal-x"),
    );
    await backup("poiesiscodex-20261215T030000Z", good("2026-12-15T03:00:00Z"), ["db.dump"]);
    await backup("poiesiscodex-20261214T030000Z", good("2026-12-14T03:00:00Z"), ["SHA256SUMS"]);
    await backup("poiesiscodex-20261213T030000Z", null);
    await backup("poiesiscodex-20261212T030000Z", "{ not json");
    await backup("poiesiscodex-20261211T030000Z", {
      ...good("2026-12-11T03:00:00Z"),
      format: "other",
    });
    await backup("poiesiscodex-20261210T030000Z", { ...good("not a date") });
    await backup("my-novel-notes", good("2026-12-10T03:00:00Z"));
    await writeFile(path.join(root, "poiesiscodex-20261209T030000Z"), "a file, not a folder");
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("finds only complete backups with a valid manifest from the same installation", async () => {
    const found = await recognisedBackups(root, "poiesiscodex");
    expect(found.map((c) => c.name)).toEqual([
      "poiesiscodex-20261219T030000Z",
      "poiesiscodex-20261219T120000Z",
      "poiesiscodex-20261220T030000Z",
    ]);
    expect((await recognisedBackups(root, "development")).map((c) => c.name)).toEqual([
      "poiesiscodex-20261217T030000Z",
    ]);
  });

  it("never offers a backup taken before an upgrade or recovery for removal (P16-04)", async () => {
    const names = (await recognisedBackups(root, "poiesiscodex")).map((c) => c.name);
    expect(names).not.toContain("poiesiscodex-20261219T150000Z");
    expect(names).not.toContain("poiesiscodex-20261219T160000Z");
  });

  it("leaves files a recovery set aside out of a backup (P16-04)", async () => {
    const from = path.join(root, "assets-src");
    const to = path.join(root, "assets-copy");
    await mkdir(path.join(from, "ab", "cd"), { recursive: true });
    await mkdir(path.join(from, ".recover-previous-20261220t030000z", "ab"), { recursive: true });
    await writeFile(path.join(from, "ab", "cd", "one.webp"), "1");
    await writeFile(path.join(from, ".recover-previous-20261220t030000z", "ab", "old.webp"), "0");
    const copied = await copyTree(from, to, (name) => name.startsWith(RECOVER_ASIDE_PREFIX));
    expect(copied.files.map((f) => f.path)).toEqual(["ab/cd/one.webp"]);
  });

  it("names backups the way the database check expects", () => {
    expect(BACKUP_NAME.test("poiesiscodex-20261220T030000Z")).toBe(true);
    expect(BACKUP_NAME.test("poiesiscodex-20261220T030000Z.partial")).toBe(false);
  });
});

describe("several backups a day (Windows edition, ADR-159)", () => {
  it("keeps all of the last two days, and older days as usual", () => {
    const all = [
      "2026-12-24T18:00:00Z",
      "2026-12-24T09:00:00Z",
      "2026-12-22T18:00:00Z",
      "2026-12-22T17:59:00Z",
      "2026-12-22T09:00:00Z",
      "2026-12-21T20:00:00Z",
      "2026-12-21T08:00:00Z",
    ].map((iso) => at(iso));
    const names = (indexes: number[]) => indexes.map((i) => all[i]?.name);
    expect(planRetention(all, undefined, 48).remove).toEqual(names([3, 4, 6]));
    expect(planRetention(all).remove).toEqual(names([1, 3, 4, 6]));
  });
});

describe("why a backup failed", () => {
  const err = (code: string) => Object.assign(new Error("x"), { code });

  it("reads disk errors before the step", () => {
    expect(classifyBackupError(err("ENOSPC"), "dump")).toBe("destination_full");
    expect(classifyBackupError(err("ENOSPC"), "assets")).toBe("destination_full");
    expect(classifyBackupError(err("EACCES"), "destination")).toBe("destination_unwritable");
    expect(classifyBackupError(err("EROFS"), "dump")).toBe("destination_unwritable");
    expect(classifyBackupError(err("ENOENT"), "destination")).toBe("destination_missing");
  });

  it("otherwise names the step", () => {
    expect(classifyBackupError(new Error("pg_dump failed (1)"), "dump")).toBe(
      "database_dump_failed",
    );
    expect(classifyBackupError(err("EIO"), "assets")).toBe("assets_copy_failed");
    expect(classifyBackupError(new Error("?"), "destination")).toBe("unexpected");
  });
});
