import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET as assetGet } from "@/app/api/v1/assets/[assetId]/[variant]/route.ts";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryRevisionRestore from "@/app/api/v1/codex/entry-revisions/[revisionId]/restore/route.ts";
import * as entryItem from "@/app/api/v1/codex/entries/[entryId]/route.ts";
import * as entryLifecycle from "@/app/api/v1/codex/entries/[entryId]/lifecycle/route.ts";
import * as entryMentionsRoute from "@/app/api/v1/codex/entries/[entryId]/mentions/route.ts";
import * as entryProgressions from "@/app/api/v1/codex/entries/[entryId]/progressions/route.ts";
import * as entryRelations from "@/app/api/v1/codex/entries/[entryId]/relations/route.ts";
import * as entryResolve from "@/app/api/v1/codex/entries/[entryId]/resolve/route.ts";
import * as entryRevisions from "@/app/api/v1/codex/entries/[entryId]/revisions/route.ts";
import * as entryScope from "@/app/api/v1/codex/entries/[entryId]/scope/route.ts";
import * as entryThumbnail from "@/app/api/v1/codex/entries/[entryId]/thumbnail/route.ts";
import * as fieldItem from "@/app/api/v1/codex/fields/[fieldId]/route.ts";
import * as relationItem from "@/app/api/v1/codex/relations/[relationId]/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelFields from "@/app/api/v1/novels/[novelId]/codex/fields/route.ts";
import * as graphRoute from "@/app/api/v1/novels/[novelId]/graph/route.ts";
import * as togetherRoute from "@/app/api/v1/novels/[novelId]/graph/together/route.ts";
import * as novelRules from "@/app/api/v1/novels/[novelId]/codex/rules/route.ts";
import * as novelLifecycle from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as membershipRoute from "@/app/api/v1/novels/[novelId]/membership-impact/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novelSnippets from "@/app/api/v1/novels/[novelId]/snippets/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as sceneDuplicate from "@/app/api/v1/scenes/[sceneId]/duplicate/route.ts";
import * as sceneLifecycle from "@/app/api/v1/scenes/[sceneId]/lifecycle/route.ts";
import * as sceneItem from "@/app/api/v1/scenes/[sceneId]/route.ts";
import * as structureRoute from "@/app/api/v1/novels/[novelId]/structure/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import * as snippetRevisionRestore from "@/app/api/v1/snippet-revisions/[revisionId]/restore/route.ts";
import * as snippetBody from "@/app/api/v1/snippets/[snippetId]/body/route.ts";
import * as snippetExport from "@/app/api/v1/snippets/[snippetId]/export/route.ts";
import * as snippetLifecycle from "@/app/api/v1/snippets/[snippetId]/lifecycle/route.ts";
import * as snippetRevisions from "@/app/api/v1/snippets/[snippetId]/revisions/route.ts";
import * as snippetItem from "@/app/api/v1/snippets/[snippetId]/route.ts";
import { db } from "@/server/db/client.ts";
import { runOnce } from "@/server/jobs/worker.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import type {
  EntryDto,
  EntryMentionsDto,
  EntryRevisionDto,
  EntrySummaryDto,
  FieldDto,
  MembershipImpactDto,
  ProgressionDto,
  RelationDto,
  ResolvedEntryDto,
  ScopeImpactDto,
  SnippetDto,
  SnippetRevisionDto,
  SnippetSummaryDto,
  MentionDto,
} from "@/shared/schemas/codex.ts";
import type { GraphDto, TogetherScenesDto } from "@/shared/graph/graph.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
import type { SaveResultDto } from "@/shared/schemas/manuscript.ts";
import type { ActDto, ChapterDto, SceneDto, StructureDto } from "@/shared/schemas/structure.ts";
import {
  ORIGIN,
  OTHER,
  OWNER,
  call,
  createOtherWorkspace,
  createOwner,
  makeRequest,
  resetDb,
  signIn,
} from "./helpers.ts";

// Codex, story state and snippets through the real route handlers, the job runner and
// PostgreSQL (CDX-001…016, SNP-001…004, LIB-009/010, MP§11 Phase 5 gate). Synthetic text.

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

function send(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  body?: unknown,
  options: { method?: string; as?: string } = {},
): Promise<Response> {
  return call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(options.method ? { method: options.method } : {}),
      cookie: options.as ?? cookie,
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

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]): DocJson => ({ type: "doc", content });
const CLIENT = "tab-codex001";

/** Runs queued jobs (mention indexing) until none is due. */
async function drain(): Promise<void> {
  for (let i = 0; i < 500; i++) if ((await runOnce(db)) === null) return;
  throw new Error("jobs did not drain");
}

async function novel(title: string, seriesId?: string): Promise<NovelDto> {
  return ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title, ...(seriesId ? { seriesId } : {}) }),
    201,
  );
}

/** One act and chapter with `count` scenes, in story order. */
async function scenes(novelId: string, count: number): Promise<SceneDto[]> {
  const act = await ok<ActDto>(
    send(novelActs.POST, `/api/v1/novels/${novelId}/acts`, { novelId }, { title: "One" }),
    201,
  );
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, `/api/v1/acts/${act.id}/chapters`, { actId: act.id }, { title: "C" }),
    201,
  );
  const out: SceneDto[] = [];
  for (let i = 0; i < count; i++) {
    out.push(
      await ok<SceneDto>(
        send(
          chapterScenes.POST,
          `/api/v1/chapters/${chapter.id}/scenes`,
          { chapterId: chapter.id },
          {
            title: `Scene ${String(i + 1)}`,
            ...(out.length ? { afterId: out[out.length - 1]?.id } : {}),
          },
        ),
        201,
      ),
    );
  }
  return out;
}

/** A series with two books: A has three scenes, B one. */
async function harbor() {
  const series = await ok<SeriesDto>(
    send(seriesList.POST, "/api/v1/series", {}, { title: "Harbor Lights" }),
    201,
  );
  const a = await novel("Tidewater Oath", series.id);
  const b = await novel("Saltmarsh Crown", series.id);
  const [a1, a2, a3] = await scenes(a.id, 3);
  const [b1] = await scenes(b.id, 1);
  if (!a1 || !a2 || !a3 || !b1) throw new Error("setup");
  return { series, a, b, a1, a2, a3, b1 };
}

function createEntry(novelId: string, body: Record<string, unknown>, as?: string) {
  return send(novelCodex.POST, `/api/v1/novels/${novelId}/codex`, { novelId }, body, {
    ...(as ? { as } : {}),
  });
}

async function entry(novelId: string, body: Record<string, unknown>): Promise<EntryDto> {
  return ok<EntryDto>(createEntry(novelId, body), 201);
}

async function list(novelId: string, query = ""): Promise<EntrySummaryDto[]> {
  return ok<EntrySummaryDto[]>(
    send(novelCodex.GET, `/api/v1/novels/${novelId}/codex${query}`, { novelId }),
  );
}

function patchEntry(id: string, body: Record<string, unknown>) {
  return send(entryItem.PATCH, `/api/v1/codex/entries/${id}`, { entryId: id }, body, {
    method: "PATCH",
  });
}

function patchScene(scene: SceneDto, body: Record<string, unknown>) {
  return send(
    sceneItem.PATCH,
    `/api/v1/scenes/${scene.id}`,
    { sceneId: scene.id },
    { expectedVersion: scene.version, ...body },
    { method: "PATCH" },
  );
}

async function write(sceneId: string, text: string, expectedVersion = 0): Promise<SaveResultDto> {
  return ok<SaveResultDto>(
    send(
      sceneContent.PUT,
      `/api/v1/scenes/${sceneId}/content`,
      { sceneId },
      { expectedVersion, clientId: CLIENT, schemaVersion: 1, doc: doc(p(text)) },
      { method: "PUT" },
    ),
  );
}

async function mentions(entryId: string): Promise<EntryMentionsDto> {
  return ok<EntryMentionsDto>(
    send(entryMentionsRoute.GET, `/api/v1/codex/entries/${entryId}/mentions`, { entryId }),
  );
}

async function resolve(entryId: string, sceneId: string, inclusive = true) {
  return ok<ResolvedEntryDto>(
    send(
      entryResolve.GET,
      `/api/v1/codex/entries/${entryId}/resolve?sceneId=${sceneId}&inclusive=${inclusive ? "1" : "0"}`,
      { entryId },
    ),
  );
}

/** Every scene of a novel, from its structure. */
async function allScenes(novelId: string): Promise<SceneDto[]> {
  const structure = await ok<StructureDto>(
    send(structureRoute.GET, `/api/v1/novels/${novelId}/structure`, { novelId }),
  );
  return structure.acts.flatMap((act) => act.chapters.flatMap((chapter) => chapter.scenes));
}

async function sceneOf(novelId: string, sceneId: string): Promise<SceneDto> {
  const scene = (await allScenes(novelId)).find((s) => s.id === sceneId);
  if (!scene) throw new Error(`scene ${sceneId} not found`);
  return scene;
}

const firstText = (value: { content?: unknown[] }): string =>
  JSON.stringify(value.content ?? []).match(/"text":"([^"]*)"/)?.[1] ?? "";

describe("scopes", () => {
  it("shares series entries across books and keeps novel entries in their book", async () => {
    const { a, b, b1 } = await harbor();
    const mira = await entry(a.id, { type: "character", name: "Mira", scope: "series" });
    const key = await entry(a.id, { type: "item", name: "Brine Key" });
    expect(mira.scope).toMatchObject({ kind: "series" });
    expect(key.scope).toMatchObject({ kind: "novel", id: a.id });

    expect((await list(a.id)).map((e) => e.name).sort()).toEqual(["Brine Key", "Mira"]);
    expect((await list(b.id)).map((e) => e.name)).toEqual(["Mira"]);

    // A book-only entry can't be linked from the other book.
    await fails(patchScene(b1, { referenceIds: [key.id] }), 400, "invalid_request");
    const bOnly = await entry(b.id, { type: "location", name: "Fogwall" });
    await fails(
      send(
        entryRelations.POST,
        `/api/v1/codex/entries/${bOnly.id}/relations`,
        { entryId: bOnly.id },
        { targetId: key.id },
      ),
      409,
      "scope_mismatch",
    );
    // …while the series entry can.
    const linked = await ok<SceneDto>(
      patchScene(b1, { referenceIds: [mira.id], povEntryId: mira.id }),
      200,
    );
    expect(linked.referenceIds).toEqual([mira.id]);
    expect(linked.povEntryId).toBe(mira.id);
  });

  it("refuses a series entry for a standalone novel and hides entries from other workspaces", async () => {
    const solo = await novel("Lone Lantern");
    await fails(
      createEntry(solo.id, { type: "lore", name: "Old Law", scope: "series" }),
      409,
      "no_series",
    );
    const lore = await entry(solo.id, { type: "lore", name: "Old Law" });

    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const res = await send(
      entryItem.GET,
      `/api/v1/codex/entries/${lore.id}`,
      { entryId: lore.id },
      undefined,
      {
        as: other,
      },
    );
    expect(res.status).toBe(404);
    await fails(createEntry(solo.id, { type: "lore", name: "Intruder" }, other), 404, "not_found");
  });

  it("validates POV as a character and lists trashed entries only in the trash", async () => {
    const { a, a1 } = await harbor();
    const place = await entry(a.id, { type: "location", name: "Pier Nine" });
    await fails(patchScene(a1, { povEntryId: place.id }), 400, "invalid_request");
    await ok<EntryDto>(
      send(
        entryLifecycle.POST,
        `/api/v1/codex/entries/${place.id}/lifecycle`,
        { entryId: place.id },
        { action: "trash", expectedVersion: place.version },
      ),
    );
    expect(await list(a.id)).toEqual([]);
    expect((await list(a.id, "?show=trash")).map((e) => e.id)).toEqual([place.id]);
    // A trashed entry can't be referenced.
    await fails(patchScene(a1, { referenceIds: [place.id] }), 400, "invalid_request");
  });
});

describe("mentions", () => {
  it("detects names and aliases in prose, ignoring partial words, and reports counts apart", async () => {
    const { a, a1, a2 } = await harbor();
    const mira = await entry(a.id, {
      type: "character",
      name: "Mira",
      scope: "series",
      aliases: ["the Warden"],
    });
    await write(a1.id, "Mira met the warden at dawn. Later, Mirabel laughed.");
    await write(a2.id, "Nobody came.");
    await ok<SceneDto>(patchScene(a2, { referenceIds: [mira.id] }));
    await drain();

    const found = await mentions(mira.id);
    expect(found.counts).toEqual({ mentions: 2, scenes: 1, references: 1, candidates: 0 });
    expect(found.mentions.map((m) => m.sourceId)).toEqual([a1.id, a1.id]);
    expect(found.mentions[0]?.label).toContain("Scene 1");
    expect(found.index).toEqual({ pending: 0, failed: 0, stale: 0 });
    const timeline = found.timeline.filter((t) => t.mentions > 0 || t.referenced);
    expect(timeline.map((t) => [t.sceneId, t.mentions, t.referenced])).toEqual([
      [a1.id, 2, false],
      [a2.id, 0, true],
    ]);
  });

  it("re-indexes when aliases change and publishes only the current prose", async () => {
    const { a, a1 } = await harbor();
    const mira = await entry(a.id, { type: "character", name: "Mira" });
    const v1 = await write(a1.id, "The pilot sang.");
    await write(a1.id, "The pilot sang to Mira.", v1.version);
    await drain();
    expect((await mentions(mira.id)).counts.mentions).toBe(1);

    await ok<EntryDto>(
      patchEntry(mira.id, { expectedVersion: mira.version, aliases: ["the pilot"] }),
    );
    await drain();
    const after = await mentions(mira.id);
    expect(after.counts.mentions).toBe(2);
    // Exclusions win over aliases.
    const current = await ok<EntryDto>(
      send(entryItem.GET, `/api/v1/codex/entries/${mira.id}`, { entryId: mira.id }),
    );
    await ok<EntryDto>(
      patchEntry(mira.id, { expectedVersion: current.version, exclusions: ["the pilot sang"] }),
    );
    await drain();
    expect((await mentions(mira.id)).counts.mentions).toBe(1);
  });

  it("skips a re-index whose rules version was passed and still finds every mention (P16-06)", async () => {
    const { a, a1, a2 } = await harbor();
    await write(a1.id, "Corin met Isolde and Tamsin at the quay.");
    await write(a2.id, "Isolde waited.");
    await drain();
    // Three entries created back to back: three rules versions, three re-index jobs queued.
    const corin = await entry(a.id, { type: "character", name: "Corin" });
    const isolde = await entry(a.id, { type: "character", name: "Isolde" });
    const tamsin = await entry(a.id, { type: "character", name: "Tamsin" });
    const queued = await db.job.findMany({
      where: { type: "mentions.reindex_scope", state: "queued" },
      orderBy: { runAfter: "asc" },
      select: { id: true, scope: true },
    });
    expect(queued.map((j) => (j.scope as { rulesVersion?: number }).rulesVersion)).toEqual([
      1, 2, 3,
    ]);
    await drain();
    const results = await db.job.findMany({
      where: { id: { in: queued.map((j) => j.id) } },
      orderBy: { runAfter: "asc" },
      select: { state: true, result: true },
    });
    expect(results.map((j) => j.state)).toEqual(["succeeded", "succeeded", "succeeded"]);
    expect(results.slice(0, 2).map((j) => j.result)).toEqual([
      { skipped: "superseded" },
      { skipped: "superseded" },
    ]);
    expect((results[2]?.result as { queued?: number }).queued).toBeGreaterThan(0);
    expect((await mentions(corin.id)).counts.mentions).toBe(1);
    expect((await mentions(isolde.id)).counts).toMatchObject({ mentions: 2, scenes: 2 });
    expect((await mentions(tamsin.id)).counts.mentions).toBe(1);
    expect((await mentions(tamsin.id)).index).toEqual({ pending: 0, failed: 0, stale: 0 });
  });

  it("lists a shared alias as a candidate for each entry and hides trashed entries from highlighting", async () => {
    const { a, a1 } = await harbor();
    const one = await entry(a.id, { type: "character", name: "Corin", aliases: ["the Captain"] });
    const two = await entry(a.id, { type: "character", name: "Isolde", aliases: ["the Captain"] });
    await write(a1.id, "The captain shouted.");
    await drain();
    expect((await mentions(one.id)).counts).toMatchObject({ mentions: 0, candidates: 1 });
    expect((await mentions(two.id)).mentions[0]?.candidates.map((c) => c.name).sort()).toEqual([
      "Corin",
      "Isolde",
    ]);

    const rules = await ok<{ entries: Record<string, unknown> }>(
      send(novelRules.GET, `/api/v1/novels/${a.id}/codex/rules`, { novelId: a.id }),
    );
    expect(Object.keys(rules.entries).sort()).toEqual([one.id, two.id].sort());
    await ok<EntryDto>(
      send(
        entryLifecycle.POST,
        `/api/v1/codex/entries/${two.id}/lifecycle`,
        { entryId: two.id },
        { action: "trash", expectedVersion: two.version },
      ),
    );
    const after = await ok<{ entries: Record<string, unknown> }>(
      send(novelRules.GET, `/api/v1/novels/${a.id}/codex/rules`, { novelId: a.id }),
    );
    expect(Object.keys(after.entries)).toEqual([one.id]);
    await drain();
    expect((await mentions(one.id)).counts).toMatchObject({ mentions: 1, candidates: 0 });
  });

  it("detects mentions in summaries and snippets", async () => {
    const { a, a3 } = await harbor();
    const mira = await entry(a.id, { type: "character", name: "Mira", scope: "series" });
    await ok<SceneDto>(patchScene(a3, { summary: "Mira returns." }));
    await ok<SnippetDto>(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${a.id}/snippets`,
        { novelId: a.id },
        { title: "Notes", doc: doc(p("Ask Mira about the tide.")) },
      ),
      201,
    );
    await drain();
    const found = await mentions(mira.id);
    expect(found.mentions.map((m) => m.sourceType).sort()).toEqual(["snippet", "summary"]);
    expect(found.counts.scenes).toBe(1);
  });
});

describe("relations", () => {
  it("shows a relation on both entries and removes it with optimistic concurrency", async () => {
    const { a } = await harbor();
    const mira = await entry(a.id, { type: "character", name: "Mira", scope: "series" });
    const ship = await entry(a.id, { type: "item", name: "The Gull" });
    const created = await ok<RelationDto>(
      send(
        entryRelations.POST,
        `/api/v1/codex/entries/${ship.id}/relations`,
        { entryId: ship.id },
        { targetId: mira.id, kind: "captained by" },
      ),
      201,
    );
    expect(created).toMatchObject({
      direction: "out",
      kind: "captained by",
      other: { id: mira.id },
    });
    const reverse = await ok<RelationDto[]>(
      send(entryRelations.GET, `/api/v1/codex/entries/${mira.id}/relations`, { entryId: mira.id }),
    );
    expect(reverse).toMatchObject([{ id: created.id, direction: "in", other: { id: ship.id } }]);

    // A series entry may not point at a book entry.
    await fails(
      send(
        entryRelations.POST,
        `/api/v1/codex/entries/${mira.id}/relations`,
        { entryId: mira.id },
        { targetId: ship.id },
      ),
      409,
      "scope_mismatch",
    );
    await fails(
      send(
        entryRelations.POST,
        `/api/v1/codex/entries/${ship.id}/relations`,
        { entryId: ship.id },
        { targetId: mira.id, kind: "captained by" },
      ),
      409,
      "relation_exists",
    );
    await fails(
      send(
        relationItem.DELETE,
        `/api/v1/codex/relations/${created.id}`,
        { relationId: created.id },
        { expectedVersion: 9 },
        { method: "DELETE" },
      ),
      409,
      "version_conflict",
    );
    const res = await send(
      relationItem.DELETE,
      `/api/v1/codex/relations/${created.id}`,
      { relationId: created.id },
      { expectedVersion: created.version },
      { method: "DELETE" },
    );
    expect(res.status).toBe(204);
  });
});

describe("custom fields", () => {
  it("stores values per kind and asks before a kind change converts them", async () => {
    const { a } = await harbor();
    const mira = await entry(a.id, { type: "character", name: "Mira", scope: "series" });
    const role = await ok<FieldDto>(
      send(
        novelFields.POST,
        `/api/v1/novels/${a.id}/codex/fields`,
        { novelId: a.id },
        {
          scope: "series",
          label: "Role",
          kind: "choice",
          options: [
            { id: "pilot", label: "Pilot" },
            { id: "warden", label: "Warden" },
          ],
          appliesTo: ["character"],
        },
      ),
      201,
    );
    await fails(
      patchEntry(mira.id, { expectedVersion: mira.version, fields: { [role.id]: "admiral" } }),
      400,
      "invalid_request",
    );
    const set = await ok<EntryDto>(
      patchEntry(mira.id, { expectedVersion: mira.version, fields: { [role.id]: "pilot" } }),
    );
    expect(set.fields[role.id]).toBe("pilot");

    const refused = await fails(
      send(
        fieldItem.PATCH,
        `/api/v1/codex/fields/${role.id}`,
        { fieldId: role.id },
        { expectedVersion: role.version, kind: "text" },
        { method: "PATCH" },
      ),
      409,
      "confirm_required",
    );
    expect(refused.error.details?.impact).toMatchObject({ values: 1, converted: 1, cleared: 0 });
    await ok<FieldDto>(
      send(
        fieldItem.PATCH,
        `/api/v1/codex/fields/${role.id}`,
        { fieldId: role.id },
        { expectedVersion: role.version, kind: "text", confirm: true },
        { method: "PATCH" },
      ),
    );
    const after = await ok<EntryDto>(
      send(entryItem.GET, `/api/v1/codex/entries/${mira.id}`, { entryId: mira.id }),
    );
    expect(after.fields[role.id]).toBe("Pilot");
    // The change kept the entry's previous state as a revision.
    const revisions = await ok<EntryRevisionDto[]>(
      send(entryRevisions.GET, `/api/v1/codex/entries/${mira.id}/revisions`, { entryId: mira.id }),
    );
    expect(revisions.map((r) => r.reason)).toContain("before_destructive");
  });
});

describe("story state (the Mira fixture)", () => {
  it("resolves an entry scene by scene without leaking later changes", async () => {
    const { a, a1, a2, a3, b1 } = await harbor();
    const created = await entry(a.id, { type: "character", name: "Mira", scope: "series" });
    const mira = await ok<EntryDto>(
      patchEntry(created.id, {
        expectedVersion: created.version,
        description: doc(p("A harbor pilot.")),
      }),
    );
    await ok<ProgressionDto>(
      send(
        entryProgressions.POST,
        `/api/v1/codex/entries/${mira.id}/progressions`,
        { entryId: mira.id },
        { anchorSceneId: a2.id, operation: "replace", value: doc(p("Warden of the Tide.")) },
      ),
      201,
    );
    await ok<ProgressionDto>(
      send(
        entryProgressions.POST,
        `/api/v1/codex/entries/${mira.id}/progressions`,
        { entryId: mira.id },
        { anchorSceneId: b1.id, operation: "append", value: doc(p("Lost her sight.")) },
      ),
      201,
    );

    expect(firstText((await resolve(mira.id, a1.id)).description)).toBe("A harbor pilot.");
    expect(firstText((await resolve(mira.id, a2.id, false)).description)).toBe("A harbor pilot.");
    const atA2 = await resolve(mira.id, a2.id);
    expect(firstText(atA2.description)).toBe("Warden of the Tide.");
    expect(atA2.later).toHaveLength(1);
    expect(JSON.stringify((await resolve(mira.id, a3.id)).description)).not.toContain(
      "Lost her sight",
    );
    const inBookTwo = await resolve(mira.id, b1.id);
    expect(JSON.stringify(inBookTwo.description)).toContain("Lost her sight");
    expect(JSON.stringify(inBookTwo.description)).toContain("Warden of the Tide");

    // The stored entry never changes.
    const stored = await ok<EntryDto>(
      send(entryItem.GET, `/api/v1/codex/entries/${mira.id}`, { entryId: mira.id }),
    );
    expect(firstText(stored.description)).toBe("A harbor pilot.");

    // An archived anchor is left out, with a warning.
    const fresh = await sceneOf(a.id, a2.id);
    await ok<unknown>(
      send(
        sceneLifecycle.POST,
        `/api/v1/scenes/${a2.id}/lifecycle`,
        { sceneId: a2.id },
        { expectedVersion: fresh.version, action: "archive" },
      ),
    );
    const archived = await resolve(mira.id, a3.id);
    expect(firstText(archived.description)).toBe("A harbor pilot.");
    expect(archived.warnings.map((w) => w.reason)).toEqual(["anchor_archived"]);
    const listed = await ok<ProgressionDto[]>(
      send(entryProgressions.GET, `/api/v1/codex/entries/${mira.id}/progressions`, {
        entryId: mira.id,
      }),
    );
    expect(listed.map((x) => x.warning)).toContain("anchor_archived");
  });

  it("refuses anchors outside the entry's books", async () => {
    const { a, b1 } = await harbor();
    const key = await entry(a.id, { type: "item", name: "Brine Key" });
    await fails(
      send(
        entryProgressions.POST,
        `/api/v1/codex/entries/${key.id}/progressions`,
        { entryId: key.id },
        { anchorSceneId: b1.id, operation: "append", value: doc(p("Rusted.")) },
      ),
      409,
      "anchor_out_of_scope",
    );
  });
});

describe("scope changes", () => {
  it("previews and detaches links in other books when a series entry moves to one book", async () => {
    const { a, b, b1 } = await harbor();
    const mira = await entry(a.id, { type: "character", name: "Mira", scope: "series" });
    await ok<SceneDto>(patchScene(b1, { referenceIds: [mira.id] }));

    const preview = await ok<ScopeImpactDto>(
      send(entryScope.GET, `/api/v1/codex/entries/${mira.id}/scope?to=novel&novelId=${a.id}`, {
        entryId: mira.id,
      }),
    );
    expect(preview.references.map((r) => r.sceneId)).toEqual([b1.id]);
    await fails(
      send(
        entryScope.POST,
        `/api/v1/codex/entries/${mira.id}/scope`,
        { entryId: mira.id },
        { expectedVersion: mira.version, to: "novel", novelId: a.id },
      ),
      409,
      "confirm_required",
    );
    const moved = await ok<EntryDto>(
      send(
        entryScope.POST,
        `/api/v1/codex/entries/${mira.id}/scope`,
        { entryId: mira.id },
        { expectedVersion: mira.version, to: "novel", novelId: a.id, confirm: "detach" },
      ),
    );
    expect(moved.scope).toMatchObject({ kind: "novel", id: a.id });
    expect((await list(b.id)).map((e) => e.id)).not.toContain(mira.id);
    const scene = await sceneOf(b.id, b1.id);
    expect(scene.referenceIds).toEqual([]);
  });

  it("asks before a book leaves its series and can copy the series entries it uses", async () => {
    const { a, b1, b } = await harbor();
    const mira = await entry(a.id, {
      type: "character",
      name: "Mira",
      scope: "series",
      aliases: ["the Warden"],
    });
    await ok<SceneDto>(patchScene(b1, { referenceIds: [mira.id], povEntryId: mira.id }));

    const impact = await ok<MembershipImpactDto>(
      send(membershipRoute.GET, `/api/v1/novels/${b.id}/membership-impact`, { novelId: b.id }),
    );
    expect(impact).toMatchObject({ references: 1, povScenes: 1, entries: [{ id: mira.id }] });
    const leave = (body: Record<string, unknown>) =>
      send(
        novelItem.PATCH,
        `/api/v1/novels/${b.id}`,
        { novelId: b.id },
        { expectedVersion: b.version, seriesId: null, ...body },
        { method: "PATCH" },
      );
    await fails(leave({}), 409, "codex_impact");
    await ok<NovelDto>(leave({ codexResolution: "copy" }));

    const own = await list(b.id);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({
      name: "Mira",
      aliases: ["the Warden"],
      scope: { kind: "novel", id: b.id },
    });
    const scene = await sceneOf(b.id, b1.id);
    expect(scene.referenceIds).toEqual([own[0]?.id]);
    expect(scene.povEntryId).toBe(own[0]?.id);
    // The series entry is untouched and still in book A.
    expect((await list(a.id)).map((e) => e.id)).toEqual([mira.id]);
  });

  it("restoring a book on its own also resolves its Codex links", async () => {
    const { a, b, b1, series } = await harbor();
    const mira = await entry(a.id, { type: "character", name: "Mira", scope: "series" });
    await ok<SceneDto>(patchScene(b1, { referenceIds: [mira.id], povEntryId: mira.id }));
    const trash = await ok<NovelDto>(
      send(
        novelLifecycle.POST,
        `/api/v1/novels/${b.id}/lifecycle`,
        { novelId: b.id },
        { expectedVersion: b.version, action: "trash" },
      ),
    );
    await db.series.update({ where: { id: series.id }, data: { archivedAt: new Date() } });
    const restore = (body: Record<string, unknown>) =>
      send(
        novelLifecycle.POST,
        `/api/v1/novels/${b.id}/lifecycle`,
        { novelId: b.id },
        { expectedVersion: trash.version, action: "untrash", detachFromSeries: true, ...body },
      );
    await fails(restore({}), 409, "codex_impact");
    await ok<NovelDto>(restore({ codexResolution: "detach" }));
    const scene = await sceneOf(b.id, b1.id);
    expect(scene.referenceIds).toEqual([]);
    expect(scene.povEntryId).toBeNull();
    // The cleared point of view is in the scene's details history (ADR-114).
    const changes = await db.sceneDetailChange.findMany({
      where: { sceneId: b1.id },
      orderBy: { createdAt: "asc" },
    });
    expect(changes.at(-1)?.changes).toEqual({ povEntryId: { from: mira.id, to: null } });
  });
});

describe("revisions", () => {
  it("restores an earlier state of an entry as a new version", async () => {
    const solo = await novel("Lone Lantern");
    const lore = await entry(solo.id, { type: "lore", name: "Old Law", aliases: ["the Code"] });
    const checkpoint = await ok<EntryRevisionDto>(
      send(
        entryRevisions.POST,
        `/api/v1/codex/entries/${lore.id}/revisions`,
        { entryId: lore.id },
        { label: "First draft" },
      ),
      201,
    );
    const renamed = await ok<EntryDto>(
      patchEntry(lore.id, { expectedVersion: lore.version, name: "New Law", aliases: [] }),
    );
    await fails(
      send(
        entryRevisionRestore.POST,
        `/api/v1/codex/entry-revisions/${checkpoint.id}/restore`,
        { revisionId: checkpoint.id },
        { expectedVersion: lore.version },
      ),
      409,
      "version_conflict",
    );
    const restored = await ok<EntryDto>(
      send(
        entryRevisionRestore.POST,
        `/api/v1/codex/entry-revisions/${checkpoint.id}/restore`,
        { revisionId: checkpoint.id },
        { expectedVersion: renamed.version },
      ),
    );
    expect(restored).toMatchObject({ name: "Old Law", aliases: ["the Code"] });
    expect(restored.version).toBeGreaterThan(renamed.version);
    const history = await ok<EntryRevisionDto[]>(
      send(entryRevisions.GET, `/api/v1/codex/entries/${lore.id}/revisions`, { entryId: lore.id }),
    );
    expect(history.map((r) => r.reason)).toContain("before_restore");
  });

  it("entry and snippet revisions cannot be changed, even directly in the database", async () => {
    const solo = await novel("Fixed Lantern");
    const lore = await entry(solo.id, { type: "lore", name: "Old Law" });
    const checkpoint = await ok<EntryRevisionDto>(
      send(
        entryRevisions.POST,
        `/api/v1/codex/entries/${lore.id}/revisions`,
        { entryId: lore.id },
        { label: "Kept" },
      ),
      201,
    );
    await expect(
      db.codexEntryRevision.update({ where: { id: checkpoint.id }, data: { label: "tampered" } }),
    ).rejects.toThrow(/immutable/);
    const note = await ok<SnippetDto>(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${solo.id}/snippets`,
        { novelId: solo.id },
        {
          title: "Kept note",
        },
      ),
      201,
    );
    await ok(
      send(
        snippetBody.PUT,
        `/api/v1/snippets/${note.id}/body`,
        { snippetId: note.id },
        {
          expectedVersion: note.bodyVersion,
          clientId: CLIENT,
          schemaVersion: 1,
          doc: doc(p("Fixed")),
        },
      ),
    );
    const snap = await ok<SnippetRevisionDto>(
      send(
        snippetRevisions.POST,
        `/api/v1/snippets/${note.id}/revisions`,
        { snippetId: note.id },
        { label: "Kept" },
      ),
      201,
    );
    await expect(
      db.snippetRevision.update({ where: { id: snap.id }, data: { label: "tampered" } }),
    ).rejects.toThrow(/immutable/);
  });

  it("stores a square picture for an entry and serves it to the owner only", async () => {
    const solo = await novel("Picture Lantern");
    const person = await entry(solo.id, { type: "character", name: "Mira" });
    const picture = await sharp({
      create: { width: 600, height: 300, channels: 3, background: { r: 47, g: 111, b: 104 } },
    })
      .png()
      .toBuffer();
    const upload = (file: Buffer, expectedVersion: number, as = cookie) => {
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(file)], { type: "image/png" }), "mira.png");
      form.set("expectedVersion", String(expectedVersion));
      return call(
        entryThumbnail.PUT,
        new Request(`${ORIGIN}/api/v1/codex/entries/${person.id}/thumbnail`, {
          method: "PUT",
          headers: { cookie: as, origin: ORIGIN },
          body: form,
        }),
        { entryId: person.id },
      );
    };
    await fails(upload(picture, person.version + 5), 409, "version_conflict");
    await fails(upload(Buffer.from("not an image"), person.version), 400, "invalid_request");
    const updated = await ok<EntryDto>(upload(picture, person.version));
    expect(updated.thumbnailAssetId).not.toBeNull();
    expect(updated.version).toBeGreaterThan(person.version);
    const assetId = updated.thumbnailAssetId ?? "";
    const served = await call(
      assetGet,
      makeRequest(`/api/v1/assets/${assetId}/thumb`, { cookie }),
      { assetId, variant: "thumb" },
    );
    expect(served.status).toBe(200);
    const meta = await sharp(Buffer.from(await served.arrayBuffer())).metadata();
    expect(meta.width).toBe(meta.height);
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const hidden = await call(
      assetGet,
      makeRequest(`/api/v1/assets/${assetId}/thumb`, { cookie: other }),
      { assetId, variant: "thumb" },
    );
    expect(hidden.status).toBe(404);
  });

  it("crops an entry picture on upload and re-crops it from the stored original", async () => {
    const solo = await novel("Crop Lantern");
    const person = await entry(solo.id, { type: "character", name: "Mira" });
    const picture = await sharp({
      create: { width: 800, height: 400, channels: 3, background: { r: 200, g: 40, b: 40 } },
    })
      .png()
      .toBuffer();
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(picture)], { type: "image/png" }), "mira.png");
    form.set("expectedVersion", String(person.version));
    form.set("crop", JSON.stringify({ x: 0, y: 0, width: 300, height: 300 }));
    const put = (body: FormData) =>
      call(
        entryThumbnail.PUT,
        new Request(`${ORIGIN}/api/v1/codex/entries/${person.id}/thumbnail`, {
          method: "PUT",
          headers: { cookie, origin: ORIGIN },
          body,
        }),
        { entryId: person.id },
      );
    const cropped = await ok<EntryDto>(put(form));
    const first = await db.asset.findUniqueOrThrow({
      where: { id: cropped.thumbnailAssetId ?? "" },
    });
    expect(first.crop).toEqual({ x: 0, y: 0, width: 300, height: 300 });

    const notSquare = new FormData();
    notSquare.set("file", new Blob([new Uint8Array(picture)], { type: "image/png" }), "m.png");
    notSquare.set("expectedVersion", String(cropped.version));
    notSquare.set("crop", JSON.stringify({ x: 0, y: 0, width: 400, height: 200 }));
    await fails(put(notSquare), 400, "invalid_request");

    const recrop = (body: Record<string, unknown>) =>
      send(
        entryThumbnail.PATCH,
        `/api/v1/codex/entries/${person.id}/thumbnail`,
        { entryId: person.id },
        body,
        {
          method: "PATCH",
        },
      );
    await fails(
      recrop({ expectedVersion: cropped.version, crop: { x: 700, y: 0, width: 300, height: 300 } }),
      400,
      "invalid_request",
    );
    const moved = await ok<EntryDto>(
      recrop({
        expectedVersion: cropped.version,
        crop: { x: 400, y: 50, width: 300, height: 300 },
        altText: "Mira at the helm",
      }),
    );
    expect(moved.version).toBe(cropped.version + 1);
    const second = await db.asset.findUniqueOrThrow({
      where: { id: moved.thumbnailAssetId ?? "" },
    });
    expect(second.crop).toEqual({ x: 400, y: 50, width: 300, height: 300 });
    expect(second.altText).toBe("Mira at the helm");
    expect(second.sha256).toBe(first.sha256);
    expect((await db.asset.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("orphaned");
    await fails(
      recrop({ expectedVersion: cropped.version, crop: { x: 0, y: 0, width: 300, height: 300 } }),
      409,
      "version_conflict",
    );
  });
});

describe("snippets", () => {
  it("persists, autosaves idempotently, versions and exports a snippet", async () => {
    const { a, b } = await harbor();
    const created = await ok<SnippetDto>(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${a.id}/snippets`,
        { novelId: a.id },
        { title: "Tide tables", scope: "series", category: "Research" },
      ),
      201,
    );
    expect(
      (
        await ok<SnippetSummaryDto[]>(
          send(novelSnippets.GET, `/api/v1/novels/${b.id}/snippets`, { novelId: b.id }),
        )
      ).map((s) => s.id),
    ).toEqual([created.id]);

    const save = (expectedVersion: number, text: string, clientId = CLIENT) =>
      send(
        snippetBody.PUT,
        `/api/v1/snippets/${created.id}/body`,
        { snippetId: created.id },
        { expectedVersion, clientId, schemaVersion: 1, doc: doc(p(text)) },
        { method: "PUT" },
      );
    const first = await ok<SaveResultDto>(save(1, "High water at noon."));
    expect(first).toMatchObject({ version: 2, replayed: false });
    expect(await ok<SaveResultDto>(save(1, "High water at noon."))).toMatchObject({
      version: 2,
      replayed: true,
    });
    await fails(save(1, "Another tab", "tab-other0001"), 409, "version_conflict");
    // Manuscript-only nodes are refused in a note.
    await fails(
      send(
        snippetBody.PUT,
        `/api/v1/snippets/${created.id}/body`,
        { snippetId: created.id },
        {
          expectedVersion: 2,
          clientId: CLIENT,
          schemaVersion: 1,
          doc: doc({ type: "sceneBeat", content: [] }),
        },
        { method: "PUT" },
      ),
      400,
      "invalid_document",
    );

    const starred = await ok<SnippetDto>(
      send(
        snippetItem.PATCH,
        `/api/v1/snippets/${created.id}`,
        { snippetId: created.id },
        { expectedVersion: created.version, starred: true, pinned: true },
        { method: "PATCH" },
      ),
    );
    expect(starred).toMatchObject({ starred: true, pinned: true, bodyVersion: 2 });

    const checkpoint = await ok<SnippetRevisionDto>(
      send(
        snippetRevisions.POST,
        `/api/v1/snippets/${created.id}/revisions`,
        { snippetId: created.id },
        { label: "noon" },
      ),
      201,
    );
    await ok<SaveResultDto>(save(2, "Low water at six."));
    const restored = await ok<SnippetDto>(
      send(
        snippetRevisionRestore.POST,
        `/api/v1/snippet-revisions/${checkpoint.id}/restore`,
        { revisionId: checkpoint.id },
        { expectedVersion: 3 },
      ),
    );
    expect(firstText(restored.doc)).toBe("High water at noon.");
    expect(restored.bodyVersion).toBe(4);

    const exported = await send(
      snippetExport.GET,
      `/api/v1/snippets/${created.id}/export?format=markdown`,
      { snippetId: created.id },
    );
    expect(exported.headers.get("content-disposition")).toContain("Tide tables.md");
    expect(await exported.text()).toBe("# Tide tables\n\nHigh water at noon.\n");

    const trashed = await ok<SnippetDto>(
      send(
        snippetLifecycle.POST,
        `/api/v1/snippets/${created.id}/lifecycle`,
        { snippetId: created.id },
        { action: "trash", expectedVersion: restored.version },
      ),
    );
    expect(trashed.pinned).toBe(false);
    expect(
      await ok<SnippetSummaryDto[]>(
        send(novelSnippets.GET, `/api/v1/novels/${a.id}/snippets`, { novelId: a.id }),
      ),
    ).toEqual([]);
    const back = await ok<SnippetDto>(
      send(
        snippetLifecycle.POST,
        `/api/v1/snippets/${created.id}/lifecycle`,
        { snippetId: created.id },
        { action: "restore", expectedVersion: trashed.version },
      ),
    );
    expect(back.deletedAt).toBeNull();
    expect(firstText(back.doc)).toBe("High water at noon.");
  });
});

describe("copies and purge", () => {
  it("duplicating a scene keeps its references; purging a book removes its Codex", async () => {
    const solo = await novel("Lone Lantern");
    const [s1] = await scenes(solo.id, 1);
    if (!s1) throw new Error("setup");
    const lore = await entry(solo.id, { type: "lore", name: "Old Law" });
    const linked = await ok<SceneDto>(patchScene(s1, { referenceIds: [lore.id] }));
    await ok<StructureDto>(
      send(
        sceneDuplicate.POST,
        `/api/v1/scenes/${s1.id}/duplicate`,
        { sceneId: s1.id },
        { expectedVersion: linked.version },
      ),
      201,
    );
    const all = await allScenes(solo.id);
    expect(all).toHaveLength(2);
    expect(all.map((scene) => scene.referenceIds)).toEqual([[lore.id], [lore.id]]);

    await ok<SnippetDto>(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${solo.id}/snippets`,
        { novelId: solo.id },
        { title: "Scrap" },
      ),
      201,
    );
    const trashed = await ok<NovelDto>(
      send(
        novelLifecycle.POST,
        `/api/v1/novels/${solo.id}/lifecycle`,
        { novelId: solo.id },
        { expectedVersion: solo.version, action: "trash" },
      ),
    );
    const purge = await send(
      novelItem.DELETE,
      `/api/v1/novels/${solo.id}`,
      { novelId: solo.id },
      { expectedVersion: trashed.version, confirmTitle: "Lone Lantern" },
      { method: "DELETE" },
    );
    expect(purge.status).toBe(204);
    expect(await db.codexEntry.count()).toBe(0);
    expect(await db.snippet.count()).toBe(0);
    expect(await db.sceneReference.count()).toBe(0);
  });
});

describe("mentions by act, chapter and scene, and appear-together (P17-05, CDX-022, ADR-139)", () => {
  async function setup() {
    const h = await harbor();
    const mira = await entry(h.a.id, { type: "character", name: "Mira", scope: "series" });
    const tam = await entry(h.a.id, { type: "character", name: "Tam" });
    const oro = await entry(h.a.id, { type: "character", name: "Oro" });
    await write(h.a1.id, "Mira and Tam rowed out past the breakwater.");
    await write(h.a2.id, "Tam waited by the lamp.");
    await ok<SceneDto>(patchScene(h.a2, { referenceIds: [mira.id], povEntryId: oro.id }));
    await write(h.a3.id, "Mira, Tam and Oro shared the last of the bread.");
    await write(h.b1.id, "Mira and Tam again, in another book.");
    await ok(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${h.a.id}/snippets`,
        { novelId: h.a.id },
        { title: "Notes", doc: doc(p("Mira and Oro should meet.")) },
      ),
      201,
    );
    await drain();
    return { ...h, mira, tam, oro };
  }

  it("places each scene mention by book, act, chapter and scene, in story order", async () => {
    const { a, b, a1, b1, mira } = await setup();
    // An act without a title is numbered.
    await db.act.updateMany({ where: { novelId: b.id }, data: { title: "" } });
    const found = await mentions(mira.id);
    const scenesOnly = found.mentions.filter((m) => m.place);
    expect(scenesOnly.map((m) => m.sceneId)).toEqual([
      a1.id,
      found.mentions.find((m) => m.excerpt.includes("bread"))?.sceneId,
      b1.id,
    ]);
    expect(scenesOnly[0]?.place).toMatchObject({
      book: { id: a.id, label: "Book 1 · Tidewater Oath" },
      act: { label: "One" },
      chapter: { label: "C" },
      scene: { id: a1.id, label: "Scene 1" },
      archived: false,
    });
    expect(scenesOnly[2]?.place).toMatchObject({
      book: { id: b.id, label: "Book 2 · Saltmarsh Crown" },
      act: { label: "Act 1" },
    });
    const orders = scenesOnly.map((m) => m.place?.order ?? -1);
    expect([...orders].sort((x, y) => x - y)).toEqual(orders);
    // Musings come after the scenes and have no place.
    const musing = found.mentions.find((m) => m.sourceType === "snippet");
    expect(musing?.place).toBeNull();
    expect(found.mentions.indexOf(musing as MentionDto)).toBeGreaterThan(
      found.mentions.indexOf(scenesOnly[2] as MentionDto),
    );
  });

  it("says when scenes saved moments ago are still being checked", async () => {
    const { a, a1 } = await setup();
    const read = () =>
      ok<GraphDto>(send(graphRoute.GET, `/api/v1/novels/${a.id}/graph`, { novelId: a.id }));
    const before = await read();
    const saved = await write(a1.id, "Mira rowed out alone.", 1);
    expect((await read()).pendingScenes).toBe(1);
    await drain();
    const after = await read();
    expect(after.pendingScenes).toBe(0);
    expect(after.together).not.toEqual(before.together);
    // A check that has been stuck for long is not waited for.
    await write(a1.id, "Mira and Tam rowed out.", saved.version);
    await db.$executeRaw`UPDATE "MentionSource" SET "updatedAt" = now() - interval '1 hour'
      WHERE state = 'pending'`;
    expect((await read()).pendingScenes).toBe(0);
  });

  it("counts the scenes two entries share by text, reference and point of view", async () => {
    const { a, b, a1, a2, a3, mira, tam, oro } = await setup();
    // An archived scene is left out.
    const fresh = await sceneOf(a.id, a3.id);
    await ok<unknown>(
      send(
        sceneLifecycle.POST,
        `/api/v1/scenes/${a3.id}/lifecycle`,
        { sceneId: a3.id },
        { expectedVersion: fresh.version, action: "archive" },
      ),
    );
    const graph = await ok<GraphDto>(
      send(graphRoute.GET, `/api/v1/novels/${a.id}/graph`, { novelId: a.id }),
    );
    expect(graph.pendingScenes).toBe(0);
    const named = new Map([mira, tam, oro].map((e) => [e.id, e.name]));
    const pairs = (g: GraphDto) =>
      g.together
        .map(
          (t) =>
            `${[named.get(t.sourceId), named.get(t.targetId)].sort().join("–")} ${String(t.scenes)}`,
        )
        .sort();
    // Mira and Tam: a1 (both in the text) and a2 (Mira by reference); Oro is a2's point of
    // view; the archived a3 (all three) doesn't count; the musing (Mira and Oro) doesn't either.
    expect(pairs(graph)).toEqual(["Mira–Oro 1", "Mira–Tam 2", "Oro–Tam 1"]);
    for (const t of graph.together) expect(t.sourceId < t.targetId).toBe(true);
    // Nothing is stored and no relation is made.
    expect(await db.codexRelation.count()).toBe(0);
    // Another book's scenes don't count: book two's graph sees Mira, not Tam (book one's).
    const other = await ok<GraphDto>(
      send(graphRoute.GET, `/api/v1/novels/${b.id}/graph`, { novelId: b.id }),
    );
    expect(other.together).toEqual([]);

    const shared = await ok<TogetherScenesDto>(
      send(togetherRoute.GET, `/api/v1/novels/${a.id}/graph/together?a=${mira.id}&b=${tam.id}`, {
        novelId: a.id,
      }),
    );
    expect(shared.a).toEqual({ id: mira.id, name: "Mira" });
    expect(shared.scenes.map((s) => [s.sceneId, s.how.a, s.how.b])).toEqual([
      [a1.id, ["mention"], ["mention"]],
      [a2.id, ["reference"], ["mention"]],
    ]);
    expect(shared.scenes[0]?.place).toMatchObject({
      book: null,
      act: { label: "One" },
      scene: { label: "Scene 1" },
    });
    expect(shared.scenes[0]?.excerpts.map((e) => e.entryId).sort()).toEqual(
      [mira.id, tam.id].sort(),
    );
    const pov = await ok<TogetherScenesDto>(
      send(togetherRoute.GET, `/api/v1/novels/${a.id}/graph/together?a=${oro.id}&b=${tam.id}`, {
        novelId: a.id,
      }),
    );
    expect(pov.scenes.map((s) => [s.sceneId, s.how.a, s.excerpts.length])).toEqual([
      [a2.id, ["pov"], 1],
    ]);

    // Only entries the graph shows: not the same twice, not another book's, not archived.
    const together = (x: string, y: string, novelId = a.id) =>
      send(togetherRoute.GET, `/api/v1/novels/${novelId}/graph/together?a=${x}&b=${y}`, {
        novelId,
      });
    await fails(together(mira.id, mira.id), 404, "not_found");
    await fails(together(mira.id, tam.id, b.id), 404, "not_found");
    await fails(together(mira.id, "not-a-uuid"), 400, "invalid_request");
    await db.codexEntry.update({ where: { id: oro.id }, data: { archivedAt: new Date() } });
    await fails(together(oro.id, tam.id), 404, "not_found");
    expect(
      (
        await ok<GraphDto>(send(graphRoute.GET, `/api/v1/novels/${a.id}/graph`, { novelId: a.id }))
      ).together.map((t) => t.scenes),
    ).toEqual([2]);
  });
});
