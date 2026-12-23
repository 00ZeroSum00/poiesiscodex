import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryLifecycle from "@/app/api/v1/codex/entries/[entryId]/lifecycle/route.ts";
import * as history from "@/app/api/v1/novels/[novelId]/history/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as retention from "@/app/api/v1/retention/route.ts";
import * as retentionPreview from "@/app/api/v1/retention/preview/route.ts";
import * as retentionPrune from "@/app/api/v1/retention/prune/route.ts";
import { db } from "@/server/db/client.ts";
import { runOnce } from "@/server/jobs/worker.ts";
import { scheduleMaintenance } from "@/server/jobs/handlers.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";
import type {
  HistoryDto,
  RetentionDto,
  RetentionPreviewDto,
  RevisionCounts,
} from "@/shared/schemas/history.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
import {
  OTHER,
  OWNER,
  call,
  createOtherWorkspace,
  createOwner,
  makeRequest,
  resetDb,
  signIn,
} from "./helpers.ts";

// Revision retention (RVN-004, ADR-111) and History and storage (RVN-006, ADR-112).

const DAY = 24 * 60 * 60 * 1000;
let cookie = "";
let workspaceId = "";
let ownerId = "";

beforeEach(async () => {
  await resetDb();
  ({ workspaceId, userId: ownerId } = await createOwner());
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];
const send = (
  handler: Handler,
  path: string,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
  as = cookie,
) =>
  call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie: as,
    }),
    params,
  );

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

const DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
};

async function sceneIn(novelId: string): Promise<SceneDto> {
  const act = await ok<ActDto>(send(novelActs.POST, "/x", { novelId }, { title: "A" }), 201);
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, "/x", { actId: act.id }, { title: "C" }),
    201,
  );
  return ok<SceneDto>(
    send(chapterScenes.POST, "/x", { chapterId: chapter.id }, { title: "S" }),
    201,
  );
}

/** Scene revisions with the given ages in days (newest first does not matter). */
async function sceneRevisions(
  ws: string,
  novelId: string,
  sceneId: string,
  rows: { age: number; reason?: string; label?: string }[],
  now: Date,
) {
  await db.sceneRevision.createMany({
    data: rows.map((row, i) => ({
      id: crypto.randomUUID(),
      workspaceId: ws,
      novelId,
      sceneId,
      doc: DOC,
      schemaVersion: 1,
      contentVersion: i + 1,
      wordCount: 1,
      reason: (row.reason ?? "periodic") as "periodic",
      label: row.label ?? "",
      createdAt: new Date(now.getTime() - row.age * DAY),
    })),
  });
}

const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ age: from + i }));

async function fixture(now: Date) {
  const novel = await ok<NovelDto>(send(novels.POST, "/x", {}, { title: "Kept" }), 201);
  const scene = await sceneIn(novel.id);
  // 30 automatic revisions 100–129 days old: the newest 20 stay, 10 may go.
  // Protected ones, all older: a checkpoint, a labelled automatic one, safety copies.
  await sceneRevisions(
    workspaceId,
    novel.id,
    scene.id,
    [
      ...range(100, 30),
      { age: 400, reason: "checkpoint", label: "Draft one" },
      { age: 401, label: "Before the rewrite" },
      { age: 402, reason: "before_restore" },
      { age: 403, reason: "imported", label: "Imported" },
      { age: 404, reason: "before_ai" },
    ],
    now,
  );
  const entry = await ok<EntryDto>(
    send(novelCodex.POST, "/x", { novelId: novel.id }, { type: "character", name: "Mira" }),
    201,
  );
  // 25 automatic entry revisions 40–64 days old: 5 may go at 30 days, none at 90.
  await db.codexEntryRevision.createMany({
    data: range(40, 25).map((row, i) => ({
      id: crypto.randomUUID(),
      workspaceId,
      entryId: entry.id,
      snapshot: {},
      entryVersion: i + 1,
      reason: "periodic" as const,
      label: "",
      createdAt: new Date(now.getTime() - row.age * DAY),
    })),
  });
  return { novel, scene, entry };
}

describe("revision retention", () => {
  it("keeps everything by default, previews exactly what a rule would remove, and asks for confirmation", async () => {
    const now = new Date();
    await fixture(now);
    const before = await db.sceneRevision.count();
    const setting = await ok<RetentionDto>(send(retention.GET, "/x", {}));
    expect(setting).toMatchObject({ days: null, canChange: true });

    // The daily job does nothing until the owner opts in.
    await scheduleMaintenance(db, now);
    while ((await runOnce(db, { workerId: "test" })) !== null) {
      // drain
    }
    expect(await db.sceneRevision.count()).toBe(before);

    const preview90 = await ok<RetentionPreviewDto>(send(retentionPreview.GET, "/x?days=90", {}));
    expect(preview90.removable).toEqual({ scenes: 10, entries: 0, snippets: 0, total: 10 });
    const preview30 = await ok<RetentionPreviewDto>(send(retentionPreview.GET, "/x?days=30", {}));
    expect(preview30.removable).toEqual({ scenes: 10, entries: 5, snippets: 0, total: 15 });
    const preview365 = await ok<RetentionPreviewDto>(send(retentionPreview.GET, "/x?days=365", {}));
    expect(preview365.removable.total).toBe(0);
    expect(await db.sceneRevision.count()).toBe(before);

    // Turning it on needs a confirmation and the version shown.
    expect(
      (
        await send(
          retention.PUT,
          "/x",
          {},
          { expectedVersion: setting.workspaceVersion, days: 90 },
          "PUT",
        )
      ).status,
    ).toBe(400);
    expect(
      (await send(retention.PUT, "/x", {}, { expectedVersion: 99, days: 90, confirm: true }, "PUT"))
        .status,
    ).toBe(409);
    const on = await ok<RetentionDto>(
      send(
        retention.PUT,
        "/x",
        {},
        { expectedVersion: setting.workspaceVersion, days: 90, confirm: true },
        "PUT",
      ),
    );
    expect(on.days).toBe(90);
  });

  it("removes only old automatic revisions beyond the newest 20, never protected ones, and only where opted in", async () => {
    const now = new Date();
    const { scene } = await fixture(now);
    // Another workspace with the same old revisions but no rule: untouched.
    const other = await createOtherWorkspace();
    const otherCookie = await signIn(OTHER.email, OTHER.password);
    const theirs = await ok<NovelDto>(
      send(novels.POST, "/x", {}, { title: "Theirs" }, "POST", otherCookie),
      201,
    );
    const theirScene = await (async () => {
      const act = await ok<ActDto>(
        send(novelActs.POST, "/x", { novelId: theirs.id }, { title: "A" }, "POST", otherCookie),
        201,
      );
      const chapter = await ok<ChapterDto>(
        send(actChapters.POST, "/x", { actId: act.id }, { title: "C" }, "POST", otherCookie),
        201,
      );
      return ok<SceneDto>(
        send(
          chapterScenes.POST,
          "/x",
          { chapterId: chapter.id },
          { title: "S" },
          "POST",
          otherCookie,
        ),
        201,
      );
    })();
    await sceneRevisions(other.workspaceId, theirs.id, theirScene.id, range(100, 30), now);

    const setting = await ok<RetentionDto>(send(retention.GET, "/x", {}));
    await ok(
      send(
        retention.PUT,
        "/x",
        {},
        { expectedVersion: setting.workspaceVersion, days: 90, confirm: true },
        "PUT",
      ),
    );
    await scheduleMaintenance(db, now);
    while ((await runOnce(db, { workerId: "test" })) !== null) {
      // drain
    }
    const left = await db.sceneRevision.findMany({
      where: { sceneId: scene.id },
      select: { reason: true, label: true, createdAt: true },
    });
    expect(left).toHaveLength(25);
    const ages = left
      .filter((r) => r.reason === "periodic" && r.label === "")
      .map((r) => Math.round((now.getTime() - r.createdAt.getTime()) / DAY));
    expect(Math.max(...ages)).toBe(119);
    expect(left.map((r) => r.reason).sort()).toEqual(
      expect.arrayContaining(["checkpoint", "before_restore", "imported", "before_ai"]),
    );
    expect(left.some((r) => r.label === "Before the rewrite")).toBe(true);
    expect(await db.sceneRevision.count({ where: { sceneId: theirScene.id } })).toBe(30);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "revisions.prune" } });
    expect(audit.metadata).toMatchObject({ days: 90, trigger: "schedule", scenes: 10, total: 10 });

    // "Remove now" applies a shorter rule once, after confirmation; the other user cannot.
    expect((await send(retentionPrune.POST, "/x", {}, { days: 30 }, "POST")).status).toBe(400);
    expect(
      (await send(retentionPrune.POST, "/x", {}, { days: 30, confirm: true }, "POST", otherCookie))
        .status,
    ).toBe(200);
    expect(await db.sceneRevision.count({ where: { sceneId: theirScene.id } })).toBe(20);
    const removed = await ok<RevisionCounts>(
      send(retentionPrune.POST, "/x", {}, { days: 30, confirm: true }, "POST"),
    );
    expect(removed).toEqual({ scenes: 0, entries: 5, snippets: 0, total: 5 });
  });
});

describe("history and storage", () => {
  it("lists revision counts, archived items, imports and the rule for one novel", async () => {
    const now = new Date();
    const { novel, entry } = await fixture(now);
    await ok(
      send(
        entryLifecycle.POST,
        "/x",
        { entryId: entry.id },
        { action: "archive", expectedVersion: entry.version },
        "POST",
      ),
    );
    await db.chatThread.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId,
        novelId: novel.id,
        userId: ownerId,
        title: "Old chat",
        archivedAt: now,
      },
    });
    const other = await createOtherWorkspace();
    await db.chatThread.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId,
        novelId: novel.id,
        userId: other.userId,
        title: "Not mine",
        archivedAt: now,
      },
    });

    const view = await ok<HistoryDto>(send(history.GET, "/x", { novelId: novel.id }));
    expect(view.revisions).toEqual([
      { kind: "scenes", checkpoints: 2, automatic: 30, safety: 3, total: 35 },
      {
        kind: "entries",
        checkpoints: 0,
        automatic: 25,
        safety: 0,
        total: expect.any(Number) as number,
      },
      { kind: "snippets", checkpoints: 0, automatic: 0, safety: 0, total: 0 },
    ]);
    expect(view.archived.entries.map((e) => e.name)).toEqual(["Mira"]);
    expect(view.archived.chats.map((c) => c.title)).toEqual(["Old chat"]);
    expect(view.imports).toEqual([]);
    expect(view.retention.days).toBeNull();
    const otherCookie = await signIn(OTHER.email, OTHER.password);
    expect(
      (await send(history.GET, "/x", { novelId: novel.id }, undefined, undefined, otherCookie))
        .status,
    ).toBe(404);
  });
});
