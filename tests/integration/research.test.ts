import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryItem from "@/app/api/v1/codex/entries/[entryId]/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelSnippets from "@/app/api/v1/novels/[novelId]/snippets/route.ts";
import * as novelLifecycle from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as purgePreview from "@/app/api/v1/purge/preview/route.ts";
import * as purge from "@/app/api/v1/purge/route.ts";
import * as docExtract from "@/app/api/v1/research-documents/[researchDocumentId]/extract/route.ts";
import * as docLifecycle from "@/app/api/v1/research-documents/[researchDocumentId]/lifecycle/route.ts";
import * as docLinks from "@/app/api/v1/research-documents/[researchDocumentId]/links/route.ts";
import * as docOriginal from "@/app/api/v1/research-documents/[researchDocumentId]/original/route.ts";
import * as docPassages from "@/app/api/v1/research-documents/[researchDocumentId]/passages/route.ts";
import * as docItem from "@/app/api/v1/research-documents/[researchDocumentId]/route.ts";
import * as research from "@/app/api/v1/research-documents/route.ts";
import * as researchSearch from "@/app/api/v1/research-documents/search/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import { runOnce } from "@/server/jobs/worker.ts";
import { cutPassages, pdfCMapDir } from "@/server/services/research/extract.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
import type { PurgePreviewDto } from "@/shared/schemas/purge.ts";
import {
  citationText,
  type ResearchDocumentDto,
  type ResearchPassagesDto,
  type ResearchSearchResultDto,
} from "@/shared/schemas/research.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
import { buildDocx, heading, para, run } from "../support/import-fixtures.ts";
import { makePdf } from "../support/pdf-fixtures.ts";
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

// Research library (P13-05, ADR-123/124, EXN-002): files kept as uploaded and offered only as
// downloads; text extracted by the job worker into passages with page or section; scanned
// PDFs reported; keyword search across passages, Research snippets and Codex research notes,
// scoped and permission-checked; links, the storage limit and permanent deletion.

let cookie = "";

beforeEach(async () => {
  await resetDb();
  await rm(path.resolve("./data/test-assets"), { recursive: true, force: true });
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
  urlPath: string,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
  as = cookie,
) {
  return call(
    handler,
    makeRequest(urlPath, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie: as,
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

async function fails(response: Promise<Response>, status: number, reason?: string) {
  const res = await response;
  const body = (await res.json()) as Envelope;
  expect(res.status, JSON.stringify(body)).toBe(status);
  if (reason) expect(body.error.details?.["reason"] ?? body.error.code).toBe(reason);
  return body;
}

function upload(
  file: Buffer | string,
  name: string,
  fields: Record<string, string> = {},
  as = cookie,
) {
  const form = new FormData();
  form.set("file", new Blob([typeof file === "string" ? file : new Uint8Array(file)]), name);
  form.set("title", fields["title"] ?? "Lighthouse logbook");
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const req = new Request(`${ORIGIN}/api/v1/research-documents`, {
    method: "POST",
    headers: { cookie: as, origin: ORIGIN },
    body: form,
  });
  return call(research.POST, req, {});
}

/** Runs every due job (the extraction), as the background worker would. */
async function drainJobs() {
  for (let i = 0; i < 20 && (await runOnce(db)) !== null; i++) {
    // Keep going.
  }
}

const get = (id: string, as = cookie) =>
  ok<ResearchDocumentDto>(
    send(
      docItem.GET,
      `/api/v1/research-documents/${id}`,
      { researchDocumentId: id },
      undefined,
      "GET",
      as,
    ),
  );

const find = (q: string, novelId?: string, as = cookie) =>
  ok<ResearchSearchResultDto>(
    send(
      researchSearch.GET,
      `/api/v1/research-documents/search?q=${encodeURIComponent(q)}${novelId ? `&novelId=${novelId}` : ""}`,
      {},
      undefined,
      "GET",
      as,
    ),
  );

const lifecycle = (id: string, action: string, expectedVersion: number) =>
  send(
    docLifecycle.POST,
    `/api/v1/research-documents/${id}/lifecycle`,
    { researchDocumentId: id },
    { action, expectedVersion },
    "POST",
  );

async function newNovel(title: string, seriesId?: string) {
  return ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title, ...(seriesId ? { seriesId } : {}) }),
    201,
  );
}

async function newScene(novelId: string) {
  const act = await ok<ActDto>(
    send(novelActs.POST, `/api/v1/novels/${novelId}/acts`, { novelId }, { title: "I" }),
    201,
  );
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, `/api/v1/acts/${act.id}/chapters`, { actId: act.id }, { title: "A" }),
    201,
  );
  return ok<SceneDto>(
    send(
      chapterScenes.POST,
      `/api/v1/chapters/${chapter.id}/scenes`,
      { chapterId: chapter.id },
      { title: "Quay" },
    ),
    201,
  );
}

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const LOGBOOK = makePdf([
  ["Lighthouse logbook, 1888", "The keeper trimmed the wick at dusk."],
  [],
  ["Fog signal sounded for six hours.", "Supply boat delayed by a gale from the north-east."],
]);

describe("research documents", () => {
  it("keeps the file, extracts PDF text by page, searches it and offers it only as a download", async () => {
    const created = await ok<ResearchDocumentDto>(
      upload(LOGBOOK, "logbook.pdf", {
        author: "M. Keeper",
        publisher: "Coast Archive",
        year: "1888",
        url: "https://example.org/logbook",
      }),
      201,
    );
    expect(created).toMatchObject({ format: "pdf", status: "pending", aiUse: "never" });
    expect(citationText(created)).toBe(
      "M. Keeper. Lighthouse logbook. Coast Archive, 1888. https://example.org/logbook",
    );
    await drainJobs();
    const ready = await get(created.id);
    expect(ready).toMatchObject({
      status: "ready",
      pageCount: 3,
      passageCount: 2,
      statusMessage: "",
    });

    // The reader view: page 2 had no text, so passages are on pages 1 and 3.
    const passages = await ok<ResearchPassagesDto>(
      send(
        docPassages.GET,
        `/api/v1/research-documents/${created.id}/passages`,
        { researchDocumentId: created.id },
        undefined,
        "GET",
      ),
    );
    expect(passages.total).toBe(2);
    expect(passages.passages.map((p) => p.page)).toEqual([1, 3]);
    expect(passages.passages[1]?.text).toContain("Fog signal sounded for six hours.");

    const result = await find("FOG SIGNAL");
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]).toMatchObject({ title: "Lighthouse logbook", total: 1 });
    expect(result.documents[0]?.hits[0]).toMatchObject({ page: 3 });
    expect(result.documents[0]?.hits[0]?.excerpt.match.toLowerCase()).toBe("fog signal");
    // LIKE wildcards in the query are data.
    expect((await find("%%")).documents).toEqual([]);

    // The original: identical bytes, attachment only, never sniffed or rendered.
    const res = await send(
      docOriginal.GET,
      `/api/v1/research-documents/${created.id}/original`,
      { researchDocumentId: created.id },
      undefined,
      "GET",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="logbook\.pdf"/);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(LOGBOOK)).toBe(true);

    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "research.upload" } });
    expect(JSON.stringify(audit.metadata)).not.toContain("Lighthouse");
  });

  it("reads Word and Markdown by section, and reports scanned or damaged PDFs", async () => {
    const word = await ok<ResearchDocumentDto>(
      upload(
        buildDocx(
          [
            heading(1, "Tides"),
            para(run("Spring tides follow the full moon.")),
            heading(2, "Harbour bar"),
            para(run("The bar is impassable at low water.")),
          ].join(""),
        ),
        "tides.docx",
        { title: "Tide tables" },
      ),
      201,
    );
    const notes = await ok<ResearchDocumentDto>(
      upload(
        "# Rigging\n\nA brig has two masts.\n\n## Sails\n\nTopsails are reefed in a blow.\n",
        "rigging.md",
        {
          title: "Rigging notes",
        },
      ),
      201,
    );
    const scanned = await ok<ResearchDocumentDto>(
      upload(makePdf([[], []]), "scan.pdf", { title: "Scanned chart" }),
      201,
    );
    const broken = await ok<ResearchDocumentDto>(
      upload("%PDF-1.4\nthis is not really a pdf\n%%EOF\n", "broken.pdf", { title: "Broken" }),
      201,
    );
    await drainJobs();

    const sections = async (id: string) =>
      (
        await ok<ResearchPassagesDto>(
          send(
            docPassages.GET,
            `/api/v1/research-documents/${id}/passages`,
            { researchDocumentId: id },
            undefined,
            "GET",
          ),
        )
      ).passages.map((p) => [p.section, p.page]);
    expect((await get(word.id)).status).toBe("ready");
    expect(await sections(word.id)).toEqual([
      ["Tides", null],
      ["Tides › Harbour bar", null],
    ]);
    expect(await sections(notes.id)).toEqual([
      ["Rigging", null],
      ["Rigging › Sails", null],
    ]);
    expect((await find("impassable")).documents[0]?.hits[0]?.section).toBe("Tides › Harbour bar");

    const scan = await get(scanned.id);
    expect(scan).toMatchObject({ status: "no_text", pageCount: 2, passageCount: 0 });
    expect(scan.statusMessage).toContain("No text found");
    const bad = await get(broken.id);
    expect(bad.status).toBe("failed");
    expect(bad.statusMessage).toMatch(/damaged or not a PDF|couldn't be read/);

    // Trying again queues a fresh extraction; the file is still kept.
    const again = await ok<ResearchDocumentDto>(
      send(
        docExtract.POST,
        `/api/v1/research-documents/${broken.id}/extract`,
        { researchDocumentId: broken.id },
        undefined,
        "POST",
      ),
    );
    expect(again.status).toBe("pending");
    await drainJobs();
    expect((await get(broken.id)).status).toBe("failed");
  });

  it("refuses executables, disguised and oversized files, and duplicates", async () => {
    const exe = Buffer.concat([
      Buffer.from("MZ\x90\x00\x03\x00\x00\x00", "latin1"),
      Buffer.alloc(64),
    ]);
    await fails(upload(exe, "notes.pdf"), 400, "unsupported_file");
    await fails(upload(exe, "setup.exe"), 400, "unsupported_file");
    await fails(
      upload(Buffer.from("PK\x03\x04rest", "latin1"), "bundle.zip"),
      400,
      "unsupported_file",
    );
    await fails(upload(Buffer.from("{\\rtf1 hello}"), "old.rtf"), 400, "unsupported_file");
    await fails(upload("", "empty.txt"), 400);
    // Over 50 MB is refused before anything is stored.
    const big = await upload(Buffer.alloc(50 * 1024 * 1024 + 1, 0x41), "huge.txt");
    expect([400, 413]).toContain(big.status);
    expect(await db.asset.count()).toBe(0);

    const first = await ok<ResearchDocumentDto>(
      upload("Ship's biscuit recipe.", "recipe.txt"),
      201,
    );
    const dup = await fails(upload("Ship's biscuit recipe.", "again.txt"), 409, "duplicate");
    expect(dup.error.details?.["researchDocumentId"]).toBe(first.id);
    expect(await db.researchDocument.count()).toBe(1);
  });

  it("refuses an upload past the storage limit, saying how much is left", async () => {
    await db.workspace.updateMany({ data: { storageQuotaBytes: 100n } });
    const body = await fails(upload("x".repeat(200), "long.txt"), 409, "storage_full");
    expect(body.error.message).toContain("storage limit");
    expect(await db.researchDocument.count()).toBe(0);
  });
});

describe("research scope, notes and links", () => {
  it("search finds only what the novel can see, plus Research snippets and Codex research notes", async () => {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Coast books" }),
      201,
    );
    const one = await newNovel("Book one", series.id);
    const alone = await newNovel("Standalone");
    const mk = (title: string, text: string, scope: unknown) =>
      ok<ResearchDocumentDto>(
        upload(`${text}\n`, `${title}.txt`, { title, scope: JSON.stringify(scope) }),
        201,
      );
    await mk("Everywhere", "Semaphore towers along the cliffs.", { level: "account" });
    await mk("Series only", "Semaphore codes of the coast guard.", {
      level: "series",
      seriesId: series.id,
    });
    await mk("Standalone only", "Semaphore flags on the pier.", {
      level: "novel",
      novelId: alone.id,
    });
    await drainJobs();

    const titles = (r: ResearchSearchResultDto) => r.documents.map((d) => d.title).sort();
    expect(titles(await find("semaphore", one.id))).toEqual(["Everywhere", "Series only"]);
    expect(titles(await find("semaphore", alone.id))).toEqual(["Everywhere", "Standalone only"]);
    expect(titles(await find("semaphore"))).toHaveLength(3);

    // Notes: a Research snippet and an entry's research notes in Book one.
    await ok(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${one.id}/snippets`,
        { novelId: one.id },
        { title: "Signal notes", category: "Research", doc: doc("Semaphore arms move in pairs.") },
      ),
      201,
    );
    await ok(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${one.id}/snippets`,
        { novelId: one.id },
        { title: "Not research", category: "Ideas", doc: doc("Semaphore as a motif.") },
      ),
      201,
    );
    const entry = await ok<{ id: string; version: number }>(
      send(
        novelCodex.POST,
        `/api/v1/novels/${one.id}/codex`,
        { novelId: one.id },
        { type: "location", name: "Signal hill" },
      ),
      201,
    );
    await ok(
      send(
        entryItem.PATCH,
        `/api/v1/codex/entries/${entry.id}`,
        { entryId: entry.id },
        {
          expectedVersion: entry.version,
          research: doc("A semaphore station stood here in 1810."),
        },
        "PATCH",
      ),
    );
    const withNotes = await find("semaphore", one.id);
    expect(withNotes.snippets.map((s) => s.title)).toEqual(["Signal notes"]);
    expect(withNotes.entries.map((e) => e.name)).toEqual(["Signal hill"]);
    expect((await find("semaphore", alone.id)).snippets).toEqual([]);

    // Trash is never searched; another workspace sees nothing and can't open anything.
    const everywhere = (await find("towers")).documents[0];
    const target = await get(everywhere?.id ?? "");
    await ok(lifecycle(target.id, "trash", target.version));
    expect((await find("towers")).documents).toEqual([]);

    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const theirs = await find("semaphore", undefined, other);
    expect(theirs.documents).toEqual([]);
    expect(theirs.snippets).toEqual([]);
    expect(theirs.entries).toEqual([]);
    await fails(
      send(
        docItem.GET,
        `/api/v1/research-documents/${target.id}`,
        { researchDocumentId: target.id },
        undefined,
        "GET",
        other,
      ),
      404,
    );
    await fails(
      send(
        docOriginal.GET,
        `/api/v1/research-documents/${target.id}/original`,
        { researchDocumentId: target.id },
        undefined,
        "GET",
        other,
      ),
      404,
    );
  });

  it("lists a document with scenes and entries it can see; edits keep the version", async () => {
    const book = await newNovel("Book");
    const other = await newNovel("Other book");
    const scene = await newScene(book.id);
    const foreign = await newScene(other.id);
    const created = await ok<ResearchDocumentDto>(
      upload("Lamp oil prices in 1888.", "oil.txt", {
        title: "Oil prices",
        scope: JSON.stringify({ level: "novel", novelId: book.id }),
      }),
      201,
    );
    const linked = await ok<ResearchDocumentDto>(
      send(
        docLinks.PUT,
        `/api/v1/research-documents/${created.id}/links`,
        { researchDocumentId: created.id },
        { sceneId: scene.id },
        "PUT",
      ),
    );
    expect(linked.links).toEqual([
      { kind: "scene", id: scene.id, title: "Quay", novelId: book.id },
    ]);
    await fails(
      send(
        docLinks.PUT,
        `/api/v1/research-documents/${created.id}/links`,
        { researchDocumentId: created.id },
        { sceneId: foreign.id },
        "PUT",
      ),
      409,
      "out_of_scope",
    );
    const listed = await ok<ResearchDocumentDto[]>(
      send(research.GET, `/api/v1/research-documents?sceneId=${scene.id}`, {}, undefined, "GET"),
    );
    expect(listed.map((d) => d.id)).toEqual([created.id]);

    const edited = await ok<ResearchDocumentDto>(
      send(
        docItem.PATCH,
        `/api/v1/research-documents/${created.id}`,
        { researchDocumentId: created.id },
        { expectedVersion: created.version, author: "Harbour Board", aiUse: "when_chosen" },
        "PATCH",
      ),
    );
    expect(edited).toMatchObject({
      author: "Harbour Board",
      aiUse: "when_chosen",
      version: created.version + 1,
    });
    await fails(
      send(
        docItem.PATCH,
        `/api/v1/research-documents/${created.id}`,
        { researchDocumentId: created.id },
        { expectedVersion: created.version, title: "Stale" },
        "PATCH",
      ),
      409,
    );
    await fails(
      send(
        docItem.PATCH,
        `/api/v1/research-documents/${created.id}`,
        { researchDocumentId: created.id },
        { expectedVersion: edited.version, url: "javascript:alert(1)" },
        "PATCH",
      ),
      400,
    );
  });
});

describe("research deletion", () => {
  it("is permanent only from the trash, after a preview; a novel's own documents go with it", async () => {
    const book = await newNovel("Book");
    const scene = await newScene(book.id);
    const created = await ok<ResearchDocumentDto>(upload(LOGBOOK, "logbook.pdf"), 201);
    await drainJobs();
    const linked = await ok<ResearchDocumentDto>(
      send(
        docLinks.PUT,
        `/api/v1/research-documents/${created.id}/links`,
        { researchDocumentId: created.id },
        { sceneId: scene.id },
        "PUT",
      ),
    );
    const previewUrl = `/api/v1/purge/preview?kind=research_document&id=${created.id}`;
    await fails(send(purgePreview.GET, previewUrl, {}, undefined, "GET"), 409, "not_in_trash");
    const trashed = await ok<ResearchDocumentDto>(lifecycle(created.id, "trash", linked.version));
    const preview = await ok<PurgePreviewDto>(
      send(purgePreview.GET, previewUrl, {}, undefined, "GET"),
    );
    expect(preview.goes.map((g) => [g.key, g.count])).toEqual([
      ["files", 1],
      ["extracts", 2],
    ]);
    expect(preview.clears).toEqual([{ key: "scene_links", label: "Listed with scenes", count: 1 }]);
    await ok(
      send(
        purge.POST,
        "/api/v1/purge",
        {},
        {
          kind: "research_document",
          id: created.id,
          expectedVersion: trashed.version,
          confirm: true,
        },
        "POST",
      ),
    );
    expect(await db.researchDocument.count()).toBe(0);
    expect(await db.researchPassage.count()).toBe(0);
    expect(await db.researchLink.count()).toBe(0);
    expect((await db.asset.findUniqueOrThrow({ where: { id: created.assetId } })).status).toBe(
      "orphaned",
    );

    // A novel's own documents go when the novel is deleted permanently; the library's stay.
    const own = await ok<ResearchDocumentDto>(
      upload("Book-only note.", "own.txt", {
        title: "Own",
        scope: JSON.stringify({ level: "novel", novelId: book.id }),
      }),
      201,
    );
    await ok<ResearchDocumentDto>(upload("Shared note.", "shared.txt", { title: "Shared" }), 201);
    await drainJobs();
    const current = await ok<NovelDto>(
      send(novelItem.GET, `/api/v1/novels/${book.id}`, { novelId: book.id }, undefined, "GET"),
    );
    const trashedNovel = await ok<NovelDto>(
      send(
        novelLifecycle.POST,
        `/api/v1/novels/${book.id}/lifecycle`,
        { novelId: book.id },
        { action: "trash", expectedVersion: current.version },
      ),
    );
    // While the novel is in the trash, its documents aren't found.
    await fails(
      send(
        docItem.GET,
        `/api/v1/research-documents/${own.id}`,
        { researchDocumentId: own.id },
        undefined,
        "GET",
      ),
      404,
    );
    await ok(
      send(
        novelItem.DELETE,
        `/api/v1/novels/${book.id}`,
        { novelId: book.id },
        { expectedVersion: trashedNovel.version, confirmTitle: "Book" },
        "DELETE",
      ),
      204,
    );
    expect((await db.researchDocument.findMany()).map((d) => d.title)).toEqual(["Shared"]);
    expect((await db.asset.findUniqueOrThrow({ where: { id: own.assetId } })).status).toBe(
      "orphaned",
    );
  });
});

describe("pdf character maps", () => {
  it("are found on disk as a folder path pdfjs accepts", async () => {
    const dir = pdfCMapDir();
    expect(dir).toMatch(/\/cmaps\/$/);
    const { readFile } = await import("node:fs/promises");
    expect((await readFile(`${dir ?? ""}UniJIS-UCS2-H.bcmap`)).length).toBeGreaterThan(0);
  });
});

describe("passage cutting", () => {
  it("cuts long text near the target at sentence ends", () => {
    const sentence = "The keeper climbed the stair and lit the lamp. ";
    const parts = cutPassages(sentence.repeat(80), 400);
    expect(parts.length).toBeGreaterThan(5);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(500);
      expect(part.endsWith(".")).toBe(true);
    }
    expect(parts.join(" ")).toBe(sentence.repeat(80).trim());
    expect(cutPassages("   ")).toEqual([]);
  });
});
