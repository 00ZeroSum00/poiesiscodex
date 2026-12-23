import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as original from "@/app/api/v1/imports/[importId]/original/route.ts";
import * as novelBundle from "@/app/api/v1/novels/[novelId]/bundle/route.ts";
import * as novelExport from "@/app/api/v1/novels/[novelId]/export/route.ts";
import * as bundleImport from "@/app/api/v1/imports/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as importCommit from "@/app/api/v1/novels/[novelId]/import/commit/route.ts";
import * as importPreview from "@/app/api/v1/novels/[novelId]/import/preview/route.ts";
import * as imports from "@/app/api/v1/novels/[novelId]/imports/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novelTrash from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import { createZip } from "@/server/archive/zip.ts";
import { db } from "@/server/db/client.ts";
import { readImport } from "@/server/services/import/import.ts";
import { inlineText } from "@/shared/import/blocks.ts";
import type { ImportMapping } from "@/shared/import/mapping.ts";
import type {
  ImportPreviewDto,
  ImportRecordDto,
  ImportResultDto,
} from "@/shared/schemas/import.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
import { GATE_MARKDOWN, buildDocx, gateDocxBody, para } from "../support/import-fixtures.ts";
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

// Phase 11 imports (IO-005…007, ADR-107…109): preview stores the original, commit appends the
// mapped structure in one transaction with imported revisions, never replaces, refuses
// hostile files, and stays private.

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
  headers?: Record<string, string>,
) =>
  call(
    handler,
    makeRequest("/api/v1/x", {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie: as,
      ...(headers ? { headers } : {}),
    }),
    params,
  );

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function fails(response: Promise<Response>, status: number, reason?: string) {
  const res = await response;
  const text = await res.text();
  expect(res.status, text).toBe(status);
  if (reason) expect(text).toContain(reason);
  return text;
}

function upload(novelId: string, bytes: Buffer | string, name: string, as = cookie) {
  const form = new FormData();
  form.set("file", new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], name));
  return call(
    importPreview.POST,
    new Request(`${ORIGIN}/api/v1/novels/${novelId}/import/preview`, {
      method: "POST",
      headers: { cookie: as, origin: ORIGIN },
      body: form,
    }),
    { novelId },
  );
}

const commit = (novelId: string, body: unknown, key = crypto.randomUUID(), as = cookie) =>
  send(importCommit.POST, { novelId }, body, "POST", as, { "idempotency-key": key });

async function novel(title = "Import fixture") {
  return ok<NovelDto>(send(novels.POST, {}, { title }), 201);
}

const ACTS: ImportMapping = {
  levels: { "0": "omit", "1": "act", "2": "chapter" },
  breaks: { rules: true, pageBreaks: false, markers: true, custom: "" },
};

describe("imports", () => {
  it("imports the Word fixture after existing acts, with revisions, history and the original", async () => {
    const n = await novel();
    const existing = await ok<ActDto>(
      send(novelActs.POST, { novelId: n.id }, { title: "Existing" }),
      201,
    );
    const chapter = await ok<ChapterDto>(
      send(actChapters.POST, { actId: existing.id }, { title: "Kept" }),
      201,
    );
    const kept = await ok<SceneDto>(
      send(chapterScenes.POST, { chapterId: chapter.id }, { title: "Kept scene" }),
      201,
    );
    await ok(
      send(
        sceneContent.PUT,
        { sceneId: kept.id },
        {
          expectedVersion: 0,
          clientId: "tab-import0001",
          schemaVersion: 1,
          doc: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Untouched" }] }],
          },
        },
        "PUT",
      ),
    );

    const bytes = buildDocx(gateDocxBody(), { macro: true });
    const preview = await ok<ImportPreviewDto>(upload(n.id, bytes, "Lantern Coast.docx"), 201);
    expect(preview).toMatchObject({
      fileName: "Lantern Coast.docx",
      format: "docx",
      bytes: bytes.length,
    });
    expect(preview.report.unsupported.map((u) => u.kind)).toEqual(
      expect.arrayContaining(["image", "macro", "table", "footnote"]),
    );
    expect(preview.suggested.levels["0"]).toBe("omit");
    const staged = await db.asset.findUniqueOrThrow({ where: { id: preview.importId } });
    expect(staged).toMatchObject({ kind: "import_source", status: "staged" });

    const key = crypto.randomUUID();
    const result = await ok<ImportResultDto>(
      commit(
        n.id,
        { importId: preview.importId, mapping: ACTS, target: { kind: "new_act", title: "" } },
        key,
      ),
      201,
    );
    expect(result.record.counts).toEqual({
      acts: 2,
      chapters: 3,
      scenes: 4,
      words: expect.any(Number) as number,
    });
    // The same request again (same key) returns the same result without importing twice.
    const replay = await ok<ImportResultDto>(
      commit(
        n.id,
        { importId: preview.importId, mapping: ACTS, target: { kind: "new_act", title: "" } },
        key,
      ),
      201,
    );
    expect(replay.record.id).toBe(result.record.id);
    // A new request with the same file is refused: it has been imported.
    await fails(
      commit(n.id, {
        importId: preview.importId,
        mapping: ACTS,
        target: { kind: "new_act", title: "" },
      }),
      409,
      "import_used",
    );

    const acts = await db.act.findMany({ where: { novelId: n.id }, orderBy: { rank: "asc" } });
    expect(acts.map((a) => a.title)).toEqual(["Existing", "Part One: Arrival", "Part Two: Storm"]);
    const chapters = await db.chapter.findMany({
      where: { novelId: n.id },
      orderBy: [{ act: { rank: "asc" } }, { rank: "asc" }],
    });
    expect(chapters.map((c) => c.title)).toEqual([
      "Kept",
      "Chapter 1 — Élodie",
      "Chapter 2 — Søren",
      "Chapter 3 — Zoë",
    ]);
    const first = chapters[1];
    const scenes = await db.scene.findMany({
      where: { chapterId: first?.id ?? "" },
      orderBy: { rank: "asc" },
      include: { content: true, revisions: true },
    });
    expect(scenes).toHaveLength(2);
    const doc = JSON.stringify(scenes[0]?.content?.doc);
    expect(doc).toContain("Élodie Marchetti");
    expect(doc).toContain('"type":"bold"');
    expect(doc).toContain('"type":"hardBreak"');
    expect(scenes[0]?.content?.wordCount).toBe(19);
    expect(scenes[0]?.status).toBe("drafted");
    expect(scenes[0]?.revisions.map((r) => r.reason)).toEqual(["imported"]);
    expect(JSON.stringify(scenes[1]?.content?.doc)).toContain('"type":"bulletList"');
    expect(JSON.stringify(scenes[1]?.content?.doc)).toContain('"type":"orderedList"');
    // Existing scene untouched; nothing replaced.
    expect(await db.scene.count({ where: { id: kept.id, archivedAt: null } })).toBe(1);

    const history = await ok<ImportRecordDto[]>(
      send(imports.GET, { novelId: n.id }, undefined, "GET"),
    );
    expect(history).toHaveLength(1);
    expect(history[0]?.report.unsupported.every((u) => !("examples" in u))).toBe(true);
    expect(await db.asset.findUniqueOrThrow({ where: { id: preview.importId } })).toMatchObject({
      status: "ready",
    });
    const download = await call(
      original.GET,
      makeRequest(`/api/v1/imports/${result.record.id}/original`, { cookie }),
      { importId: result.record.id },
    );
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true);
    expect(download.headers.get("content-disposition")).toContain("attachment");

    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "import.commit" } });
    expect(JSON.stringify(audit.metadata)).not.toContain("Élodie");

    // Export and read back (gate): Word and Markdown exports, read by the same importers,
    // give the same acts, chapters, accented names, marks and lists. Only supported
    // formatting is claimed: the image, table layout and footnote were reported, not kept.
    const exported = await call(
      novelExport.GET,
      makeRequest(`/api/v1/novels/${n.id}/export?format=docx&scope=novel`, { cookie }),
      { novelId: n.id },
    );
    expect(exported.status).toBe(200);
    const again = readImport(Buffer.from(await exported.arrayBuffer()), "docx");
    const headings = again.blocks.flatMap((block) =>
      block.kind === "heading" ? [inlineText(block.inlines)] : [],
    );
    expect(headings).toEqual(
      expect.arrayContaining([
        "Part One: Arrival",
        "Part Two: Storm",
        "Chapter 1 — Élodie",
        "Chapter 3 — Zoë",
      ]),
    );
    const text = JSON.stringify(again.blocks);
    expect(text).toContain("Élodie Marchetti");
    expect(text).toContain('"bold"');
    expect(again.blocks.some((block) => block.kind === "list" && block.ordered)).toBe(true);
    expect(again.report.unsupported.map((u) => u.kind)).not.toContain("macro");
    const markdown = await call(
      novelExport.GET,
      makeRequest(`/api/v1/novels/${n.id}/export?format=markdown&scope=novel`, { cookie }),
      { novelId: n.id },
    );
    const md = readImport(Buffer.from(await markdown.arrayBuffer()), "markdown");
    expect(JSON.stringify(md.blocks)).toContain("Søren");
    expect(md.blocks.some((block) => block.kind === "list" && !block.ordered)).toBe(true);
  });

  it("survives a project bundle round trip: order, text, formatting and imported revisions", async () => {
    const n = await novel("Bundle trip");
    const preview = await ok<ImportPreviewDto>(
      upload(n.id, buildDocx(gateDocxBody()), "trip.docx"),
      201,
    );
    await ok(
      commit(n.id, {
        importId: preview.importId,
        mapping: ACTS,
        target: { kind: "new_act", title: "" },
      }),
      201,
    );
    const bundle = await call(
      novelBundle.GET,
      makeRequest(`/api/v1/novels/${n.id}/bundle`, { cookie }),
      { novelId: n.id },
    );
    expect(bundle.status).toBe(200);
    const form = new FormData();
    form.set(
      "file",
      new Blob([new Uint8Array(await bundle.arrayBuffer())], { type: "application/zip" }),
      "trip.zip",
    );
    const imported = await call(
      bundleImport.POST,
      new Request(`${ORIGIN}/api/v1/imports?mode=import`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN },
        body: form,
      }),
      {},
    );
    expect(imported.status, await imported.clone().text()).toBe(201);
    const { novelIds } = (await imported.json()) as { novelIds: string[] };
    const shape = async (novelId: string) => {
      const acts = await db.act.findMany({
        where: { novelId },
        orderBy: { rank: "asc" },
        include: {
          chapters: {
            orderBy: { rank: "asc" },
            include: {
              scenes: {
                orderBy: { rank: "asc" },
                include: {
                  content: true,
                  revisions: { select: { reason: true, label: true, doc: true } },
                },
              },
            },
          },
        },
      });
      return acts.map((act) => ({
        title: act.title,
        chapters: act.chapters.map((chapter) => ({
          title: chapter.title,
          scenes: chapter.scenes.map((scene) => ({
            title: scene.title,
            status: scene.status,
            doc: scene.content?.doc,
            words: scene.content?.wordCount,
            revisions: scene.revisions,
          })),
        })),
      }));
    };
    const original = await shape(n.id);
    expect(original).toHaveLength(2);
    expect(await shape(novelIds[0] ?? "")).toEqual(original);
    expect(JSON.stringify(original)).toContain('"reason":"imported"');
  });

  it("appends Markdown chapters to the end of a chosen act", async () => {
    const n = await novel();
    const act = await ok<ActDto>(send(novelActs.POST, { novelId: n.id }, { title: "One" }), 201);
    await ok(send(actChapters.POST, { actId: act.id }, { title: "Already here" }), 201);
    const preview = await ok<ImportPreviewDto>(upload(n.id, GATE_MARKDOWN, "draft.md"), 201);
    expect(preview.format).toBe("markdown");
    const mapping: ImportMapping = {
      levels: { "1": "omit", "2": "chapter" },
      breaks: { rules: true, pageBreaks: false, markers: true, custom: "" },
    };
    await ok(
      commit(n.id, { importId: preview.importId, mapping, target: { kind: "act", actId: act.id } }),
      201,
    );
    const chapters = await db.chapter.findMany({
      where: { actId: act.id },
      orderBy: { rank: "asc" },
    });
    expect(chapters.map((c) => c.title)).toEqual([
      "Already here",
      "Chapter 1 — Élodie",
      "Chapter 2",
    ]);
    expect(await db.act.count({ where: { novelId: n.id } })).toBe(1);
  });

  it("refuses files it cannot or must not read", async () => {
    const n = await novel();
    await fails(
      upload(n.id, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), "old.doc"),
      400,
      "save it as .docx",
    );
    await fails(upload(n.id, "%PDF-1.7 ...", "book.pdf"), 400, "PDF");
    await fails(upload(n.id, "", "empty.txt"), 400);
    // Path traversal inside the package.
    const safe = createZip([
      { name: "aa/evil.xml", data: "x" },
      { name: "word/document.xml", data: "<w:document/>" },
    ]);
    const evil = Buffer.from(
      safe.toString("latin1").replaceAll("aa/evil.xml", "../evil.xml"),
      "latin1",
    );
    await fails(upload(n.id, evil, "evil.docx"), 400, "Unsafe file name");
    // A small file that unpacks to more than the import limit (zip bomb).
    const bomb = createZip([
      { name: "word/document.xml", data: Buffer.alloc(101 * 1024 * 1024, 0x20) },
    ]);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    await fails(upload(n.id, bomb, "bomb.docx"), 400, "too large");
    // Entities are never expanded (no "billion laughs").
    const withDoctype = buildDocx(para(`<w:r><w:t>&lol9;</w:t></w:r>`), {
      prolog:
        '<!DOCTYPE w:document [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;"><!ENTITY lol9 "&lol2;&lol2;&lol2;">]>',
    });
    const preview = await ok<ImportPreviewDto>(upload(n.id, withDoctype, "laughs.docx"), 201);
    expect(JSON.stringify(preview.blocks)).toContain("&lol9;");
    // Over 20 MB.
    const big = await upload(n.id, Buffer.alloc(21 * 1024 * 1024, 0x61), "big.txt");
    expect([400, 413]).toContain(big.status);
    expect(await db.importRecord.count()).toBe(0);
  });

  it("is private: another workspace cannot preview into or commit someone else's file", async () => {
    const n = await novel();
    const preview = await ok<ImportPreviewDto>(upload(n.id, "Chapter 1\n\nText.", "a.txt"), 201);
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    await fails(upload(n.id, "x", "b.txt", other), 404);
    const theirs = await ok<NovelDto>(
      send(novels.POST, {}, { title: "Theirs" }, "POST", other),
      201,
    );
    await fails(
      commit(
        theirs.id,
        { importId: preview.importId, mapping: ACTS, target: { kind: "new_act", title: "" } },
        undefined,
        other,
      ),
      404,
    );
  });

  it("goes with its novel when the novel is deleted permanently", async () => {
    const n = await novel("Gone");
    const preview = await ok<ImportPreviewDto>(
      upload(n.id, "Chapter 1\n\nText here.", "gone.txt"),
      201,
    );
    await ok(
      commit(n.id, {
        importId: preview.importId,
        mapping: {
          levels: { "2": "chapter" },
          breaks: { rules: true, pageBreaks: false, markers: true, custom: "" },
        },
        target: { kind: "new_act", title: "Imported" },
      }),
      201,
    );
    const current = await ok<NovelDto>(send(novelItem.GET, { novelId: n.id }, undefined, "GET"));
    const trashed = await ok<NovelDto>(
      send(
        novelTrash.POST,
        { novelId: n.id },
        { action: "trash", expectedVersion: current.version },
      ),
    );
    const purged = await send(
      novelItem.DELETE,
      { novelId: n.id },
      { expectedVersion: trashed.version, confirmTitle: "Gone" },
      "DELETE",
    );
    expect(purged.status, await purged.text()).toBe(204);
    expect(await db.novel.count({ where: { id: n.id } })).toBe(0);
    expect(await db.importRecord.count({ where: { novelId: n.id } })).toBe(0);
    expect(await db.asset.findUniqueOrThrow({ where: { id: preview.importId } })).toMatchObject({
      status: "orphaned",
    });
  });
});
