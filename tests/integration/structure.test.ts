import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as actDuplicate from "@/app/api/v1/acts/[actId]/duplicate/route.ts";
import * as actLifecycle from "@/app/api/v1/acts/[actId]/lifecycle/route.ts";
import * as actMove from "@/app/api/v1/acts/[actId]/move/route.ts";
import * as actItem from "@/app/api/v1/acts/[actId]/route.ts";
import * as actSplit from "@/app/api/v1/acts/[actId]/split/route.ts";
import * as chapterDuplicate from "@/app/api/v1/chapters/[chapterId]/duplicate/route.ts";
import * as chapterLifecycle from "@/app/api/v1/chapters/[chapterId]/lifecycle/route.ts";
import * as chapterMove from "@/app/api/v1/chapters/[chapterId]/move/route.ts";
import * as chapterItem from "@/app/api/v1/chapters/[chapterId]/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as chapterSplit from "@/app/api/v1/chapters/[chapterId]/split/route.ts";
import * as labelItem from "@/app/api/v1/labels/[labelId]/route.ts";
import * as novelRoute from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelLabels from "@/app/api/v1/novels/[novelId]/labels/route.ts";
import * as structureArchived from "@/app/api/v1/novels/[novelId]/structure/archived/route.ts";
import * as structureRoute from "@/app/api/v1/novels/[novelId]/structure/route.ts";
import * as structureOutline from "@/app/api/v1/novels/[novelId]/structure/outline/route.ts";
import * as structureTemplate from "@/app/api/v1/novels/[novelId]/structure/template/route.ts";
import * as novelLifecycle from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneDuplicate from "@/app/api/v1/scenes/[sceneId]/duplicate/route.ts";
import * as sceneLifecycle from "@/app/api/v1/scenes/[sceneId]/lifecycle/route.ts";
import * as sceneMove from "@/app/api/v1/scenes/[sceneId]/move/route.ts";
import * as sceneItem from "@/app/api/v1/scenes/[sceneId]/route.ts";
import * as templateItem from "@/app/api/v1/templates/[templateId]/route.ts";
import * as templates from "@/app/api/v1/templates/route.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import { REBALANCE_AT } from "@/server/services/library/ranks.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type {
  ActDto,
  ArchivedItemDto,
  ChapterDto,
  LabelDto,
  SceneDto,
  StructureDto,
  TemplateDto,
} from "@/shared/schemas/structure.ts";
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

// Story structure through the real route handlers and PostgreSQL (PLN-001…020, ADR-042,
// ADR-043, MP§11 Phase 3 gate). Synthetic data only.

let cookie = "";

beforeEach(async () => {
  await resetDb();
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

interface Envelope {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

type Handler = Parameters<typeof call>[0];

async function send(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  body?: unknown,
  options: { method?: string; as?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  return call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(options.method ? { method: options.method } : {}),
      cookie: options.as ?? cookie,
      ...(options.headers ? { headers: options.headers } : {}),
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${status}, got ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function fails(response: Promise<Response>, status: number, reasonOrCode: string) {
  const res = await response;
  const body = (await res.json()) as Envelope;
  expect(res.status, JSON.stringify(body)).toBe(status);
  const reason = (body.error.details?.reason as string | undefined) ?? body.error.code;
  expect(reason).toBe(reasonOrCode);
  return body;
}

async function newNovel(title = "Tidewater Oath", as = cookie): Promise<NovelDto> {
  return ok(send(novels.POST, "/api/v1/novels", {}, { title }, { as }), 201);
}

const structure = (novelId: string, as = cookie) =>
  ok<StructureDto>(
    send(structureRoute.GET, `/api/v1/novels/${novelId}/structure`, { novelId }, undefined, { as }),
  );

const archived = (novelId: string) =>
  ok<ArchivedItemDto[]>(
    send(structureArchived.GET, `/api/v1/novels/${novelId}/structure/archived`, { novelId }),
  );

const addAct = (novelId: string, body: Record<string, unknown> = {}) =>
  ok<ActDto>(send(novelActs.POST, `/api/v1/novels/${novelId}/acts`, { novelId }, body), 201);

const addChapter = (actId: string, body: Record<string, unknown> = {}) =>
  ok<ChapterDto>(send(actChapters.POST, `/api/v1/acts/${actId}/chapters`, { actId }, body), 201);

const addScene = (chapterId: string, body: Record<string, unknown> = {}) =>
  ok<SceneDto>(
    send(chapterScenes.POST, `/api/v1/chapters/${chapterId}/scenes`, { chapterId }, body),
    201,
  );

const moveScene = (sceneId: string, body: Record<string, unknown>, as = cookie) =>
  send(sceneMove.POST, `/api/v1/scenes/${sceneId}/move`, { sceneId }, body, { as });

const moveChapter = (chapterId: string, body: Record<string, unknown>) =>
  send(chapterMove.POST, `/api/v1/chapters/${chapterId}/move`, { chapterId }, body);

const moveAct = (actId: string, body: Record<string, unknown>) =>
  send(actMove.POST, `/api/v1/acts/${actId}/move`, { actId }, body);

const patchScene = (sceneId: string, body: Record<string, unknown>, as = cookie) =>
  send(sceneItem.PATCH, `/api/v1/scenes/${sceneId}`, { sceneId }, body, { method: "PATCH", as });

/** Titles in story order: [[act, [[chapter, [scenes]]]]] for readable assertions. */
function outline(s: StructureDto) {
  return s.acts.map((act) => [
    act.title,
    act.chapters.map((ch) => [ch.title, ch.scenes.map((sc) => sc.title)]),
  ]);
}

function sceneIds(s: StructureDto): string[] {
  return s.acts.flatMap((act) => act.chapters.flatMap((ch) => ch.scenes.map((sc) => sc.id)));
}

function findScene(s: StructureDto, id: string): SceneDto {
  const scene = s.acts
    .flatMap((a) => a.chapters.flatMap((c) => c.scenes))
    .find((sc) => sc.id === id);
  if (!scene) throw new Error(`scene ${id} not in structure`);
  return scene;
}

function findChapter(s: StructureDto, id: string): ChapterDto {
  const chapter = s.acts.flatMap((a) => a.chapters).find((c) => c.id === id);
  if (!chapter) throw new Error(`chapter ${id} not in structure`);
  return chapter;
}

/** Builds 3 acts, 10 chapters (4/3/3) and 40 scenes (4 per chapter) — the gate shape. */
async function gateNovel() {
  const novel = await newNovel();
  const plan = [4, 3, 3];
  let sceneNo = 0;
  for (const [a, chapters] of plan.entries()) {
    const act = await addAct(novel.id, { title: `Act ${a + 1}` });
    for (let c = 0; c < chapters; c++) {
      const chapter = await addChapter(act.id, { title: `A${a + 1}C${c + 1}` });
      for (let s = 0; s < 4; s++) {
        sceneNo++;
        await addScene(chapter.id, {
          title: `S${String(sceneNo).padStart(2, "0")}`,
          summary: `Summary ${sceneNo}`,
        });
      }
    }
  }
  return novel;
}

async function noOrphansOrDuplicateRanks(novelId: string) {
  const [dupes] = await db.$queryRaw<{ n: bigint }[]>`
    SELECT
      (SELECT count(*) FROM (SELECT "novelId", rank FROM "Act" WHERE "novelId" = ${novelId}::uuid GROUP BY 1, 2 HAVING count(*) > 1) a)
    + (SELECT count(*) FROM (SELECT "actId", rank FROM "Chapter" WHERE "novelId" = ${novelId}::uuid GROUP BY 1, 2 HAVING count(*) > 1) c)
    + (SELECT count(*) FROM (SELECT "chapterId", rank FROM "Scene" WHERE "novelId" = ${novelId}::uuid GROUP BY 1, 2 HAVING count(*) > 1) s) AS n`;
  expect(Number(dupes?.n)).toBe(0);
  const [orphans] = await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM "Scene" s
    LEFT JOIN "Chapter" c ON c.id = s."chapterId" AND c."novelId" = s."novelId"
    LEFT JOIN "Act" a ON a.id = c."actId" AND a."novelId" = s."novelId"
    WHERE s."novelId" = ${novelId}::uuid AND (c.id IS NULL OR a.id IS NULL)`;
  expect(Number(orphans?.n)).toBe(0);
}

describe("reading and creating (PLN-001, PLN-002)", () => {
  it("rejects unauthenticated access and starts empty", async () => {
    const novel = await newNovel();
    const anon = await call(
      structureRoute.GET,
      makeRequest(`/api/v1/novels/${novel.id}/structure`),
      {
        novelId: novel.id,
      },
    );
    expect(anon.status).toBe(401);
    expect(await structure(novel.id)).toEqual({ novelId: novel.id, acts: [], labels: [] });
  });

  it("inserts at the end by default, first with afterId null, or after a given sibling", async () => {
    const novel = await newNovel();
    const act = await addAct(novel.id, { title: "One" });
    const chapter = await addChapter(act.id, { title: "Ch" });
    const b = await addScene(chapter.id, { title: "B" });
    await addScene(chapter.id, { title: "D" });
    await addScene(chapter.id, { title: "A", afterId: null });
    await addScene(chapter.id, { title: "C", afterId: b.id });
    await addAct(novel.id, { title: "Zero", afterId: null });
    expect(outline(await structure(novel.id))).toEqual([
      ["Zero", []],
      ["One", [["Ch", ["A", "B", "C", "D"]]]],
    ]);
  });

  it("stores scene metadata and validates it", async () => {
    const novel = await newNovel();
    const chapter = await addChapter((await addAct(novel.id)).id);
    const scene = await addScene(chapter.id, {
      title: "Night watch",
      subtitle: "Harbour wall",
      summary: "Mira notices a ship without lanterns.",
      status: "drafted",
      povCharacter: "Mira Vell",
      aiExcluded: true,
    });
    expect(scene).toMatchObject({
      title: "Night watch",
      status: "drafted",
      povCharacter: "Mira Vell",
      aiExcluded: true,
      labelIds: [],
      version: 1,
      archivedAt: null,
    });
    for (const body of [
      { title: "x".repeat(201) },
      { status: "lost" },
      { unknown: 1 },
      { summary: "y".repeat(5001) },
    ]) {
      await fails(
        send(
          chapterScenes.POST,
          `/api/v1/chapters/${chapter.id}/scenes`,
          { chapterId: chapter.id },
          body,
        ),
        400,
        "invalid_request",
      );
    }
  });

  it("a repeated Idempotency-Key creates one act", async () => {
    const novel = await newNovel();
    const headers = { "idempotency-key": "act-create-000001" };
    const first = await send(
      novelActs.POST,
      `/api/v1/novels/${novel.id}/acts`,
      { novelId: novel.id },
      { title: "Once" },
      { headers },
    );
    const second = await send(
      novelActs.POST,
      `/api/v1/novels/${novel.id}/acts`,
      { novelId: novel.id },
      { title: "Once" },
      { headers },
    );
    expect(first.status).toBe(201);
    expect(second.headers.get("idempotency-replayed")).toBe("true");
    expect(await db.act.count()).toBe(1);
  });
});

describe("gate: 3 acts, 10 chapters, 40 scenes rearranged and edited (MP§11 P3)", () => {
  it("random moves across parents match a local model, with stable IDs and no orphans", async () => {
    const novel = await gateNovel();
    let current = await structure(novel.id);
    expect(current.acts.map((a) => a.chapters.length)).toEqual([4, 3, 3]);
    expect(sceneIds(current)).toHaveLength(40);
    const originalIds = new Set(sceneIds(current));

    // Deterministic pseudo-random sequence so a failure is reproducible.
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };

    for (let step = 0; step < 60; step++) {
      // Local model: chapter id -> scene ids in order.
      const model = new Map(
        current.acts.flatMap((a) => a.chapters).map((c) => [c.id, c.scenes.map((s) => s.id)]),
      );
      const chapterIds = [...model.keys()];
      const fromChapter = chapterIds[rand(chapterIds.length)] ?? "";
      const fromList = model.get(fromChapter) ?? [];
      if (fromList.length === 0) continue;
      const sceneId = fromList[rand(fromList.length)] ?? "";
      const toChapter = chapterIds[rand(chapterIds.length)] ?? "";
      const targetWithout = (model.get(toChapter) ?? []).filter((id) => id !== sceneId);
      const position = rand(targetWithout.length + 1); // 0 = first
      const afterId = position === 0 ? null : (targetWithout[position - 1] ?? null);
      const version = findScene(current, sceneId).version;

      const result = await ok<{ id: string; parentId: string; version: number }>(
        moveScene(sceneId, { expectedVersion: version, parentId: toChapter, afterId }),
      );
      expect(result).toEqual({ id: sceneId, parentId: toChapter, version: version + 1 });

      model.set(
        fromChapter,
        fromList.filter((id) => id !== sceneId),
      );
      const updatedTarget = [
        ...(toChapter === fromChapter ? (model.get(toChapter) ?? []) : targetWithout),
      ];
      updatedTarget.splice(position, 0, sceneId);
      model.set(toChapter, updatedTarget);

      current = await structure(novel.id);
      for (const chapter of current.acts.flatMap((a) => a.chapters)) {
        expect(chapter.scenes.map((s) => s.id)).toEqual(model.get(chapter.id));
      }
    }

    // Chapters and acts move too.
    const lastChapter = current.acts[2]?.chapters[2];
    const firstAct = current.acts[0];
    if (!lastChapter || !firstAct) throw new Error("shape");
    await ok(
      moveChapter(lastChapter.id, {
        expectedVersion: lastChapter.version,
        parentId: firstAct.id,
        afterId: null,
      }),
    );
    const thirdAct = current.acts[2];
    if (!thirdAct) throw new Error("shape");
    await ok(moveAct(thirdAct.id, { expectedVersion: thirdAct.version, afterId: null }));
    const moved = await structure(novel.id);
    expect(moved.acts.map((a) => a.title)).toEqual(["Act 3", "Act 1", "Act 2"]);
    expect(moved.acts[1]?.chapters[0]?.id).toBe(lastChapter.id);

    // Editing keeps IDs; both views read this same document, so a refresh agrees.
    const someScene = sceneIds(moved)[17] ?? "";
    await ok(
      patchScene(someScene, {
        expectedVersion: findScene(moved, someScene).version,
        title: "Renamed",
        summary: "Edited summary",
      }),
    );
    const refreshed = await structure(novel.id);
    expect(new Set(sceneIds(refreshed))).toEqual(originalIds);
    expect(findScene(refreshed, someScene)).toMatchObject({
      title: "Renamed",
      summary: "Edited summary",
    });
    expect(await structure(novel.id)).toEqual(refreshed);
    await noOrphansOrDuplicateRanks(novel.id);
  });

  it("repeated inserts between the same neighbours trigger a rebalance and keep order", async () => {
    const novel = await newNovel();
    const chapter = await addChapter((await addAct(novel.id)).id);
    const first = await addScene(chapter.id, { title: "first" });
    await addScene(chapter.id, { title: "last" });
    const titles = ["first"];
    for (let i = 0; i < 60; i++) {
      await addScene(chapter.id, { title: `n${i}`, afterId: first.id });
      titles.splice(1, 0, `n${i}`);
    }
    titles.push("last");
    const s = await structure(novel.id);
    expect(s.acts[0]?.chapters[0]?.scenes.map((sc) => sc.title)).toEqual(titles);
    const ranks = await db.scene.findMany({
      where: { chapterId: chapter.id },
      select: { rank: true },
    });
    expect(Math.max(...ranks.map((r) => r.rank.length))).toBeLessThanOrEqual(REBALANCE_AT + 1);
    await noOrphansOrDuplicateRanks(novel.id);
  });
});

describe("conflicts (PLN-020)", () => {
  it("stale edits and moves are refused, never last-write-wins", async () => {
    const novel = await newNovel();
    const chapter = await addChapter((await addAct(novel.id)).id);
    const a = await addScene(chapter.id, { title: "A" });
    const b = await addScene(chapter.id, { title: "B" });
    await ok(patchScene(a.id, { expectedVersion: 1, title: "A1" }));
    const stale = await fails(
      patchScene(a.id, { expectedVersion: 1, title: "A-other-tab" }),
      409,
      "version_conflict",
    );
    expect(stale.error.details).toMatchObject({ currentVersion: 2 });
    await fails(moveScene(a.id, { expectedVersion: 1, afterId: b.id }), 409, "version_conflict");
    expect(findScene(await structure(novel.id), a.id).title).toBe("A1");
  });

  it("a move relative to a sibling that has moved away reports stale_position", async () => {
    const novel = await newNovel();
    const act = await addAct(novel.id);
    const one = await addChapter(act.id);
    const two = await addChapter(act.id);
    const a = await addScene(one.id, { title: "A" });
    const b = await addScene(one.id, { title: "B" });
    await ok(moveScene(b.id, { expectedVersion: 1, parentId: two.id, afterId: null }));
    // Another tab still thinks B is in chapter one.
    await fails(moveScene(a.id, { expectedVersion: 1, afterId: b.id }), 409, "stale_position");
  });

  it("moving into an archived or foreign chapter is refused", async () => {
    const novel = await newNovel();
    const act = await addAct(novel.id);
    const one = await addChapter(act.id);
    const two = await addChapter(act.id);
    const scene = await addScene(one.id);
    await ok(
      send(
        chapterLifecycle.POST,
        `/api/v1/chapters/${two.id}/lifecycle`,
        { chapterId: two.id },
        { expectedVersion: 1, action: "archive" },
      ),
    );
    await fails(
      moveScene(scene.id, { expectedVersion: 1, parentId: two.id, afterId: null }),
      409,
      "parent_unavailable",
    );
    const otherNovel = await newNovel("The Lantern Tithe");
    const otherChapter = await addChapter((await addAct(otherNovel.id)).id);
    await fails(
      moveScene(scene.id, { expectedVersion: 1, parentId: otherChapter.id, afterId: null }),
      409,
      "parent_unavailable",
    );
  });

  it("concurrent moves into one chapter are serialised: all land, ranks stay unique", async () => {
    const novel = await newNovel();
    const act = await addAct(novel.id);
    const source = await addChapter(act.id);
    const target = await addChapter(act.id);
    const scenes: SceneDto[] = [];
    for (let i = 0; i < 10; i++) scenes.push(await addScene(source.id, { title: `S${i}` }));
    const results = await Promise.all(
      scenes.map((scene) =>
        moveScene(scene.id, { expectedVersion: 1, parentId: target.id, afterId: null }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    const s = await structure(novel.id);
    expect(findChapter(s, target.id).scenes).toHaveLength(10);
    expect(findChapter(s, source.id).scenes).toHaveLength(0);
    await noOrphansOrDuplicateRanks(novel.id);
  });
});

describe("archive and restore (PLN-013, ADR-043)", () => {
  it("archiving a chapter hides its scenes; restoring brings back content and order", async () => {
    const novel = await gateNovel();
    const before = await structure(novel.id);
    const chapter = before.acts[1]?.chapters[1];
    if (!chapter) throw new Error("shape");
    const after = await ok<StructureDto>(
      send(
        chapterLifecycle.POST,
        `/api/v1/chapters/${chapter.id}/lifecycle`,
        { chapterId: chapter.id },
        { expectedVersion: chapter.version, action: "archive" },
      ),
    );
    expect(sceneIds(after)).toHaveLength(36);
    expect(await db.scene.count({ where: { novelId: novel.id } })).toBe(40);
    const list = await archived(novel.id);
    expect(list).toEqual([
      expect.objectContaining({
        kind: "chapter",
        id: chapter.id,
        contains: { chapters: 0, scenes: 4 },
      }),
    ]);
    expect(list[0]?.parent?.archived).toBe(false);
    // Editing a hidden scene is refused until it is restored.
    const hidden = chapter.scenes[0];
    if (!hidden) throw new Error("shape");
    await fails(
      moveScene(hidden.id, { expectedVersion: hidden.version, afterId: null }),
      409,
      "archived",
    );

    const restored = await ok<StructureDto>(
      send(
        chapterLifecycle.POST,
        `/api/v1/chapters/${chapter.id}/lifecycle`,
        { chapterId: chapter.id },
        { expectedVersion: chapter.version + 1, action: "unarchive" },
      ),
    );
    expect(outline(restored)).toEqual(outline(before));
    expect(findChapter(restored, chapter.id).scenes.map((s) => [s.id, s.summary])).toEqual(
      chapter.scenes.map((s) => [s.id, s.summary]),
    );
    expect(await archived(novel.id)).toEqual([]);
    await noOrphansOrDuplicateRanks(novel.id);
  });

  it("archiving an act hides its chapters and scenes; restore returns them in place", async () => {
    const novel = await gateNovel();
    const before = await structure(novel.id);
    const act = before.acts[0];
    if (!act) throw new Error("shape");
    const hidden = await ok<StructureDto>(
      send(
        actLifecycle.POST,
        `/api/v1/acts/${act.id}/lifecycle`,
        { actId: act.id },
        { expectedVersion: 1, action: "archive" },
      ),
    );
    expect(hidden.acts.map((a) => a.title)).toEqual(["Act 2", "Act 3"]);
    expect((await archived(novel.id))[0]).toMatchObject({
      kind: "act",
      contains: { chapters: 4, scenes: 16 },
    });
    const back = await ok<StructureDto>(
      send(
        actLifecycle.POST,
        `/api/v1/acts/${act.id}/lifecycle`,
        { actId: act.id },
        { expectedVersion: 2, action: "unarchive" },
      ),
    );
    expect(outline(back)).toEqual(outline(before));
  });

  it("a scene inside an archived chapter needs a destination to come back on its own", async () => {
    const novel = await newNovel();
    const act = await addAct(novel.id);
    const one = await addChapter(act.id, { title: "One" });
    const two = await addChapter(act.id, { title: "Two" });
    await addScene(two.id, { title: "Existing" });
    const scene = await addScene(one.id, { title: "Lost" });
    await ok(
      send(
        sceneLifecycle.POST,
        `/api/v1/scenes/${scene.id}/lifecycle`,
        { sceneId: scene.id },
        { expectedVersion: 1, action: "archive" },
      ),
    );
    await ok(
      send(
        chapterLifecycle.POST,
        `/api/v1/chapters/${one.id}/lifecycle`,
        { chapterId: one.id },
        { expectedVersion: 1, action: "archive" },
      ),
    );
    const list = await archived(novel.id);
    expect(list.find((item) => item.id === scene.id)?.parent).toMatchObject({
      id: one.id,
      archived: true,
    });

    const refused = await fails(
      send(
        sceneLifecycle.POST,
        `/api/v1/scenes/${scene.id}/lifecycle`,
        { sceneId: scene.id },
        { expectedVersion: 2, action: "unarchive" },
      ),
      409,
      "parent_archived",
    );
    expect(refused.error.details).toMatchObject({ parentKind: "chapter", parentId: one.id });
    const restored = await ok<StructureDto>(
      send(
        sceneLifecycle.POST,
        `/api/v1/scenes/${scene.id}/lifecycle`,
        { sceneId: scene.id },
        { expectedVersion: 2, action: "unarchive", destinationId: two.id },
      ),
    );
    expect(outline(restored)).toEqual([["", [["Two", ["Existing", "Lost"]]]]]);
    await noOrphansOrDuplicateRanks(novel.id);
  });

  it("restore requires something archived and the current version", async () => {
    const novel = await newNovel();
    const scene = await addScene((await addChapter((await addAct(novel.id)).id)).id);
    await fails(
      send(
        sceneLifecycle.POST,
        `/api/v1/scenes/${scene.id}/lifecycle`,
        { sceneId: scene.id },
        { expectedVersion: 1, action: "unarchive" },
      ),
      409,
      "not_archived",
    );
    await fails(
      send(
        sceneLifecycle.POST,
        `/api/v1/scenes/${scene.id}/lifecycle`,
        { sceneId: scene.id },
        { expectedVersion: 5, action: "archive" },
      ),
      409,
      "version_conflict",
    );
  });
});

describe("duplicate and split (PLN-004)", () => {
  it("duplicates a scene, chapter and act with new IDs right after the original", async () => {
    const novel = await newNovel();
    const label = await ok<LabelDto>(
      send(
        novelLabels.POST,
        `/api/v1/novels/${novel.id}/labels`,
        { novelId: novel.id },
        { name: "Subplot", color: "verdigris" },
      ),
      201,
    );
    const act = await addAct(novel.id, { title: "Act" });
    const chapter = await addChapter(act.id, { title: "Ch" });
    const kept = await addScene(chapter.id, { title: "Kept", labelIds: [label.id] });
    const dropped = await addScene(chapter.id, { title: "Dropped" });
    await ok(
      send(
        sceneLifecycle.POST,
        `/api/v1/scenes/${dropped.id}/lifecycle`,
        { sceneId: dropped.id },
        { expectedVersion: 1, action: "archive" },
      ),
    );

    let s = await ok<StructureDto>(
      send(
        sceneDuplicate.POST,
        `/api/v1/scenes/${kept.id}/duplicate`,
        { sceneId: kept.id },
        { expectedVersion: 1 },
      ),
      201,
    );
    const copy = s.acts[0]?.chapters[0]?.scenes[1];
    expect(copy).toMatchObject({ title: "Kept (copy)", labelIds: [label.id] });
    expect(copy?.id).not.toBe(kept.id);

    await ok<StructureDto>(
      send(
        chapterDuplicate.POST,
        `/api/v1/chapters/${chapter.id}/duplicate`,
        { chapterId: chapter.id },
        { expectedVersion: 1 },
      ),
      201,
    );
    s = await ok<StructureDto>(
      send(
        actDuplicate.POST,
        `/api/v1/acts/${act.id}/duplicate`,
        { actId: act.id },
        { expectedVersion: 1 },
      ),
      201,
    );
    expect(outline(s)).toEqual([
      [
        "Act",
        [
          ["Ch", ["Kept", "Kept (copy)"]],
          ["Ch (copy)", ["Kept", "Kept (copy)"]],
        ],
      ],
      [
        "Act (copy)",
        [
          ["Ch", ["Kept", "Kept (copy)"]],
          ["Ch (copy)", ["Kept", "Kept (copy)"]],
        ],
      ],
    ]);
    expect(new Set(sceneIds(s)).size).toBe(8);
    // Archived scenes are not copied.
    expect(await db.scene.count({ where: { title: "Dropped" } })).toBe(1);
    await noOrphansOrDuplicateRanks(novel.id);
  });

  it("splits a chapter before a scene and an act before a chapter, keeping order", async () => {
    const novel = await newNovel();
    const act = await addAct(novel.id, { title: "Act" });
    const chapter = await addChapter(act.id, { title: "Long" });
    const scenes: SceneDto[] = [];
    for (const title of ["a", "b", "c", "d"]) scenes.push(await addScene(chapter.id, { title }));
    const later = await addChapter(act.id, { title: "Later" });

    await fails(
      send(
        chapterSplit.POST,
        `/api/v1/chapters/${chapter.id}/split`,
        { chapterId: chapter.id },
        { expectedVersion: 1, atId: scenes[0]?.id },
      ),
      400,
      "invalid_request",
    );
    let s = await ok<StructureDto>(
      send(
        chapterSplit.POST,
        `/api/v1/chapters/${chapter.id}/split`,
        { chapterId: chapter.id },
        { expectedVersion: 1, atId: scenes[2]?.id, title: "Second half" },
      ),
    );
    expect(outline(s)).toEqual([
      [
        "Act",
        [
          ["Long", ["a", "b"]],
          ["Second half", ["c", "d"]],
          ["Later", []],
        ],
      ],
    ]);
    const second = s.acts[0]?.chapters[1];
    s = await ok<StructureDto>(
      send(
        actSplit.POST,
        `/api/v1/acts/${act.id}/split`,
        { actId: act.id },
        { expectedVersion: 1, atId: second?.id },
      ),
    );
    expect(outline(s)).toEqual([
      ["Act", [["Long", ["a", "b"]]]],
      [
        "",
        [
          ["Second half", ["c", "d"]],
          ["Later", []],
        ],
      ],
    ]);
    expect(s.acts[1]?.chapters[1]?.id).toBe(later.id);
    await fails(
      send(
        chapterSplit.POST,
        `/api/v1/chapters/${chapter.id}/split`,
        { chapterId: chapter.id },
        { expectedVersion: 2, atId: scenes[3]?.id },
      ),
      409,
      "stale_position",
    );
    await noOrphansOrDuplicateRanks(novel.id);
  });

  it("updates act and chapter details with version checks", async () => {
    const novel = await newNovel();
    const act = await addAct(novel.id);
    const chapter = await addChapter(act.id);
    expect(
      await ok<ActDto>(
        send(
          actItem.PATCH,
          `/api/v1/acts/${act.id}`,
          { actId: act.id },
          { expectedVersion: 1, title: "Rising" },
          { method: "PATCH" },
        ),
      ),
    ).toMatchObject({ title: "Rising", version: 2 });
    expect(
      await ok<ChapterDto>(
        send(
          chapterItem.PATCH,
          `/api/v1/chapters/${chapter.id}`,
          { chapterId: chapter.id },
          { expectedVersion: 1, subtitle: "In which…" },
          { method: "PATCH" },
        ),
      ),
    ).toMatchObject({ subtitle: "In which…", version: 2 });
    await fails(
      send(
        actItem.PATCH,
        `/api/v1/acts/${act.id}`,
        { actId: act.id },
        { expectedVersion: 1 },
        { method: "PATCH" },
      ),
      400,
      "invalid_request",
    );
  });
});

describe("labels (PLN-009)", () => {
  it("creates, attaches, renames and deletes labels; names are unique per novel", async () => {
    const novel = await newNovel();
    const scene = await addScene((await addChapter((await addAct(novel.id)).id)).id);
    const create = (body: Record<string, unknown>, novelId = novel.id) =>
      send(novelLabels.POST, `/api/v1/novels/${novelId}/labels`, { novelId }, body);
    const romance = await ok<LabelDto>(create({ name: "Romance", color: "rust" }), 201);
    const clue = await ok<LabelDto>(create({ name: "Clue" }), 201);
    expect(clue.color).toBe("slate");
    await fails(create({ name: "  romance " }), 409, "label_exists");

    const tagged = await ok<SceneDto>(
      patchScene(scene.id, { expectedVersion: 1, labelIds: [clue.id, romance.id] }),
    );
    expect(tagged.labelIds).toEqual([romance.id, clue.id]); // label order, not request order

    const otherNovel = await newNovel("Other");
    const foreign = await ok<LabelDto>(create({ name: "Elsewhere" }, otherNovel.id), 201);
    await fails(
      patchScene(scene.id, { expectedVersion: 2, labelIds: [foreign.id] }),
      409,
      "label_missing",
    );

    const renamed = await ok<LabelDto>(
      send(
        labelItem.PATCH,
        `/api/v1/labels/${clue.id}`,
        { labelId: clue.id },
        { expectedVersion: 1, name: "Clues", color: "ochre" },
        { method: "PATCH" },
      ),
    );
    expect(renamed).toMatchObject({ name: "Clues", color: "ochre", version: 2 });
    await fails(
      send(
        labelItem.PATCH,
        `/api/v1/labels/${clue.id}`,
        { labelId: clue.id },
        { expectedVersion: 1, name: "X" },
        { method: "PATCH" },
      ),
      409,
      "version_conflict",
    );

    const deleted = await send(
      labelItem.DELETE,
      `/api/v1/labels/${romance.id}`,
      { labelId: romance.id },
      { expectedVersion: 1 },
      { method: "DELETE" },
    );
    expect(deleted.status).toBe(204);
    const s = await structure(novel.id);
    expect(findScene(s, scene.id).labelIds).toEqual([clue.id]);
    expect(s.labels.map((l) => l.name)).toEqual(["Clues"]);
  });
});

describe("create from outline (PLN-017, ADR-076)", () => {
  it("appends a parsed outline after the existing acts, in one go", async () => {
    const novel = await newNovel();
    await addAct(novel.id, { title: "Prologue" });
    const text =
      "# Act One\nThe harbor wakes.\n## Arrival\n- The lantern\nMira lights it.\n- The storm";
    const created = await ok<StructureDto>(
      send(
        structureOutline.POST,
        `/api/v1/novels/${novel.id}/structure/outline`,
        { novelId: novel.id },
        { text },
      ),
    );
    expect(created.acts.map((a) => a.title)).toEqual(["Prologue", "Act One"]);
    const act = created.acts[1];
    expect(act?.summary).toBe("The harbor wakes.");
    expect(act?.chapters[0]?.title).toBe("Arrival");
    expect(act?.chapters[0]?.scenes.map((s) => [s.title, s.summary])).toEqual([
      ["The lantern", "Mira lights it."],
      ["The storm", ""],
    ]);
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "structure.outline_created" },
    });
    expect(audit.metadata).toMatchObject({ acts: 1, chapters: 1, scenes: 2 });
    expect(JSON.stringify(audit.metadata)).not.toContain("lantern");

    await fails(
      send(
        structureOutline.POST,
        `/api/v1/novels/${novel.id}/structure/outline`,
        { novelId: novel.id },
        { text: "only notes" },
      ),
      400,
      "invalid_request",
    );
    expect((await structure(novel.id)).acts).toHaveLength(2);
  });
});

describe("templates (PLN-018)", () => {
  it("every built-in template applies to an empty novel with its listed counts", async () => {
    const list = await ok<TemplateDto[]>(send(templates.GET, "/api/v1/templates", {}));
    for (const template of list.filter((t) => t.builtIn)) {
      const novel = await newNovel(`Uses ${template.name}`);
      const applied = await ok<StructureDto>(
        send(
          structureTemplate.POST,
          `/api/v1/novels/${novel.id}/structure/template`,
          { novelId: novel.id },
          { templateId: template.id },
        ),
      );
      expect(applied.acts, template.id).toHaveLength(template.counts.acts);
      expect(
        applied.acts.reduce((n, a) => n + a.chapters.length, 0),
        template.id,
      ).toBe(template.counts.chapters);
      expect(sceneIds(applied), template.id).toHaveLength(template.counts.scenes);
    }
  });

  it("lists built-ins, applies one after existing acts, saves and reuses a user template", async () => {
    const list = await ok<TemplateDto[]>(send(templates.GET, "/api/v1/templates", {}));
    expect(list.filter((t) => t.builtIn).map((t) => t.id)).toEqual([
      "builtin:three-act",
      "builtin:four-parts",
      "builtin:seven-point",
      "builtin:save-the-cat",
      "builtin:heros-journey",
      "builtin:freytag",
      "builtin:blank-start",
    ]);
    const threeAct = list.find((t) => t.id === "builtin:three-act");

    const novel = await newNovel();
    await addAct(novel.id, { title: "Prologue" });
    const applied = await ok<StructureDto>(
      send(
        structureTemplate.POST,
        `/api/v1/novels/${novel.id}/structure/template`,
        { novelId: novel.id },
        { templateId: "builtin:three-act" },
      ),
    );
    expect(applied.acts[0]?.title).toBe("Prologue");
    expect(applied.acts).toHaveLength(1 + (threeAct?.counts.acts ?? 0));
    expect(sceneIds(applied)).toHaveLength(threeAct?.counts.scenes ?? -1);

    const saved = await ok<TemplateDto>(
      send(templates.POST, "/api/v1/templates", {}, { name: "My shape", fromNovelId: novel.id }),
      201,
    );
    expect(saved.counts).toEqual({
      acts: applied.acts.length,
      chapters: applied.acts.reduce((n, a) => n + a.chapters.length, 0),
      scenes: sceneIds(applied).length,
    });
    await fails(
      send(templates.POST, "/api/v1/templates", {}, { name: "my shape", fromNovelId: novel.id }),
      409,
      "template_exists",
    );

    const second = await newNovel("Second");
    const reused = await ok<StructureDto>(
      send(
        structureTemplate.POST,
        `/api/v1/novels/${second.id}/structure/template`,
        { novelId: second.id },
        { templateId: saved.id },
      ),
    );
    expect(outline(reused)).toEqual(outline(applied).map(([title, chapters]) => [title, chapters]));

    const removed = await send(
      templateItem.DELETE,
      `/api/v1/templates/${saved.id}`,
      { templateId: saved.id },
      undefined,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(204);
    await fails(
      send(
        structureTemplate.POST,
        `/api/v1/novels/${second.id}/structure/template`,
        { novelId: second.id },
        { templateId: saved.id },
      ),
      404,
      "not_found",
    );
    await fails(
      send(
        structureTemplate.POST,
        `/api/v1/novels/${second.id}/structure/template`,
        { novelId: second.id },
        { templateId: "builtin:nope" },
      ),
      404,
      "not_found",
    );
  });
});

describe("isolation and integrity (FND-009, gate: no orphan records)", () => {
  it("another workspace cannot read, change, move into or template from this novel", async () => {
    const novel = await newNovel();
    const act = await addAct(novel.id);
    const chapter = await addChapter(act.id);
    const scene = await addScene(chapter.id, { title: "Private" });
    const saved = await ok<TemplateDto>(
      send(templates.POST, "/api/v1/templates", {}, { name: "Mine", fromNovelId: novel.id }),
      201,
    );

    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const theirNovel = await newNovel("Theirs", other);
    const theirChapter = await ok<ChapterDto>(
      send(
        actChapters.POST,
        `/api/v1/acts/x/chapters`,
        {
          actId: (
            await ok<ActDto>(
              send(
                novelActs.POST,
                `/api/v1/novels/${theirNovel.id}/acts`,
                { novelId: theirNovel.id },
                {},
                { as: other },
              ),
              201,
            )
          ).id,
        },
        {},
        { as: other },
      ),
      201,
    );

    await fails(
      send(structureRoute.GET, "/", { novelId: novel.id }, undefined, { as: other }),
      404,
      "not_found",
    );
    await fails(
      patchScene(scene.id, { expectedVersion: 1, title: "Mine now" }, other),
      404,
      "not_found",
    );
    await fails(
      moveScene(scene.id, { expectedVersion: 1, parentId: theirChapter.id, afterId: null }, other),
      404,
      "not_found",
    );
    // From the owner's side, their chapter is simply unavailable.
    await fails(
      moveScene(scene.id, { expectedVersion: 1, parentId: theirChapter.id, afterId: null }),
      409,
      "parent_unavailable",
    );
    await fails(
      send(novelActs.POST, "/", { novelId: novel.id }, {}, { as: other }),
      404,
      "not_found",
    );
    await fails(
      send(
        structureTemplate.POST,
        "/",
        { novelId: theirNovel.id },
        { templateId: saved.id },
        { as: other },
      ),
      404,
      "not_found",
    );
    const theirList = await ok<TemplateDto[]>(
      send(templates.GET, "/", {}, undefined, { as: other }),
    );
    expect(theirList.some((t) => t.id === saved.id)).toBe(false);
    await fails(
      send(templateItem.DELETE, "/", { templateId: saved.id }, undefined, {
        method: "DELETE",
        as: other,
      }),
      404,
      "not_found",
    );
    expect(findScene(await structure(novel.id), scene.id).title).toBe("Private");
  });

  it("the database refuses a scene under another novel's chapter, even bypassing the API", async () => {
    const novel = await newNovel();
    const other = await newNovel("Other");
    const theirChapter = await addChapter((await addAct(other.id)).id);
    const owner = await db.novel.findUniqueOrThrow({ where: { id: novel.id } });
    await expect(
      db.scene.create({
        data: {
          id: newId(),
          workspaceId: owner.workspaceId,
          novelId: novel.id,
          chapterId: theirChapter.id,
          rank: "a0",
        },
      }),
    ).rejects.toThrow();
  });

  it("permanently deleting a novel removes its structure; audit events hold no text", async () => {
    const novel = await gateNovel();
    await ok(
      send(
        novelLifecycle.POST,
        "/",
        { novelId: novel.id },
        { expectedVersion: 1, action: "trash" },
      ),
    );
    const response = await send(
      novelRoute.DELETE,
      "/",
      { novelId: novel.id },
      { expectedVersion: 2, confirmTitle: "Tidewater Oath" },
      { method: "DELETE" },
    );
    expect(response.status).toBe(204);
    expect(await db.scene.count()).toBe(0);
    expect(await db.chapter.count()).toBe(0);
    expect(await db.act.count()).toBe(0);
    const events = await db.auditEvent.findMany({
      where: { action: { startsWith: "structure." } },
    });
    expect(events.length).toBeGreaterThan(50);
    const dump = JSON.stringify(events.map((e) => e.metadata));
    expect(dump).not.toMatch(/Summary \d|Act 1|A1C1|S0\d/);
  });
});
