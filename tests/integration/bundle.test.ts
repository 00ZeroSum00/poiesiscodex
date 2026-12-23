import { ADDED_IN } from "@/server/services/bundle/format.ts";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryProgressions from "@/app/api/v1/codex/entries/[entryId]/progressions/route.ts";
import * as entryRelations from "@/app/api/v1/codex/entries/[entryId]/relations/route.ts";
import * as entryRevisions from "@/app/api/v1/codex/entries/[entryId]/revisions/route.ts";
import * as entryItem from "@/app/api/v1/codex/entries/[entryId]/route.ts";
import * as entryThumbnail from "@/app/api/v1/codex/entries/[entryId]/thumbnail/route.ts";
import * as imports from "@/app/api/v1/imports/route.ts";
import * as libraryAssetLinks from "@/app/api/v1/library-assets/[libraryAssetId]/links/route.ts";
import * as libraryAssets from "@/app/api/v1/library-assets/route.ts";
import * as mapFeatures from "@/app/api/v1/maps/[mapId]/features/route.ts";
import * as mapLayers from "@/app/api/v1/maps/[mapId]/layers/route.ts";
import * as novelCalendars from "@/app/api/v1/novels/[novelId]/calendars/route.ts";
import * as novelEvents from "@/app/api/v1/novels/[novelId]/events/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelBundle from "@/app/api/v1/novels/[novelId]/bundle/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelFields from "@/app/api/v1/novels/[novelId]/codex/fields/route.ts";
import * as novelCover from "@/app/api/v1/novels/[novelId]/cover/route.ts";
import * as novelLabels from "@/app/api/v1/novels/[novelId]/labels/route.ts";
import * as novelSnippets from "@/app/api/v1/novels/[novelId]/snippets/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneCheckpoint from "@/app/api/v1/scenes/[sceneId]/revisions/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as sceneItem from "@/app/api/v1/scenes/[sceneId]/route.ts";
import * as docLinks from "@/app/api/v1/research-documents/[researchDocumentId]/links/route.ts";
import * as researchDocuments from "@/app/api/v1/research-documents/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as seriesBundle from "@/app/api/v1/series/[seriesId]/bundle/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { createZip, readZip } from "@/server/archive/zip.ts";
import { db } from "@/server/db/client.ts";
import { runOnce } from "@/server/jobs/worker.ts";
import { readSource, readVariant } from "@/server/services/assets/storage.ts";
import type { LibraryAssetDto } from "@/shared/schemas/assets.ts";
import type { ImportResultDto, ImportSummaryDto } from "@/shared/schemas/bundle.ts";
import type { ResearchDocumentDto } from "@/shared/schemas/research.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import type { EntryDto, FieldDto, SnippetDto } from "@/shared/schemas/codex.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
import type { ActDto, ChapterDto, LabelDto, SceneDto } from "@/shared/schemas/structure.ts";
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

// Project bundles (IO-003, IO-004, IO-011, ADR-070, MP§11 Phase 6 gate): export a novel or a
// series, check and import it as a new project, and compare the two field by field.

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
interface Envelope {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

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
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]): DocJson => ({ type: "doc", content });

async function drain(): Promise<void> {
  for (let i = 0; i < 1000; i++) if ((await runOnce(db)) === null) return;
  throw new Error("jobs did not drain");
}

async function picture(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 120, g: 60, b: 140 } },
  })
    .png()
    .toBuffer();
}

function multipart(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  form: FormData,
  method = "PUT",
  as = cookie,
) {
  return call(
    handler,
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { cookie: as, origin: ORIGIN },
      body: form,
    }),
    params,
  );
}

async function scenes(novelId: string, chapters: number, perChapter: number): Promise<SceneDto[]> {
  const act = await ok<ActDto>(
    send(novelActs.POST, `/api/v1/novels/${novelId}/acts`, { novelId }, { title: "Part One" }),
    201,
  );
  const out: SceneDto[] = [];
  let chapterAfter: string | undefined;
  for (let c = 0; c < chapters; c++) {
    const chapter: ChapterDto = await ok<ChapterDto>(
      send(
        actChapters.POST,
        `/api/v1/acts/${act.id}/chapters`,
        { actId: act.id },
        {
          title: `Chapter ${String(c + 1)}`,
          subtitle: c === 0 ? "In which it begins" : "",
          ...(chapterAfter ? { afterId: chapterAfter } : {}),
        },
      ),
      201,
    );
    chapterAfter = chapter.id;
    let after: string | undefined;
    for (let s = 0; s < perChapter; s++) {
      const scene: SceneDto = await ok<SceneDto>(
        send(
          chapterScenes.POST,
          `/api/v1/chapters/${chapter.id}/scenes`,
          { chapterId: chapter.id },
          {
            title: `Scene ${String(c + 1)}.${String(s + 1)}`,
            summary: `Summary of ${String(c + 1)}.${String(s + 1)}`,
            ...(after ? { afterId: after } : {}),
          },
        ),
        201,
      );
      after = scene.id;
      out.push(scene);
    }
  }
  return out;
}

async function write(sceneId: string, text: string, expectedVersion = 0) {
  return ok<{ version: number }>(
    send(
      sceneContent.PUT,
      `/api/v1/scenes/${sceneId}/content`,
      { sceneId },
      {
        expectedVersion,
        clientId: "tab-bundle01",
        schemaVersion: 1,
        doc: doc(p(text), { type: "sceneBeat", attrs: { instruction: "Beat for " + text } }),
      },
      { method: "PUT" },
    ),
  );
}

async function entry(novelId: string, body: Record<string, unknown>): Promise<EntryDto> {
  return ok<EntryDto>(
    send(novelCodex.POST, `/api/v1/novels/${novelId}/codex`, { novelId }, body),
    201,
  );
}

/** A series with two books and every kind of data the bundle carries. */
async function richSeries() {
  const series = await ok<SeriesDto>(
    send(
      seriesList.POST,
      "/api/v1/series",
      {},
      { title: "Harbor Lights", description: "Two books." },
    ),
    201,
  );
  const a = await ok<NovelDto>(
    send(
      novels.POST,
      "/api/v1/novels",
      {},
      { title: "Tidewater Oath", seriesId: series.id, subtitle: "Book one" },
    ),
    201,
  );
  const b = await ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title: "Saltmarsh Crown", seriesId: series.id }),
    201,
  );
  const aScenes = await scenes(a.id, 2, 2);
  const bScenes = await scenes(b.id, 1, 1);
  const [a1, a2, a3] = aScenes;
  const [b1] = bScenes;
  if (!a1 || !a2 || !a3 || !b1) throw new Error("setup");
  await write(a1.id, "Mira watched the Brine Key glitter.");
  await write(a2.id, "The harbor slept.");
  await write(b1.id, "Mira came home.");
  await ok(
    send(
      sceneCheckpoint.POST,
      `/api/v1/scenes/${a1.id}/revisions`,
      { sceneId: a1.id },
      { label: "First draft", expectedVersion: 1 },
    ),
    201,
  );

  const label = await ok<LabelDto>(
    send(
      novelLabels.POST,
      `/api/v1/novels/${a.id}/labels`,
      { novelId: a.id },
      { name: "Twist", color: "plum" },
    ),
    201,
  );
  const mira = await entry(a.id, {
    type: "character",
    name: "Mira",
    scope: "series",
    aliases: ["Mir", "the pilot"],
  });
  const key = await entry(a.id, { type: "item", name: "Brine Key" });
  const fog = await entry(b.id, { type: "location", name: "Fogwall" });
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
  const owner = await ok<FieldDto>(
    send(
      novelFields.POST,
      `/api/v1/novels/${a.id}/codex/fields`,
      { novelId: a.id },
      { label: "Kept by", kind: "entry_ref", appliesTo: ["item"] },
    ),
    201,
  );
  const miraSet = await ok<EntryDto>(
    send(
      entryItem.PATCH,
      `/api/v1/codex/entries/${mira.id}`,
      { entryId: mira.id },
      {
        expectedVersion: mira.version,
        fields: { [role.id]: "pilot" },
        description: doc(p("A harbor pilot.")),
        links: [{ label: "Map", url: "https://example.test/map" }],
      },
      { method: "PATCH" },
    ),
  );
  await ok<EntryDto>(
    send(
      entryItem.PATCH,
      `/api/v1/codex/entries/${key.id}`,
      { entryId: key.id },
      { expectedVersion: key.version, fields: { [owner.id]: mira.id } },
      { method: "PATCH" },
    ),
  );
  await ok(
    send(
      entryRevisions.POST,
      `/api/v1/codex/entries/${mira.id}/revisions`,
      { entryId: mira.id },
      { label: "Before book two" },
    ),
    201,
  );
  await ok(
    send(
      entryRelations.POST,
      `/api/v1/codex/entries/${key.id}/relations`,
      { entryId: key.id },
      { targetId: mira.id, kind: "belongs to" },
    ),
    201,
  );
  await ok(
    send(
      entryProgressions.POST,
      `/api/v1/codex/entries/${mira.id}/progressions`,
      { entryId: mira.id },
      { anchorSceneId: a2.id, operation: "replace", value: doc(p("Warden of the Tide.")) },
    ),
    201,
  );
  await ok(
    send(
      entryProgressions.POST,
      `/api/v1/codex/entries/${mira.id}/progressions`,
      { entryId: mira.id },
      { anchorSceneId: b1.id, operation: "append", value: doc(p("Lost her sight.")) },
    ),
    201,
  );
  await ok(
    send(
      entryProgressions.POST,
      `/api/v1/codex/entries/${mira.id}/progressions`,
      { entryId: mira.id },
      { anchorSceneId: a3.id, operation: "field", fieldId: role.id, value: "warden" },
    ),
    201,
  );
  await ok(
    send(
      sceneItem.PATCH,
      `/api/v1/scenes/${a1.id}`,
      { sceneId: a1.id },
      {
        expectedVersion: await sceneVersion(a1.id),
        povEntryId: mira.id,
        referenceIds: [key.id, mira.id],
        labelIds: [label.id],
        status: "drafted",
      },
      { method: "PATCH" },
    ),
  );
  await ok(
    send(
      sceneItem.PATCH,
      `/api/v1/scenes/${b1.id}`,
      { sceneId: b1.id },
      { expectedVersion: await sceneVersion(b1.id), referenceIds: [fog.id] },
      { method: "PATCH" },
    ),
  );
  await ok<SnippetDto>(
    send(
      novelSnippets.POST,
      `/api/v1/novels/${a.id}/snippets`,
      { novelId: a.id },
      { title: "Tide tables", category: "Research", doc: doc(p("High water at noon.")) },
    ),
    201,
  );
  await ok<SnippetDto>(
    send(
      novelSnippets.POST,
      `/api/v1/novels/${b.id}/snippets`,
      { novelId: b.id },
      { title: "Series glossary", scope: "series", doc: doc(p("Brine: salt water.")) },
    ),
    201,
  );
  const coverForm = new FormData();
  coverForm.set(
    "file",
    new Blob([new Uint8Array(await picture(400, 600))], { type: "image/png" }),
    "cover.png",
  );
  coverForm.set(
    "expectedVersion",
    String((await db.novel.findUniqueOrThrow({ where: { id: a.id } })).version),
  );
  expect(
    (await multipart(novelCover.PUT, `/api/v1/novels/${a.id}/cover`, { novelId: a.id }, coverForm))
      .status,
  ).toBe(200);
  const thumbForm = new FormData();
  thumbForm.set(
    "file",
    new Blob([new Uint8Array(await picture(300, 300))], { type: "image/png" }),
    "mira.png",
  );
  thumbForm.set(
    "expectedVersion",
    String((await db.codexEntry.findUniqueOrThrow({ where: { id: mira.id } })).version),
  );
  expect(
    (
      await multipart(
        entryThumbnail.PUT,
        `/api/v1/codex/entries/${mira.id}/thumbnail`,
        { entryId: mira.id },
        thumbForm,
      )
    ).status,
  ).toBe(200);
  await drain();
  return { series, a, b, a1, a2, a3, b1, mira: miraSet, key, fog, role, owner };
}

async function sceneVersion(id: string): Promise<number> {
  return (await db.scene.findUniqueOrThrow({ where: { id } })).version;
}

async function download(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  as = cookie,
) {
  const res = await call(handler, makeRequest(path, { cookie: as }), params);
  expect(res.status, res.status === 200 ? "" : await res.clone().text()).toBe(200);
  return Buffer.from(await res.arrayBuffer());
}

function upload(file: Buffer, mode: "check" | "import", as = cookie) {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(file)], { type: "application/zip" }), "bundle.zip");
  return multipart(imports.POST, `/api/v1/imports?mode=${mode}`, {}, form, "POST", as);
}

/**
 * Everything a project holds, keyed by names and positions instead of IDs, so an original
 * and its imported copy can be compared directly.
 */
async function projection(novelIds: string[], seriesId: string | null) {
  const owners = {
    OR: [{ novelId: { in: novelIds } }, ...(seriesId ? [{ seriesId }] : [])],
  };
  const entries = await db.codexEntry.findMany({
    where: owners,
    include: {
      aliases: true,
      tags: { include: { tag: true } },
      fieldValues: { include: { field: true } },
      outgoing: true,
      progressions: { orderBy: { sequence: "asc" } },
      revisions: { orderBy: { createdAt: "asc" } },
      thumbnail: true,
    },
    orderBy: { name: "asc" },
  });
  const entryName = new Map(entries.map((row) => [row.id, row.name]));
  const scenes = await db.scene.findMany({
    where: { novelId: { in: novelIds } },
    include: {
      content: true,
      revisions: { orderBy: { createdAt: "asc" } },
      labels: { include: { label: true } },
      references: true,
      chapter: { include: { act: true } },
      novel: { select: { title: true } },
    },
  });
  const sceneName = new Map(scenes.map((row) => [row.id, row.title]));
  const name = (id: string | null) =>
    id ? (entryName.get(id) ?? sceneName.get(id) ?? `?${id}`) : null;
  const novels = await db.novel.findMany({
    where: { id: { in: novelIds } },
    include: { cover: true },
    orderBy: { title: "asc" },
  });
  const snippets = await db.snippet.findMany({
    where: owners,
    include: { revisions: true },
    orderBy: { title: "asc" },
  });
  return {
    novels: novels.map((row) => ({
      title: row.title,
      subtitle: row.subtitle,
      inSeries: row.seriesId !== null,
      seriesRank: row.seriesRank,
      cover: row.cover ? { sha256: row.cover.sha256, crop: row.cover.crop } : null,
    })),
    scenes: scenes
      .map((row) => ({
        // The novel's title keeps scenes with the same titles in two books apart.
        path: `${row.novel.title}/${row.chapter.act.title}/${row.chapter.title}/${row.title}`,
        rank: `${row.chapter.act.rank}/${row.chapter.rank}/${row.rank}`,
        summary: row.summary,
        subtitle: row.chapter.subtitle,
        status: row.status,
        pov: name(row.povEntryId),
        labels: row.labels.map((link) => link.label.name).sort(),
        references: row.references.map((ref) => name(ref.entryId)).sort(),
        doc: row.content?.doc ?? null,
        words: row.content?.wordCount ?? 0,
        searchText: row.content?.searchText ?? null,
        revisions: row.revisions.map((rev) => ({
          label: rev.label,
          reason: rev.reason,
          doc: rev.doc,
        })),
      }))
      .sort((x, y) => x.path.localeCompare(y.path)),
    entries: entries.map((row) => ({
      name: row.name,
      type: row.type,
      scope: row.seriesId ? "series" : "novel",
      description: row.description,
      links: row.links,
      aliases: row.aliases.map((alias) => `${alias.value}:${String(alias.isExclusion)}`).sort(),
      tags: row.tags.map((link) => link.tag.name).sort(),
      fields: row.fieldValues
        .map((value) => ({
          field: value.field.label,
          value: value.field.kind === "entry_ref" ? name(value.value as string) : value.value,
        }))
        .sort((x, y) => x.field.localeCompare(y.field)),
      relations: row.outgoing.map((rel) => `${rel.kind}->${String(name(rel.targetId))}`).sort(),
      progressions: row.progressions.map((prog) => ({
        at: name(prog.anchorSceneId),
        operation: prog.operation,
        value: prog.value,
        sequence: prog.sequence,
      })),
      revisions: row.revisions.map((rev) => ({
        label: rev.label,
        name: (rev.snapshot as { name?: string }).name,
      })),
      thumbnail: row.thumbnail ? row.thumbnail.sha256 : null,
    })),
    snippets: snippets.map((row) => ({
      title: row.title,
      scope: row.seriesId ? "series" : "novel",
      category: row.category,
      doc: row.doc,
      revisions: row.revisions.length,
    })),
  };
}

describe("project bundle round trip (IO-003/004, Phase 6 gate)", () => {
  it("exports a series, checks it, imports it as a new project and compares equal", async () => {
    const fixture = await richSeries();
    // An unrelated novel with its own Codex must not travel (IO-011).
    const unrelated = await ok<NovelDto>(
      send(novels.POST, "/api/v1/novels", {}, { title: "Unrelated Saga" }),
      201,
    );
    await entry(unrelated.id, { type: "character", name: "Secret Neighbour" });

    const bundle = await download(seriesBundle.GET, `/api/v1/series/${fixture.series.id}/bundle`, {
      seriesId: fixture.series.id,
    });
    const files = readZip(bundle);
    const everything = [...files.values()].map((file) => file.toString("latin1")).join("\n");
    for (const secret of ["Unrelated Saga", "Secret Neighbour", OWNER.email, OWNER.password]) {
      expect(everything).not.toContain(secret);
    }
    const manifest = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}") as {
      kind: string;
      counts: Record<string, number>;
      omitted: { progressions: number };
      files: Record<string, string>;
    };
    expect(manifest.kind).toBe("series");
    expect(manifest.counts).toMatchObject({
      novels: 2,
      scenes: 5,
      codexEntries: 3,
      snippets: 2,
      assets: 2,
    });
    expect(manifest.omitted.progressions).toBe(0);
    for (const [name, hash] of Object.entries(manifest.files)) {
      expect(
        createHash("sha256")
          .update(files.get(name) ?? "")
          .digest("hex"),
      ).toBe(hash);
    }
    const auditCount = await db.auditEvent.count();

    const check = await ok<ImportSummaryDto>(upload(bundle, "check"));
    expect(check).toMatchObject({ kind: "series", title: "Harbor Lights", warnings: [] });
    expect(check.counts).toMatchObject({
      novels: 2,
      scenes: 5,
      entries: 3,
      snippets: 2,
      pictures: 2,
    });
    expect(await db.novel.count()).toBe(3);
    expect(await db.auditEvent.count()).toBe(auditCount);

    const result = await ok<ImportResultDto>(upload(bundle, "import"), 201);
    expect(result.warnings).toEqual([]);
    expect(result.novelIds).toHaveLength(2);
    expect(result.seriesId).not.toBeNull();
    await drain();

    const before = await projection([fixture.a.id, fixture.b.id], fixture.series.id);
    const after = await projection(result.novelIds, result.seriesId);
    // The comparison is only meaningful if the original really holds all of this.
    expect(before.scenes.filter((scene) => scene.doc !== null)).toHaveLength(3);
    expect(before.scenes.find((scene) => scene.pov === "Mira")?.references).toEqual([
      "Brine Key",
      "Mira",
    ]);
    expect(before.scenes.some((scene) => scene.labels.includes("Twist"))).toBe(true);
    expect(before.scenes.flatMap((scene) => scene.revisions).length).toBeGreaterThan(0);
    const beforeMira = before.entries.find((row) => row.name === "Mira");
    expect(beforeMira?.progressions).toHaveLength(3);
    expect(beforeMira?.fields).toEqual([{ field: "Role", value: "pilot" }]);
    expect(beforeMira?.revisions.length).toBeGreaterThan(0);
    expect(beforeMira?.thumbnail).not.toBeNull();
    expect(before.entries.find((row) => row.name === "Brine Key")?.fields).toEqual([
      { field: "Kept by", value: "Mira" },
    ]);
    expect(before.entries.find((row) => row.name === "Brine Key")?.relations).toEqual([
      "belongs to->Mira",
    ]);
    expect(before.novels.find((row) => row.title === "Tidewater Oath")?.cover).not.toBeNull();
    expect(before.snippets).toHaveLength(2);
    expect(after).toEqual(before);
    // Everything has new IDs; nothing points back at the original.
    const original = new Set(
      [fixture.series.id, fixture.a.id, fixture.b.id, fixture.mira.id, fixture.a1.id].map(String),
    );
    for (const novelId of result.novelIds) expect(original.has(novelId)).toBe(false);
    const importedEntries = await db.codexEntry.findMany({ where: { seriesId: result.seriesId } });
    expect(importedEntries.map((row) => row.id)).not.toContain(fixture.mira.id);
    // Mentions were re-indexed for the copy.
    const copyMira = importedEntries.find((row) => row.name === "Mira");
    expect(await db.mention.count({ where: { entryId: copyMira?.id ?? "" } })).toBe(
      await db.mention.count({ where: { entryId: fixture.mira.id } }),
    );
    expect(await db.mention.count({ where: { entryId: copyMira?.id ?? "" } })).toBeGreaterThan(0);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "bundle.import" } });
    expect(JSON.stringify(audit.metadata)).not.toContain("Mira");
  });

  it("a single book of a series travels with its series material, as a standalone novel", async () => {
    const fixture = await richSeries();
    const bundle = await download(novelBundle.GET, `/api/v1/novels/${fixture.a.id}/bundle`, {
      novelId: fixture.a.id,
    });
    const check = await ok<ImportSummaryDto>(upload(bundle, "check"));
    expect(check.kind).toBe("novel");
    // Mira's change in book two cannot come along; Fogwall (book two only) is not in it.
    expect(check.warnings.join(" ")).toContain("1 story change");
    expect(check.counts).toMatchObject({ novels: 1, scenes: 4, entries: 2, snippets: 2 });
    const result = await ok<ImportResultDto>(upload(bundle, "import"), 201);
    const [copyId] = result.novelIds;
    const copy = await db.novel.findUniqueOrThrow({ where: { id: copyId ?? "" } });
    expect(copy.seriesId).toBeNull();
    const entries = await db.codexEntry.findMany({ where: { novelId: copy.id } });
    expect(entries.map((row) => row.name).sort()).toEqual(["Brine Key", "Mira"]);
    expect(
      await db.codexEntry.count({ where: { seriesId: { not: null }, novelId: copy.id } }),
    ).toBe(0);
    const glossary = await db.snippet.findFirstOrThrow({
      where: { novelId: copy.id, title: "Series glossary" },
    });
    expect(glossary.seriesId).toBeNull();
    const mira = entries.find((row) => row.name === "Mira");
    expect(await db.codexProgression.count({ where: { entryId: mira?.id ?? "" } })).toBe(2);
  });

  it("imports into another workspace and keeps the two apart", async () => {
    const fixture = await richSeries();
    const bundle = await download(seriesBundle.GET, `/api/v1/series/${fixture.series.id}/bundle`, {
      seriesId: fixture.series.id,
    });
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const result = await ok<ImportResultDto>(upload(bundle, "import", other), 201);
    const workspace = (await db.series.findUniqueOrThrow({ where: { id: result.seriesId ?? "" } }))
      .workspaceId;
    const mine = (await db.series.findUniqueOrThrow({ where: { id: fixture.series.id } }))
      .workspaceId;
    expect(workspace).not.toBe(mine);
    expect(await projection(result.novelIds, result.seriesId)).toEqual(
      await projection([fixture.a.id, fixture.b.id], fixture.series.id),
    );
    // Neither side can export the other's project.
    const res = await call(
      novelBundle.GET,
      makeRequest(`/api/v1/novels/${fixture.a.id}/bundle`, { cookie: other }),
      { novelId: fixture.a.id },
    );
    expect(res.status).toBe(404);
  });
});

/** Makes a bundle what that format really was: no later tables, and no counts of them. */
function asFormat(files: Map<string, Buffer>, version: number) {
  const manifest = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}") as {
    formatVersion: number;
    counts: Record<string, number>;
  };
  manifest.formatVersion = version;
  for (const [table, since] of Object.entries(ADDED_IN)) {
    if (since <= version) continue;
    files.delete(`data/${table}.json`);
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a plain JSON object
    delete manifest.counts[table];
  }
  files.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
}

/** Rebuilds an archive after `change` edits its files, with honest checksums. */
function tamper(bundle: Buffer, change: (files: Map<string, Buffer>) => void, fixChecksums = true) {
  const files = readZip(bundle);
  change(files);
  if (fixChecksums) {
    const manifest = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}") as {
      files: Record<string, string>;
    };
    manifest.files = {};
    for (const [name, data] of files) {
      if (name !== "manifest.json") {
        manifest.files[name] = createHash("sha256").update(data).digest("hex");
      }
    }
    files.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
  }
  return createZip([...files].map(([name, data]) => ({ name, data })));
}

function editJson(
  files: Map<string, Buffer>,
  name: string,
  edit: (rows: Record<string, unknown>[]) => void,
) {
  const rows = JSON.parse(files.get(name)?.toString("utf8") ?? "[]") as Record<string, unknown>[];
  edit(rows);
  files.set(name, Buffer.from(JSON.stringify(rows)));
}

async function refused(file: Buffer, text: RegExp) {
  const novelsBefore = await db.novel.count();
  const entriesBefore = await db.codexEntry.count();
  const res = await upload(file, "import");
  const body = (await res.json()) as Envelope;
  expect(res.status, JSON.stringify(body)).toBe(400);
  expect(body.error.details?.reason).toBe("invalid_bundle");
  expect(body.error.message).toMatch(text);
  expect(await db.novel.count()).toBe(novelsBefore);
  expect(await db.codexEntry.count()).toBe(entriesBefore);
}

describe("bundle import refuses what it cannot trust (IO-006)", () => {
  async function smallBundle() {
    const novel = await ok<NovelDto>(
      send(novels.POST, "/api/v1/novels", {}, { title: "Small" }),
      201,
    );
    const [scene] = await scenes(novel.id, 1, 1);
    await write(scene?.id ?? "", "Plain prose.");
    const person = await entry(novel.id, { type: "character", name: "Ada" });
    await ok(
      send(
        entryRevisions.POST,
        `/api/v1/codex/entries/${person.id}/revisions`,
        { entryId: person.id },
        { label: "v1" },
      ),
      201,
    );
    return download(novelBundle.GET, `/api/v1/novels/${novel.id}/bundle`, { novelId: novel.id });
  }

  it("refuses files that are not bundles", async () => {
    await refused(Buffer.from("just some text"), /not a PoiesisCodex project bundle/);
    await refused(createZip([{ name: "hello.txt", data: "hi" }]), /no manifest/);
  });

  it("refuses edits that do not match the checksums, and unexpected files", async () => {
    const bundle = await smallBundle();
    await refused(
      tamper(
        bundle,
        (files) => {
          editJson(files, "data/novels.json", (rows) => {
            if (rows[0]) rows[0].title = "Changed";
          });
        },
        false,
      ),
      /does not match its checksum/,
    );
    await refused(
      tamper(bundle, (files) => files.set("extra.sh", Buffer.from("echo hi")), false),
      /unexpected file/,
    );
  });

  it("refuses newer formats, broken references, unknown fields and bad documents", async () => {
    const bundle = await smallBundle();
    await refused(
      tamper(bundle, (files) => {
        const manifest = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}") as Record<
          string,
          unknown
        >;
        manifest.formatVersion = 99;
        files.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
      }),
      /newer version/,
    );
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/scenes.json", (rows) => {
          if (rows[0]) rows[0].chapterId = "00000000-0000-4000-8000-000000000000";
        });
      }),
      /damaged/,
    );
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/novels.json", (rows) => {
          if (rows[0]) rows[0].workspaceId = "00000000-0000-4000-8000-000000000000";
        });
      }),
      /cannot accept/,
    );
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/codexEntries.json", (rows) => {
          if (rows[0]) rows[0].links = [{ label: "x", url: "javascript:alert(1)" }];
        });
      }),
      /cannot accept/,
    );
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/codexEntries.json", (rows) => {
          if (rows[0])
            rows[0].description = { type: "doc", content: [{ type: "script", text: "x" }] };
        });
      }),
      /cannot read/,
    );
  });

  it("leaves out unsafe history instead of storing it", async () => {
    const bundle = await smallBundle();
    const file = tamper(bundle, (files) => {
      editJson(files, "data/codexEntryRevisions.json", (rows) => {
        const snapshot = rows[0]?.snapshot as Record<string, unknown> | undefined;
        if (snapshot) snapshot.links = [{ label: "x", url: "javascript:alert(1)" }];
      });
    });
    const result = await ok<ImportResultDto>(upload(file, "import"), 201);
    expect(result.warnings.join(" ")).toContain("1 earlier version");
    const copy = await db.codexEntry.findFirstOrThrow({
      where: { novelId: result.novelIds[0] ?? "" },
    });
    expect(await db.codexEntryRevision.count({ where: { entryId: copy.id } })).toBe(0);
  });
});

describe("bundles carry library images and research documents (P13-08, ADR-126)", () => {
  async function addImage(file: Buffer, fields: Record<string, string>) {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(file)]), "picture.png");
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return ok<LibraryAssetDto>(
      multipart(libraryAssets.POST, "/api/v1/library-assets", {}, form, "POST"),
      201,
    );
  }
  async function addDocument(text: string, fields: Record<string, string>) {
    const form = new FormData();
    form.set("file", new Blob([text]), "notes.md");
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return ok<ResearchDocumentDto>(
      multipart(researchDocuments.POST, "/api/v1/research-documents", {}, form, "POST"),
      201,
    );
  }
  const novelScope = (novelId: string) => JSON.stringify({ level: "novel", novelId });

  /** A novel with its own map, a library image shown in its scene, one that is not, a
   * research document listed with its entry and a trashed one. */
  async function fixture() {
    const novel = await ok<NovelDto>(
      send(novels.POST, "/api/v1/novels", {}, { title: "Lantern Coast" }),
      201,
    );
    const [scene] = await scenes(novel.id, 1, 1);
    if (!scene) throw new Error("setup");
    await write(scene.id, "The keeper climbed the stair.");
    const keeper = await entry(novel.id, { type: "character", name: "Keeper" });
    const map = await addImage(await picture(60, 40), {
      title: "Coast map",
      isMap: "true",
      tags: JSON.stringify(["coast"]),
      folder: "Maps",
      scope: novelScope(novel.id),
    });
    const shared = await addImage(await picture(30, 50), { title: "Lamp room" });
    await addImage(await picture(20, 20), { title: "Unrelated picture" });
    await ok(
      send(
        libraryAssetLinks.PUT,
        `/api/v1/library-assets/${shared.id}/links`,
        { libraryAssetId: shared.id },
        { sceneId: scene.id },
        { method: "PUT" },
      ),
    );
    const logbook = await addDocument("# Logbook\n\nThe lamp burned whale oil until 1880.", {
      title: "Keeper's logbook",
      author: "A. Keeper",
      aiUse: "when_chosen",
    });
    await ok(
      send(
        docLinks.PUT,
        `/api/v1/research-documents/${logbook.id}/links`,
        { researchDocumentId: logbook.id },
        { entryId: keeper.id },
        { method: "PUT" },
      ),
    );
    const trashed = await addDocument("Old tide tables.", {
      title: "Tide tables",
      scope: novelScope(novel.id),
    });
    await db.researchDocument.update({
      where: { id: trashed.id },
      data: { deletedAt: new Date() },
    });
    await drain();
    const bundle = await download(novelBundle.GET, `/api/v1/novels/${novel.id}/bundle`, {
      novelId: novel.id,
    });
    return { novel, scene, keeper, map, shared, logbook, bundle };
  }

  it("exports the novel's images, maps and research, and imports them as its own", async () => {
    const { map, shared, bundle } = await fixture();
    const names = [...readZip(bundle).keys()];
    expect(names).toContain("data/libraryAssets.json");
    expect(names).toContain(`assets/${map.assetId}/original`);
    const manifest = JSON.parse(readZip(bundle).get("manifest.json")?.toString("utf8") ?? "{}") as {
      formatVersion: number;
    };
    expect(manifest.formatVersion).toBe(5);

    const check = await ok<ImportSummaryDto>(upload(bundle, "check"));
    expect(check.counts).toMatchObject({ images: 2, research: 1, pictures: 0 });
    const result = await ok<ImportResultDto>(upload(bundle, "import"), 201);
    const novelId = result.novelIds[0] ?? "";
    const copyScene = await db.scene.findFirstOrThrow({ where: { novelId } });
    const copyKeeper = await db.codexEntry.findFirstOrThrow({ where: { novelId } });

    // Both images now belong to the copy; the unrelated one and the trashed document stayed.
    const images = await db.libraryAsset.findMany({
      where: { novelId },
      include: { asset: true, links: true },
      orderBy: { title: "asc" },
    });
    expect(images.map((row) => row.title)).toEqual(["Coast map", "Lamp room"]);
    expect(images.map((row) => row.id)).not.toContain(map.id);
    const [copyMap, copyLamp] = images;
    expect(copyMap).toMatchObject({ isMap: true, folder: "Maps", tags: ["coast"] });
    expect(copyLamp?.links.map((link) => link.sceneId)).toEqual([copyScene.id]);
    expect(await db.libraryAsset.count({ where: { title: "Unrelated picture" } })).toBe(1);
    expect(await db.researchDocument.count({ where: { title: "Tide tables" } })).toBe(1);
    // Their files are on disk under new storage keys.
    for (const row of images) {
      expect(row.asset.storageKey).not.toBe(shared.assetId);
      expect(await readVariant(row.workspaceId, row.asset.storageKey, "preview")).not.toBeNull();
    }

    // The research document comes back with its citation, AI setting and entry link; its
    // text is read again by the job worker.
    const doc = await db.researchDocument.findFirstOrThrow({
      where: { novelId },
      include: { asset: true, links: true },
    });
    expect(doc).toMatchObject({
      title: "Keeper's logbook",
      author: "A. Keeper",
      aiUse: "when_chosen",
      status: "pending",
    });
    expect(doc.links.map((link) => link.entryId)).toEqual([copyKeeper.id]);
    expect((await readSource(doc.workspaceId, doc.asset.storageKey))?.toString()).toContain(
      "whale oil",
    );
    await drain();
    expect(await db.researchDocument.findUniqueOrThrow({ where: { id: doc.id } })).toMatchObject({
      status: "ready",
    });
    expect(
      await db.researchPassage.count({
        where: { documentId: doc.id, text: { contains: "whale oil" } },
      }),
    ).toBe(1);
  });

  it("imports a format 1 bundle, and refuses broken links, shared files and a full disk", async () => {
    const { bundle } = await fixture();
    // An older bundle: no library tables at all.
    const older = tamper(bundle, (files) => {
      for (const table of ["libraryAssets", "assetLinks", "researchDocuments", "researchLinks"])
        files.delete(`data/${table}.json`);
      editJson(files, "data/assets.json", (rows) => {
        rows.splice(0, rows.length, ...rows.filter((row) => row.kind === "cover"));
      });
      for (const name of [...files.keys()]) if (name.startsWith("assets/")) files.delete(name);
      asFormat(files, 1);
    });
    const old = await ok<ImportSummaryDto>(upload(older, "check"));
    expect(old.counts).toMatchObject({ images: 0, research: 0 });
    // A format 2 bundle must have the tables.
    await refused(
      tamper(bundle, (files) => files.delete("data/researchLinks.json")),
      /incomplete/,
    );
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/assetLinks.json", (rows) => {
          if (rows[0]) rows[0].sceneId = "00000000-0000-4000-8000-000000000000";
        });
      }),
      /scene that is not in it/,
    );
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/libraryAssets.json", (rows) => {
          if (rows[0] && rows[1]) rows[1].assetId = rows[0].assetId;
        });
      }),
      /damaged/,
    );
    // A research file that is not what its row says is left out, with a warning.
    const disguised = tamper(bundle, (files) => {
      editJson(files, "data/researchDocuments.json", (rows) => {
        if (rows[0]) rows[0].format = "pdf";
      });
    });
    const left = await ok<ImportSummaryDto>(upload(disguised, "check"));
    expect(left.counts.research).toBe(0);
    expect(left.warnings.join(" ")).toContain("1 research document could not be read");

    // The storage limit counts the import; nothing is written when it is full.
    const workspace = await db.workspace.findFirstOrThrow();
    const used = await db.asset.aggregate({ _sum: { storedBytes: true } });
    await db.workspace.update({
      where: { id: workspace.id },
      data: { storageQuotaBytes: BigInt((used._sum.storedBytes ?? 0) + 10) },
    });
    const novelsBefore = await db.novel.count();
    const assetsBefore = await db.asset.count();
    const full = await upload(bundle, "import");
    expect(full.status).toBe(409);
    expect(((await full.json()) as Envelope).error.details?.reason).toBe("storage_full");
    expect(await db.novel.count()).toBe(novelsBefore);
    expect(await db.asset.count()).toBe(assetsBefore);
  });
});

describe("bundle format 3 carries the story world (P14-09, ADR-131)", () => {
  const VALE = {
    name: "Reckoning of the Vale",
    months: [
      { name: "Thawmoon", days: 30 },
      { name: "Highsun", days: 40 },
    ],
    eras: [{ name: "First Age", label: "FA", startYear: 1, backward: false }],
  };

  /** A novel with a calendar, events, a map with a layer, a marker and a region, and a family. */
  async function world() {
    const novel = await ok<NovelDto>(
      send(novels.POST, "/api/v1/novels", {}, { title: "Vale Chronicle" }),
      201,
    );
    const [scene] = await scenes(novel.id, 1, 1);
    if (!scene) throw new Error("setup");
    const mum = await entry(novel.id, { type: "character", name: "Mum" });
    const kid = await entry(novel.id, { type: "character", name: "Kid" });
    await ok(
      send(
        entryRelations.POST,
        `/api/v1/codex/entries/${mum.id}/relations`,
        { entryId: mum.id },
        { targetId: kid.id, family: "parent_biological" },
      ),
      201,
    );
    const params = { novelId: novel.id };
    const calendar = await ok<{ id: string; months: { id: string }[] }>(
      send(novelCalendars.POST, `/api/v1/novels/${novel.id}/calendars`, params, VALE),
      201,
    );
    await ok(
      send(novelEvents.POST, `/api/v1/novels/${novel.id}/events`, params, {
        title: "Kid is born",
        kind: "birth",
        calendarId: calendar.id,
        start: { year: 12, month: 2, day: 33 },
        certainty: "approximate",
        entryIds: [kid.id],
        sceneIds: [scene.id],
      }),
      201,
    );
    await ok(
      send(novelEvents.POST, `/api/v1/novels/${novel.id}/events`, params, {
        title: "The flood",
        start: { year: 1888, month: 10, day: null },
        end: { year: 1888, month: 11, day: 3 },
      }),
      201,
    );
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(await picture(80, 50))]), "vale.png");
    form.set("title", "Vale map");
    form.set("isMap", "true");
    form.set("scope", JSON.stringify({ level: "novel", novelId: novel.id }));
    const map = await ok<LibraryAssetDto>(
      multipart(libraryAssets.POST, "/api/v1/library-assets", {}, form, "POST"),
      201,
    );
    const atlas = await ok<{ layers: { id: string }[] }>(
      send(mapLayers.POST, `/api/v1/maps/${map.id}/layers`, { mapId: map.id }, { name: "Towns" }),
      201,
    );
    const layer = { id: atlas.layers[0]?.id ?? "" };
    await ok(
      send(
        mapFeatures.POST,
        `/api/v1/maps/${map.id}/features`,
        { mapId: map.id },
        {
          kind: "marker",
          label: "Kid's house",
          layerId: layer.id,
          color: "ochre",
          points: [{ x: 0.123456789, y: 0.987654321 }],
          entryIds: [kid.id],
          sceneIds: [scene.id],
        },
      ),
      201,
    );
    await ok(
      send(
        mapFeatures.POST,
        `/api/v1/maps/${map.id}/features`,
        { mapId: map.id },
        {
          kind: "region",
          label: "Marsh",
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.5, y: 0.2 },
            { x: 0.3, y: 0.6 },
          ],
        },
      ),
      201,
    );
    const bundle = await download(novelBundle.GET, `/api/v1/novels/${novel.id}/bundle`, params);
    return { novel, scene, mum, kid, calendar, map, bundle };
  }

  /** The world of a novel by names, without ids, to compare an original and its copy. */
  async function worldOf(novelId: string) {
    const entries = new Map(
      (await db.codexEntry.findMany({ where: { novelId } })).map((e) => [e.id, e.name]),
    );
    const sceneTitles = new Map(
      (await db.scene.findMany({ where: { novelId } })).map((row) => [row.id, row.title]),
    );
    const linkName = (link: { entryId: string | null; sceneId: string | null }) =>
      link.entryId
        ? `entry:${entries.get(link.entryId) ?? "?"}`
        : `scene:${sceneTitles.get(link.sceneId ?? "") ?? "?"}`;
    const calendars = await db.storyCalendar.findMany({ where: { novelId } });
    const calendarNames = new Map(calendars.map((c) => [c.id, c.name]));
    const events = await db.storyEvent.findMany({
      where: { novelId },
      include: { links: true },
      orderBy: { sortFirst: "asc" },
    });
    const maps = await db.libraryAsset.findMany({ where: { novelId, isMap: true } });
    const layers = await db.mapLayer.findMany({
      where: { libraryAssetId: { in: maps.map((m) => m.id) } },
    });
    const layerNames = new Map(layers.map((l) => [l.id, l.name]));
    const features = await db.mapFeature.findMany({
      where: { libraryAssetId: { in: maps.map((m) => m.id) } },
      include: { links: true },
      orderBy: { label: "asc" },
    });
    const relations = await db.codexRelation.findMany({
      where: { sourceId: { in: [...entries.keys()] } },
    });
    return {
      calendars: calendars.map((c) => ({ name: c.name, months: c.months, eras: c.eras })),
      events: events.map((e) => ({
        title: e.title,
        kind: e.kind,
        calendar: e.calendarId ? calendarNames.get(e.calendarId) : null,
        dates: [e.startYear, e.startMonth, e.startDay, e.endYear, e.endMonth, e.endDay],
        certainty: e.certainty,
        sort: [e.sortFirst, e.sortLast],
        links: e.links.map(linkName).sort(),
      })),
      layers: layers.map((l) => ({ name: l.name, position: l.position, shown: l.shownByDefault })),
      features: features.map((f) => ({
        label: f.label,
        kind: f.kind,
        color: f.color,
        layer: f.layerId ? layerNames.get(f.layerId) : null,
        xs: f.xs,
        ys: f.ys,
        links: f.links.map(linkName).sort(),
      })),
      family: relations.map((r) => ({
        from: entries.get(r.sourceId),
        to: entries.get(r.targetId),
        family: r.family,
        directional: r.directional,
      })),
    };
  }

  it("exports and imports calendars, events, map layers and features, and family roles", async () => {
    const { novel, bundle, calendar } = await world();
    const manifest = JSON.parse(readZip(bundle).get("manifest.json")?.toString("utf8") ?? "{}") as {
      formatVersion: number;
      counts: Record<string, number>;
    };
    expect(manifest.formatVersion).toBe(5);
    expect(manifest.counts).toMatchObject({
      storyCalendars: 1,
      storyEvents: 2,
      storyEventLinks: 2,
      mapLayers: 1,
      mapFeatures: 2,
      mapFeatureLinks: 2,
    });

    const check = await ok<ImportSummaryDto>(upload(bundle, "check"));
    expect(check.counts).toMatchObject({ events: 2, mapFeatures: 2, familyLinks: 1 });
    expect(check.warnings).toEqual([]);
    const result = await ok<ImportResultDto>(upload(bundle, "import"), 201);
    const copyId = result.novelIds[0] ?? "";
    expect(await worldOf(copyId)).toEqual(await worldOf(novel.id));
    // New ids throughout; the months keep theirs, so dates still follow them.
    const copyCalendar = await db.storyCalendar.findFirstOrThrow({ where: { novelId: copyId } });
    expect(copyCalendar.id).not.toBe(calendar.id);
    expect((copyCalendar.months as { id: string }[]).map((m) => m.id)).toEqual(
      calendar.months.map((m) => m.id),
    );
    expect(await db.storyEvent.count()).toBe(4);
    expect(await db.mapFeature.count()).toBe(4);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "bundle.import" } });
    expect(audit.metadata).toMatchObject({ calendars: 1, events: 2, mapFeatures: 2 });
  });

  it("imports format 2 bundles without a world, and refuses a world that cannot be right", async () => {
    const { bundle } = await world();
    const older = tamper(bundle, (files) => {
      for (const table of [
        "storyCalendars",
        "storyEvents",
        "storyEventLinks",
        "mapLayers",
        "mapFeatures",
        "mapFeatureLinks",
      ])
        files.delete(`data/${table}.json`);
      editJson(files, "data/codexRelations.json", (rows) => {
        for (const row of rows) delete row.family;
      });
      asFormat(files, 2);
    });
    const old = await ok<ImportResultDto>(upload(older, "import"), 201);
    const oldId = old.novelIds[0] ?? "";
    expect(await db.storyEvent.count({ where: { novelId: oldId } })).toBe(0);
    expect(
      await db.codexRelation.findMany({
        where: { source: { novelId: oldId } },
        select: { family: true },
      }),
    ).toEqual([{ family: "none" }]);

    // A format 3 bundle must have the tables.
    await refused(
      tamper(bundle, (files) => files.delete("data/mapFeatureLinks.json")),
      /incomplete/,
    );
    // A date the calendar doesn't have (Highsun has 40 days, Thawmoon 30).
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/storyEvents.json", (rows) => {
          for (const row of rows)
            if (row.title === "Kid is born") row.start = { year: 12, month: 1, day: 33 };
        });
      }),
      /date is not valid/,
    );
    // An event on a calendar that is not in the bundle.
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/storyCalendars.json", (rows) => rows.splice(0));
      }),
      /calendar is not in it/,
    );
    // A region whose points all lie on one line.
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/mapFeatures.json", (rows) => {
          for (const row of rows)
            if (row.kind === "region")
              row.points = [
                { x: 0.1, y: 0.1 },
                { x: 0.2, y: 0.2 },
                { x: 0.3, y: 0.3 },
              ];
        });
      }),
      /not on its map/,
    );
    // A marker linked to an entry the bundle does not hold.
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/mapFeatureLinks.json", (rows) => {
          if (rows[0]) {
            rows[0].entryId = "00000000-0000-4000-8000-000000000000";
            rows[0].sceneId = null;
          }
        });
      }),
      /entry that is not in it/,
    );
    // A parent link that does not point from parent to child.
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/codexRelations.json", (rows) => {
          if (rows[0]) rows[0].directional = false;
        });
      }),
      /points the wrong way/,
    );
    // Two family links between the same two people.
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/codexRelations.json", (rows) => {
          const [first] = rows;
          if (first)
            rows.push({
              ...first,
              id: "00000000-0000-4000-8000-0000000000aa",
              sourceId: first.targetId,
              targetId: first.sourceId,
              kind: "child",
              family: "parent_other",
            });
        });
      }),
      /duplicate family links/,
    );
  });

  it("keeps an impossible ancestry as it is, with a warning", async () => {
    const { bundle } = await world();
    // The child is also made the biological parent of the parent: a loop.
    const loop = tamper(bundle, (files) => {
      const entries = JSON.parse(files.get("data/codexEntries.json")?.toString("utf8") ?? "[]") as {
        id: string;
        name: string;
      }[];
      const third = { ...entries[0], id: "00000000-0000-4000-8000-0000000000bb", name: "Gran" };
      files.set("data/codexEntries.json", Buffer.from(JSON.stringify([...entries, third])));
      editJson(files, "data/codexRelations.json", (rows) => {
        const [first] = rows;
        if (!first) return;
        rows.push(
          {
            ...first,
            id: "00000000-0000-4000-8000-0000000000c1",
            sourceId: first.targetId,
            targetId: third.id,
            kind: "parent of",
          },
          {
            ...first,
            id: "00000000-0000-4000-8000-0000000000c2",
            sourceId: third.id,
            targetId: first.sourceId,
            kind: "parent of",
          },
        );
      });
    });
    const check = await ok<ImportSummaryDto>(upload(loop, "check"));
    expect(check.warnings.join(" ")).toContain("1 family loop");
    const result = await ok<ImportResultDto>(upload(loop, "import"), 201);
    expect(
      await db.codexRelation.count({
        where: { source: { novelId: result.novelIds[0] ?? "" }, family: "parent_biological" },
      }),
    ).toBe(3);
  });
});

describe("bundle format 4 carries book numbers (P17-02, ADR-137)", () => {
  async function numberedSeries() {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Lantern Years" }),
      201,
    );
    const numbered: [string, number | null][] = [
      ["Ember", 0],
      ["Wick", null],
      ["Flare", 1.5],
    ];
    for (const [title, seriesNumber] of numbered) {
      const novel = await ok<NovelDto>(
        send(novels.POST, "/api/v1/novels", {}, { title, seriesId: series.id }),
        201,
      );
      if (seriesNumber !== null) {
        await ok(
          send(
            novelItem.PATCH,
            `/api/v1/novels/${novel.id}`,
            { novelId: novel.id },
            { expectedVersion: novel.version, seriesNumber },
            { method: "PATCH" },
          ),
        );
      }
    }
    const bundle = await download(seriesBundle.GET, `/api/v1/series/${series.id}/bundle`, {
      seriesId: series.id,
    });
    return { series, bundle };
  }

  async function numbersOf(seriesId: string) {
    const rows = await db.novel.findMany({
      where: { seriesId },
      orderBy: { seriesRank: "asc" },
      select: { title: true, seriesNumber: true },
    });
    return rows.map((r) => [r.title, r.seriesNumber === null ? null : Number(r.seriesNumber)]);
  }

  it("exports and imports book numbers with the reading order", async () => {
    const { series, bundle } = await numberedSeries();
    const files = readZip(bundle);
    const manifest = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}") as {
      formatVersion: number;
    };
    expect(manifest.formatVersion).toBe(5);
    const rows = JSON.parse(files.get("data/novels.json")?.toString("utf8") ?? "[]") as {
      title: string;
      seriesNumber: number | null;
    }[];
    expect(rows.map((r) => [r.title, r.seriesNumber]).sort()).toEqual([
      ["Ember", 0],
      ["Flare", 1.5],
      ["Wick", null],
    ]);
    const result = await ok<ImportResultDto>(upload(bundle, "import"), 201);
    expect(await numbersOf(result.seriesId ?? "")).toEqual(await numbersOf(series.id));
    expect(await numbersOf(series.id)).toEqual([
      ["Ember", 0],
      ["Wick", null],
      ["Flare", 1.5],
    ]);
  });

  it("imports a format 4 bundle, from before graph places (1.1.0)", async () => {
    const { bundle } = await numberedSeries();
    const older = tamper(bundle, (files) => {
      editJson(files, "data/novels.json", (rows) => {
        for (const row of rows) delete row.chatMentions;
      });
      asFormat(files, 4);
    });
    await ok<ImportSummaryDto>(upload(older, "check"));
    const old = await ok<ImportResultDto>(upload(older, "import"), 201);
    expect(old.novelIds).toHaveLength(3);
  });

  it("imports format 3 bundles without numbers, and refuses numbers that cannot be right", async () => {
    const { bundle } = await numberedSeries();
    const older = tamper(bundle, (files) => {
      editJson(files, "data/novels.json", (rows) => {
        for (const row of rows) delete row.seriesNumber;
      });
      asFormat(files, 3);
    });
    const old = await ok<ImportResultDto>(upload(older, "import"), 201);
    expect((await numbersOf(old.seriesId ?? "")).map(([, n]) => n)).toEqual([null, null, null]);

    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/novels.json", (rows) => {
          for (const row of rows) row.seriesNumber = 2;
        });
      }),
      /duplicate book numbers/,
    );
    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/novels.json", (rows) => {
          const first = rows[0];
          if (first) first.seriesNumber = 1.234;
        });
      }),
      /record this version/,
    );
  });
});

describe("bundle format 4 carries extended family roles and words (P17-03, ADR-138)", () => {
  async function family() {
    const novel = await ok<NovelDto>(
      send(novels.POST, "/api/v1/novels", {}, { title: "Thornfield Line" }),
      201,
    );
    const [gran, ada, ben, cal] = await Promise.all(
      ["Gran", "Ada", "Ben", "Cal"].map((name) => entry(novel.id, { type: "character", name })),
    );
    if (!gran || !ada || !ben || !cal) throw new Error("setup");
    const relate = (from: string, body: Record<string, unknown>) =>
      ok(
        send(
          entryRelations.POST,
          `/api/v1/codex/entries/${from}/relations`,
          { entryId: from },
          body,
        ),
        201,
      );
    await relate(ada.id, {
      targetId: ben.id,
      family: "sibling",
      word: "feminine",
      otherWord: "masculine",
    });
    await relate(cal.id, {
      targetId: gran.id,
      family: "grandchild",
      word: "masculine",
      otherWord: "feminine",
    });
    await relate(ben.id, {
      targetId: cal.id,
      family: "married",
      word: "masculine",
      otherWord: "masculine",
    });
    await relate(ada.id, { targetId: cal.id, kind: "rival of" });
    const bundle = await download(novelBundle.GET, `/api/v1/novels/${novel.id}/bundle`, {
      novelId: novel.id,
    });
    return { novel, bundle };
  }

  async function links(novelId: string) {
    const rows = await db.codexRelation.findMany({
      where: { source: { novelId } },
      select: {
        source: { select: { name: true } },
        target: { select: { name: true } },
        family: true,
        sourceWord: true,
        targetWord: true,
        directional: true,
      },
    });
    return rows
      .map((r) =>
        [r.source.name, r.target.name, r.family, r.sourceWord, r.targetWord, r.directional].join(
          " ",
        ),
      )
      .sort();
  }

  it("exports and imports roles and words; older bundles import with neutral words", async () => {
    const { novel, bundle } = await family();
    expect(await links(novel.id)).toEqual([
      "Ada Ben sibling feminine masculine false",
      "Ada Cal none neutral neutral true",
      "Ben Cal married masculine masculine false",
      "Gran Cal grandparent feminine masculine true",
    ]);
    const result = await ok<ImportResultDto>(upload(bundle, "import"), 201);
    expect(await links(result.novelIds[0] ?? "")).toEqual(await links(novel.id));

    const older = tamper(bundle, (files) => {
      editJson(files, "data/codexRelations.json", (rows) => {
        for (const row of rows) {
          delete row.sourceWord;
          delete row.targetWord;
        }
      });
      asFormat(files, 3);
    });
    const old = await ok<ImportResultDto>(upload(older, "import"), 201);
    expect((await links(old.novelIds[0] ?? "")).filter((l) => l.includes("feminine"))).toEqual([]);
  });

  it("refuses words on a relation that is not family, a mutual role made one way, an unknown word", async () => {
    const { bundle } = await family();
    const change = (
      edit: (row: Record<string, unknown>) => void,
      pick: (row: Record<string, unknown>) => boolean,
    ) =>
      tamper(bundle, (files) => {
        editJson(files, "data/codexRelations.json", (rows) => {
          for (const row of rows) if (pick(row)) edit(row);
        });
      });
    await refused(
      change(
        (row) => (row.sourceWord = "feminine"),
        (row) => row.family === "none",
      ),
      /not family has family words/,
    );
    await refused(
      change(
        (row) => (row.directional = true),
        (row) => row.family === "married",
      ),
      /points the wrong way/,
    );
    await refused(
      change(
        (row) => (row.targetWord = "grand"),
        (row) => row.family === "sibling",
      ),
      /record this version|damaged/,
    );
  });
});

describe("bundle format 5 carries graph places (P18-03, ADR-143)", () => {
  async function placed() {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Tide books" }),
      201,
    );
    const books = [];
    for (const title of ["Ebb", "Flood"])
      books.push(
        await ok<NovelDto>(
          send(novels.POST, "/api/v1/novels", {}, { title, seriesId: series.id }),
          201,
        ),
      );
    const [ebb, flood] = books;
    if (!ebb || !flood) throw new Error("setup");
    const ada = await entry(ebb.id, { type: "character", name: "Ada" });
    const elder = await entry(ebb.id, { type: "character", name: "Elder", scope: "series" });
    const { workspaceId } = await db.novel.findUniqueOrThrow({ where: { id: ebb.id } });
    await db.graphPlace.createMany({
      data: [
        { novelId: ebb.id, entryId: ada.id, workspaceId, x: 1.5, y: -2.25 },
        { novelId: ebb.id, entryId: elder.id, workspaceId, x: 3, y: 3 },
        { novelId: flood.id, entryId: elder.id, workspaceId, x: -4, y: 0 },
      ],
    });
    const bundle = await download(seriesBundle.GET, `/api/v1/series/${series.id}/bundle`, {
      seriesId: series.id,
    });
    return { ebb, bundle };
  }

  const placesIn = async (novelIds: string[]) =>
    (
      await db.graphPlace.findMany({
        where: { novelId: { in: novelIds } },
        include: { novel: true, entry: true },
      })
    )
      .map((p) => `${p.novel.title} ${p.entry.name} ${String(p.x)} ${String(p.y)}`)
      .sort();

  it("exports and imports places, for a series and for a single book", async () => {
    const { ebb, bundle } = await placed();
    const series = await ok<ImportResultDto>(upload(bundle, "import"), 201);
    expect(await placesIn(series.novelIds)).toEqual([
      "Ebb Ada 1.5 -2.25",
      "Ebb Elder 3 3",
      "Flood Elder -4 0",
    ]);
    const single = await ok<ImportResultDto>(
      upload(
        await download(novelBundle.GET, `/api/v1/novels/${ebb.id}/bundle`, { novelId: ebb.id }),
        "import",
      ),
      201,
    );
    expect(await placesIn(single.novelIds)).toEqual(["Ebb Ada 1.5 -2.25", "Ebb Elder 3 3"]);
  });

  it("imports format 4 bundles without places, drops places that fit nothing, refuses bad ones", async () => {
    const { bundle } = await placed();
    const older = tamper(bundle, (files) => {
      files.delete("data/graphPlaces.json");
      const manifest = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}") as Record<
        string,
        unknown
      >;
      manifest.formatVersion = 4;
      files.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
    });
    const old = await ok<ImportResultDto>(upload(older, "import"), 201);
    expect(await placesIn(old.novelIds)).toEqual([]);

    const odd = tamper(bundle, (files) => {
      editJson(files, "data/graphPlaces.json", (rows) => {
        const first = rows[0];
        if (!first) return;
        rows.push({ ...first }, { ...first, entryId: crypto.randomUUID() });
      });
    });
    const kept = await ok<ImportResultDto>(upload(odd, "import"), 201);
    expect(await placesIn(kept.novelIds)).toHaveLength(3);

    await refused(
      tamper(bundle, (files) => {
        editJson(files, "data/graphPlaces.json", (rows) => {
          const first = rows[0];
          if (first) first.x = 1e12;
        });
      }),
      /record this version/,
    );
  });
});
