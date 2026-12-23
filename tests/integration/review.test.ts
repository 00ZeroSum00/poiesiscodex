import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelLabels from "@/app/api/v1/novels/[novelId]/labels/route.ts";
import * as reviewRoute from "@/app/api/v1/novels/[novelId]/review/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as sceneLifecycle from "@/app/api/v1/scenes/[sceneId]/lifecycle/route.ts";
import * as sceneMove from "@/app/api/v1/scenes/[sceneId]/move/route.ts";
import * as sceneItem from "@/app/api/v1/scenes/[sceneId]/route.ts";
import type { Db } from "@/server/db/client.ts";
import { db } from "@/server/db/client.ts";
import { runOnce } from "@/server/jobs/worker.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { novelReview } from "@/server/services/review/review.ts";
import {
  DEFAULT_REVIEW_OPTIONS,
  appearances,
  outlineOf,
  wordStats,
} from "@/shared/review/analyze.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { ReviewDto } from "@/shared/schemas/review.ts";
import type { ActDto, ChapterDto, LabelDto, SceneDto } from "@/shared/schemas/structure.ts";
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

// Phase 10 review data (REV-001…007, ADR-102): exact totals from a known fixture, results that
// follow edits, archiving and reordering, a useful empty state, privacy, and a fixed number of
// database operations whatever the manuscript size (no prose is read).

let cookie = "";

beforeEach(async () => {
  await resetDb();
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];
const send = (
  handler: Handler,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
  as = cookie,
) =>
  call(
    handler,
    makeRequest("/api/v1/x", {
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

async function drain(): Promise<void> {
  for (let i = 0; i < 500; i++) if ((await runOnce(db)) === null) return;
  throw new Error("jobs did not drain");
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const options = { ...DEFAULT_REVIEW_OPTIONS, wordsPerPage: 250, wordsPerMinute: 230 };

async function novel(title = "Review fixture") {
  return ok<NovelDto>(send(novels.POST, {}, { title }), 201);
}
async function act(novelId: string, title: string) {
  return ok<ActDto>(send(novelActs.POST, { novelId }, { title }), 201);
}
async function chapter(actId: string, title: string) {
  return ok<ChapterDto>(send(actChapters.POST, { actId }, { title }), 201);
}
async function scene(chapterId: string, title: string, afterId?: string) {
  return ok<SceneDto>(
    send(chapterScenes.POST, { chapterId }, { title, ...(afterId ? { afterId } : {}) }),
    201,
  );
}
async function write(sceneId: string, text: string) {
  await ok(
    send(
      sceneContent.PUT,
      { sceneId },
      {
        expectedVersion: 0,
        clientId: "tab-review0001",
        schemaVersion: 1,
        doc: { type: "doc", content: [p(text)] },
      },
      "PUT",
    ),
  );
}
const review = (novelId: string, as = cookie) =>
  send(reviewRoute.GET, { novelId }, undefined, "GET", as);

/** Words in a synthetic sentence: "w w w …" with n words. */
const wordsOf = (n: number, lead = "") =>
  [lead, ...Array.from({ length: n }, () => "w")].filter(Boolean).join(" ");

describe("review data", () => {
  it("gives exact totals and appearances for a known fixture", async () => {
    const n = await novel();
    const a1 = await act(n.id, "Arrival");
    const c1 = await chapter(a1.id, "");
    const s1 = await scene(c1.id, "Dock");
    const s2 = await scene(c1.id, "Stairs", s1.id);
    const s3 = await scene(c1.id, "Empty", s2.id);
    const a2 = await act(n.id, "");
    const c2 = await chapter(a2.id, "Storm");
    const s4 = await scene(c2.id, "Lamp");

    const nell = await ok<EntryDto>(
      send(
        novelCodex.POST,
        { novelId: n.id },
        { type: "character", name: "Nell Ward", aliases: ["Nell"] },
      ),
      201,
    );
    const tom = await ok<EntryDto>(
      send(novelCodex.POST, { novelId: n.id }, { type: "character", name: "Tom Pike" }),
      201,
    );
    const bell = await ok<EntryDto>(
      send(novelCodex.POST, { novelId: n.id }, { type: "subplot", name: "Lost bell" }),
      201,
    );
    const label = await ok<LabelDto>(
      send(novelLabels.POST, { novelId: n.id }, { name: "Clue", color: "ochre" }),
      201,
    );

    // s1: 10 words naming Nell twice; s2: 20 words naming Tom once; s3: none; s4: 7 words.
    await write(s1.id, `Nell met Nell ${wordsOf(7)}`);
    await write(s2.id, `Tom Pike ${wordsOf(18)}`);
    await write(s4.id, wordsOf(7));
    await ok(
      send(
        sceneItem.PATCH,
        { sceneId: s4.id },
        {
          expectedVersion: s4.version,
          povEntryId: nell.id,
          referenceIds: [bell.id],
          labelIds: [label.id],
        },
        "PATCH",
      ),
    );
    await drain();

    const data = await ok<ReviewDto>(review(n.id));
    expect(data.index).toEqual({ pending: 0, failed: 0, stale: 0, sceneIds: [] });
    const outline = outlineOf(data);
    expect(wordStats(outline, options)).toEqual({
      words: 37,
      acts: 2,
      chapters: 2,
      scenes: 4,
      pages: 1,
      minutes: 1,
      emptyScenes: 1,
      sceneWords: { min: 7, max: 20, mean: 12, median: 10 },
    });
    expect(outline.acts.map((a) => [a.name, a.words])).toEqual([
      ["Arrival", 30],
      ["Act 2", 7],
    ]);
    expect(outline.chapters.map((c) => [c.name, c.words])).toEqual([
      ["Chapter 1", 30],
      ["Storm", 7],
    ]);
    expect(outline.scenes.map((s) => s.id)).toEqual([s1.id, s2.id, s3.id, s4.id]);

    const rows = appearances(data, outline, { countDetected: true });
    const byName = Object.fromEntries(rows.map((r) => [r.entry.name, r]));
    expect(byName["Nell Ward"]).toMatchObject({
      scenes: 2,
      manualScenes: 1,
      detectedScenes: 1,
      mentions: 2,
      firstPosition: 1,
      lastPosition: 4,
    });
    expect(byName["Tom Pike"]).toMatchObject({
      scenes: 1,
      manualScenes: 0,
      detectedScenes: 1,
      mentions: 1,
    });
    expect(byName["Lost bell"]).toMatchObject({ scenes: 1, manualScenes: 1, detectedScenes: 0 });
    expect(data.structure.acts[1]?.chapters[0]?.scenes[0]?.labelIds).toEqual([label.id]);
    expect(tom.id).toBeTruthy();

    // Pending index work is reported, scene by scene.
    await ok(
      send(
        sceneContent.PUT,
        { sceneId: s2.id },
        {
          expectedVersion: 1,
          clientId: "tab-review0001",
          schemaVersion: 1,
          doc: { type: "doc", content: [p("Changed text")] },
        },
        "PUT",
      ),
    );
    const pending = await ok<ReviewDto>(review(n.id));
    expect(pending.index).toMatchObject({ pending: 1, failed: 0, sceneIds: [s2.id] });
    await drain();
    const after = await ok<ReviewDto>(review(n.id));
    expect(after.index.pending).toBe(0);
    expect(wordStats(outlineOf(after), options).words).toBe(19);
    expect(
      appearances(after, outlineOf(after), { countDetected: true }).find(
        (r) => r.entry.id === tom.id,
      )?.scenes,
    ).toBe(0);
  });

  it("follows archiving and reordering; an empty novel has zero totals", async () => {
    const n = await novel();
    const a = await act(n.id, "One");
    const c = await chapter(a.id, "");
    const first = await scene(c.id, "First");
    const second = await scene(c.id, "Second", first.id);
    await write(first.id, wordsOf(5));
    await write(second.id, wordsOf(3));

    // Reorder: second before first.
    await ok(
      send(
        sceneMove.POST,
        { sceneId: second.id },
        { expectedVersion: second.version, parentId: c.id, afterId: null },
      ),
    );
    let data = await ok<ReviewDto>(review(n.id));
    expect(outlineOf(data).scenes.map((s) => s.name)).toEqual(["Second", "First"]);

    // Archive: its words and scene leave the totals.
    const moved = data.structure.acts[0]?.chapters[0]?.scenes[0];
    await ok(
      send(
        sceneLifecycle.POST,
        { sceneId: second.id },
        { action: "archive", expectedVersion: moved?.version ?? 0 },
      ),
    );
    data = await ok<ReviewDto>(review(n.id));
    expect(wordStats(outlineOf(data), options)).toMatchObject({ words: 5, scenes: 1 });

    const empty = await novel("Empty");
    const none = await ok<ReviewDto>(review(empty.id));
    expect(wordStats(outlineOf(none), options)).toEqual({
      words: 0,
      acts: 0,
      chapters: 0,
      scenes: 0,
      pages: 0,
      minutes: 0,
      emptyScenes: 0,
      sceneWords: null,
    });
    expect(none.entries).toEqual([]);
  });

  it("is private to the workspace", async () => {
    const n = await novel();
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect((await review(n.id, other)).status).toBe(404);
  });

  it("uses the same number of database operations for 3 or 30 scenes and never reads prose", async () => {
    const counted = async (sceneCount: number) => {
      const n = await novel(`Size ${String(sceneCount)}`);
      const a = await act(n.id, "A");
      const c = await chapter(a.id, "C");
      let after: string | undefined;
      for (let i = 0; i < sceneCount; i++) {
        const s = await scene(c.id, `S${String(i)}`, after);
        after = s.id;
        await write(s.id, `Nell ${wordsOf(3)}`);
      }
      await ok(send(novelCodex.POST, { novelId: n.id }, { type: "character", name: "Nell" }), 201);
      await drain();
      const ops: string[] = [];
      const client = db.$extends({
        query: {
          $allOperations({ model, operation, args, query }) {
            ops.push(`${model ?? "raw"}.${operation}`);
            const text = JSON.stringify(args);
            if (model === "SceneContent" || /"doc":true/.test(text))
              ops.push(`READS-PROSE:${model ?? ""}`);
            return query(args);
          },
        },
      }) as unknown as Db;
      const owner = await db.user.findFirstOrThrow({ where: { email: OWNER.email } });
      const membership = await db.membership.findFirstOrThrow({ where: { userId: owner.id } });
      const actor: Actor = {
        userId: owner.id,
        role: owner.role,
        sessionId: "review-test",
        workspace: { id: membership.workspaceId, role: membership.role },
      };
      const data = await novelReview(client, actor, n.id);
      expect(outlineOf(data).scenes).toHaveLength(sceneCount);
      return ops;
    };
    const small = await counted(3);
    const large = await counted(30);
    expect(small.length).toBeGreaterThanOrEqual(4);
    expect(large.length).toBe(small.length);
    expect(large.filter((op) => op.startsWith("READS-PROSE"))).toEqual([]);
  });
});
