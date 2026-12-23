import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordAudit } from "@/server/audit/audit.ts";
import { db } from "@/server/db/client.ts";
import { uploadLibraryAsset } from "@/server/services/assets/library.ts";
import { createFeature, createLayer } from "@/server/services/atlas/maps.ts";
import { createCalendar } from "@/server/services/chronology/calendars.ts";
import { createEvent } from "@/server/services/chronology/events.ts";
import { createEntry } from "@/server/services/codex/entries.ts";
import { createRelation } from "@/server/services/codex/relations.ts";
import { createNovel } from "@/server/services/library/novels.ts";
import { featureCreateSchema, layerCreateSchema } from "@/shared/schemas/atlas.ts";
import { calendarCreateSchema, eventCreateSchema } from "@/shared/schemas/chronology.ts";
import { entryCreateSchema, relationCreateSchema } from "@/shared/schemas/codex.ts";
import { novelCreateSchema } from "@/shared/schemas/library.ts";
import { assetRoot } from "@/server/services/assets/storage.ts";
import { updatePreferences } from "@/server/services/preferences/preferences.ts";
import { uploadResearch } from "@/server/services/research/library.ts";
import sharp from "sharp";
import { createOwner } from "../integration/helpers.ts";
import { recreateAndMigrate } from "../support/test-database.ts";

// Operational test (FND-015/016, Phase 1 gate "basic restore proven"): back up a
// disposable database with real rows and asset files, then restore it into an isolated
// Compose project and verify counts and hashes. Requires Docker and the dev database.

let work = "";
let assets = "";
let backupDir = "";

function node(args: string[]) {
  const result = spawnSync(process.execPath, args, {
    env: { ...process.env },
    encoding: "utf8",
    timeout: 240_000,
  });
  return { code: result.status, out: `${result.stdout}\n${result.stderr}` };
}

beforeAll(async () => {
  await recreateAndMigrate(process.env.DATABASE_URL ?? "");
  work = await mkdtemp(path.join(tmpdir(), "poiesis-ops-"));
  assets = path.join(work, "assets");
  await mkdir(path.join(assets, "ws1", "covers"), { recursive: true });
  await writeFile(
    path.join(assets, "ws1", "covers", "cover.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
  );
  await writeFile(path.join(assets, "ws1", "notes.txt"), "Synthetic asset for backup testing.\n");
  await writeFile(path.join(assets, "readme.md"), "# synthetic\n");

  const { userId, workspaceId } = await createOwner();
  // A real library image and research document (P13-08), written by the app's own services,
  // then placed in the folder being backed up.
  const actor = {
    userId,
    role: "owner" as const,
    sessionId: "ops",
    workspace: { id: workspaceId, role: "owner" as const },
  };
  const image = await sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: 20, g: 90, b: 140 } },
  })
    .png()
    .toBuffer();
  const map = await uploadLibraryAsset(db, actor, {
    file: image,
    originalName: "harbour.png",
    fields: {
      title: "Harbour",
      caption: "",
      altText: "",
      folder: "",
      tags: [],
      isMap: true,
      scope: { level: "account" },
    },
  });
  // The Phase 14 story world (P14-09): a calendar, an event, a map layer and marker, a family link.
  const novel = await createNovel(db, actor, novelCreateSchema.parse({ title: "Tide book" }));
  const [mum, kid] = await Promise.all(
    ["Mum", "Kid"].map((name) =>
      createEntry(db, actor, novel.id, entryCreateSchema.parse({ type: "character", name })),
    ),
  );
  await createRelation(
    db,
    actor,
    mum?.id ?? "",
    relationCreateSchema.parse({ targetId: kid?.id, family: "parent_biological" }),
  );
  const calendar = await createCalendar(
    db,
    actor,
    novel.id,
    calendarCreateSchema.parse({
      name: "Tide reckoning",
      months: [{ name: "Ebb", days: 30 }],
      eras: [{ name: "First", label: "", startYear: 1, backward: false }],
    }),
  );
  await createEvent(
    db,
    actor,
    novel.id,
    eventCreateSchema.parse({
      title: "Kid is born",
      kind: "birth",
      calendarId: calendar.id,
      start: { year: 3, month: 1, day: 9 },
    }),
  );
  const atlas = await createLayer(db, actor, map.id, layerCreateSchema.parse({ name: "Towns" }));
  await createFeature(
    db,
    actor,
    map.id,
    featureCreateSchema.parse({
      kind: "marker",
      label: "Harbour light",
      layerId: atlas.layers[0]?.id ?? null,
      points: [{ x: 0.25, y: 0.75 }],
    }),
  );
  await uploadResearch(db, actor, {
    file: Buffer.from("# Tide notes\n\nSynthetic research for backup testing.\n"),
    originalName: "tides.md",
    fields: {
      title: "Tide notes",
      author: "",
      publisher: "",
      year: "",
      url: "",
      notes: "",
      aiUse: "never",
      scope: { level: "account" },
    },
  });
  await cp(path.join(assetRoot(), workspaceId), path.join(assets, workspaceId), {
    recursive: true,
  });
  await updatePreferences(
    db,
    { userId, role: "owner", sessionId: "ops", workspace: null },
    { expectedVersion: 1, theme: "dark" },
  );
  await recordAudit(db, { actorId: userId, action: "auth.sign_in" });
}, 120_000);

afterAll(async () => {
  await db.$disconnect();
  if (work) await rm(work, { recursive: true, force: true });
});

describe("backup", () => {
  it("writes a dump, asset copies and a manifest whose counts match the database", async () => {
    const result = node(["scripts/backup.ts", "--out", work, "--assets", assets]);
    expect(result.code, result.out).toBe(0);
    const entries = (await readdir(work)).filter((name) => name.startsWith("poiesiscodex-"));
    expect(entries).toHaveLength(1);
    backupDir = path.join(work, entries[0] ?? "");

    const manifest = JSON.parse(await readFile(path.join(backupDir, "manifest.json"), "utf8")) as {
      tableCounts: Record<string, number>;
      migrations: string[];
      assets: { files: { path: string }[] };
    };
    expect(manifest.tableCounts.User).toBe(1);
    expect(manifest.tableCounts.Workspace).toBe(1);
    expect(manifest.tableCounts.AuditEvent).toBe(await db.auditEvent.count());
    expect(manifest.migrations.length).toBeGreaterThanOrEqual(2);
    expect(manifest.tableCounts.LibraryAsset).toBe(1);
    expect(manifest.tableCounts.ResearchDocument).toBe(1);
    expect(manifest.tableCounts).toMatchObject({
      StoryCalendar: 1,
      StoryEvent: 1,
      MapLayer: 1,
      MapFeature: 1,
    });
    expect(manifest.tableCounts.CodexRelation).toBe(
      await db.codexRelation.count({ where: { family: "parent_biological" } }),
    );
    const files = manifest.assets.files.map((f) => f.path.replaceAll("\\", "/")).sort();
    expect(files.filter((f) => !f.includes("/") || f.startsWith("ws1/"))).toEqual([
      "readme.md",
      "ws1/covers/cover.png",
      "ws1/notes.txt",
    ]);
    // The image's three sizes and the research document's file, as uploaded.
    const library = files.filter((f) => !f.startsWith("ws1/") && f.includes("/"));
    expect(library.map((f) => path.posix.basename(f)).sort()).toEqual([
      "original.webp",
      "preview.webp",
      "source.bin",
      "thumb.webp",
    ]);
    const sums = await readFile(path.join(backupDir, "SHA256SUMS"), "utf8");
    expect(sums.trim().split("\n")).toHaveLength(8);
    // No partial folder left behind, and no secrets copied.
    expect((await readdir(work)).some((name) => name.endsWith(".partial"))).toBe(false);
    expect(await readdir(backupDir)).not.toContain(".env");

    // P16-03: the run is recorded for Settings → System, after the snapshot, so the backup
    // doesn't contain its own unfinished record.
    expect(manifest.tableCounts.BackupRun).toBe(0);
    const runs = await db.backupRun.findMany();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      source: "development",
      status: "succeeded",
      name: entries[0],
      files: 7,
      removed: 0,
      problem: null,
    });
    expect(Number(runs[0]?.bytes)).toBeGreaterThan(0);
    expect(runs[0]?.finishedAt).not.toBeNull();
  }, 120_000);

  it("records a failed dump with its reason and leaves no partial folder (P16-03)", async () => {
    const failed = path.join(work, "failed");
    const result = node([
      "scripts/backup.ts",
      "--out",
      failed,
      "--assets",
      assets,
      "--compose-file",
      "no-such-compose.yaml",
    ]);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/BACKUP FAILED \[database_dump_failed\]/);
    expect(await readdir(failed)).toEqual([]);
    const last = await db.backupRun.findFirstOrThrow({ orderBy: { startedAt: "desc" } });
    expect(last).toMatchObject({ status: "failed", problem: "database_dump_failed", name: null });
  }, 120_000);
});

describe("persistence (Phase 1 gate)", () => {
  it("data survives a database container restart", async () => {
    const before = { users: await db.user.count(), audit: await db.auditEvent.count() };
    const prefs = await db.userPreference.findFirstOrThrow();
    await db.$disconnect();
    const restart = spawnSync("docker", ["compose", "-f", "compose.dev.yaml", "restart", "db"], {
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(restart.status, restart.stderr).toBe(0);
    const wait = spawnSync(
      "docker",
      ["compose", "-f", "compose.dev.yaml", "up", "-d", "--wait", "db"],
      {
        encoding: "utf8",
        timeout: 120_000,
      },
    );
    expect(wait.status, wait.stderr).toBe(0);
    expect({ users: await db.user.count(), audit: await db.auditEvent.count() }).toEqual(before);
    expect(await db.userPreference.findFirstOrThrow()).toMatchObject({
      theme: prefs.theme,
      version: prefs.version,
    });
  }, 180_000);
});

describe("restore", () => {
  it("refuses a backup whose files no longer match their checksums", async () => {
    const tampered = `${backupDir}-tampered`;
    await cp(backupDir, tampered, { recursive: true });
    await writeFile(path.join(tampered, "assets", "ws1", "notes.txt"), "changed\n");
    const result = node(["scripts/restore.ts", tampered, "--port", "5436", "--cleanup"]);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/asset checksum mismatch: ws1\/notes\.txt/);
    // Fails before any container is started.
    expect(result.out).not.toMatch(/Starting isolated database/);
  }, 60_000);

  it("restores into an isolated project and verifies counts, migrations, owner and asset hashes", async () => {
    const result = node(["scripts/restore.ts", backupDir, "--port", "5436", "--cleanup"]);
    expect(result.code, result.out).toBe(0);
    expect(result.out).toMatch(/RESTORE VERIFIED/);
    expect(result.out).toMatch(/owner account with password: present/);
    const summaryLine = result.out.split("\n").find((line) => line.includes("RESTORE_SUMMARY"));
    const summary = JSON.parse(summaryLine?.split("RESTORE_SUMMARY ")[1] ?? "{}") as {
      project: string;
      assets: number;
    };
    expect(summary.project).toMatch(/^poiesiscodex-restore-/);
    expect(summary.assets).toBe(7);

    // The throwaway project was removed and the dev database is untouched and running.
    const ps = spawnSync("docker", ["ps", "--format", "{{.Names}}"], { encoding: "utf8" }).stdout;
    expect(ps).not.toContain(summary.project);
    expect(ps).toContain("poiesiscodex-dev-db-1");
    expect(await db.user.count()).toBe(1);
  }, 240_000);
});
