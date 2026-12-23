import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { enqueueJob } from "@/server/jobs/queue.ts";
import { logger } from "@/server/logging/logger.ts";
import { assertCan, can, type Action, type Actor } from "@/server/permissions/index.ts";
import { assertRoom, linkTarget, scopeOwner, usedBytes } from "@/server/services/assets/library.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import { readSource, writeSource } from "@/server/services/assets/storage.ts";
import { cleanFileName, detectFormat } from "@/server/services/import/import.ts";
import {
  assertUpdated,
  conflict,
  lockLibrary,
  workspaceOf,
} from "@/server/services/library/common.ts";
import {
  excerptOf,
  firstBooks,
  likePattern,
  searchBounds,
} from "@/server/services/search/search.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import { extractResearchText, ExtractionError } from "@/server/services/research/extract.ts";
import type { AssetLinkDto, AssetLinkTarget } from "@/shared/schemas/assets.ts";
import {
  RESEARCH_MAX_BYTES,
  RESEARCH_SEARCH_LIMIT,
  type ResearchDocumentDto,
  type ResearchFormat,
  type ResearchListQuery,
  type ResearchPassagesDto,
  type ResearchSearchQuery,
  type ResearchSearchResultDto,
  type ResearchUpdate,
  type ResearchUploadFields,
} from "@/shared/schemas/research.ts";
import { normalizeForSearch } from "@/shared/text/search.ts";
import { proseText } from "@/shared/text/word-count.ts";

// Research library (ADR-123). A document belongs to the whole library, a series or a novel,
// like a library image, and is seen from a novel when it belongs to that novel, its series or
// the whole library. The file is kept exactly as uploaded and only ever offered as a download;
// its text is extracted by the job worker into passages for keyword search. Editors may add
// and change documents; permanent deletion is the owner's (history/purge.ts).

const PDF_SIG = Buffer.from("%PDF-");

export const RESEARCH_MIME: Record<ResearchFormat, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  markdown: "text/markdown",
  html: "text/html",
  text: "text/plain",
};

const include = {
  asset: { select: { storedBytes: true, originalName: true, sha256: true } },
  novel: { select: { title: true, deletedAt: true } },
  series: { select: { title: true, deletedAt: true } },
  links: {
    include: {
      entry: { select: { id: true, name: true } },
      scene: { select: { id: true, title: true, novelId: true } },
    },
    orderBy: { createdAt: "asc" },
  },
} satisfies Prisma.ResearchDocumentInclude;

type Row = Prisma.ResearchDocumentGetPayload<{ include: typeof include }>;

function rowAllowed(actor: Actor, row: Row, action: Action): boolean {
  if (row.novel?.deletedAt || row.series?.deletedAt) return false;
  if (row.novelId)
    return can(actor, action, { type: "novel", id: row.novelId, workspaceId: row.workspaceId });
  if (row.seriesId)
    return can(actor, action, { type: "series", id: row.seriesId, workspaceId: row.workspaceId });
  return can(actor, action, { type: "workspace", id: row.workspaceId });
}

async function loadRow(client: Db | Tx, actor: Actor, id: string, action: Action): Promise<Row> {
  const row = await client.researchDocument.findFirst({
    where: { id, workspaceId: workspaceOf(actor) },
    include,
  });
  if (!row || !rowAllowed(actor, row, action)) throw notFound();
  return row;
}

/** Research-document access for permanent deletion (history/purge.ts). */
export async function researchForPurge(tx: Tx, actor: Actor, id: string) {
  return loadRow(tx, actor, id, "library.purge");
}

function dto(row: Row): ResearchDocumentDto {
  return {
    id: row.id,
    assetId: row.assetId,
    title: row.title,
    author: row.author,
    publisher: row.publisher,
    year: row.year,
    url: row.url,
    notes: row.notes,
    format: row.format as ResearchFormat,
    status: row.status,
    statusMessage: row.statusMessage,
    pageCount: row.pageCount,
    charCount: row.charCount,
    passageCount: row.passageCount,
    aiUse: row.aiUse,
    scope: row.novelId
      ? { level: "novel", id: row.novelId, title: row.novel?.title ?? "" }
      : row.seriesId
        ? { level: "series", id: row.seriesId, title: row.series?.title ?? "" }
        : { level: "account", id: null, title: "All novels" },
    originalName: row.asset.originalName,
    storedBytes: row.asset.storedBytes,
    version: row.version,
    archived: row.archivedAt !== null,
    trashed: row.deletedAt !== null,
    extractedAt: row.extractedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    links: row.links.flatMap((link): AssetLinkDto[] =>
      link.entry
        ? [{ kind: "entry", id: link.entry.id, title: link.entry.name, novelId: null }]
        : link.scene
          ? [
              {
                kind: "scene",
                id: link.scene.id,
                title: link.scene.title || "Untitled scene",
                novelId: link.scene.novelId,
              },
            ]
          : [],
    ),
  };
}

/** Documents a novel can see: its own, its series' and the whole library's. */
async function visibleFrom(
  client: Db | Tx,
  actor: Actor,
  novelId: string,
): Promise<Prisma.ResearchDocumentWhereInput> {
  const workspaceId = workspaceOf(actor);
  const novel = await client.novel.findFirst({
    where: { id: novelId, workspaceId, deletedAt: null },
    select: { id: true, seriesId: true },
  });
  if (!novel) throw notFound();
  assertCan(actor, "library.read", { type: "novel", id: novel.id, workspaceId });
  return {
    OR: [
      { novelId: novel.id },
      ...(novel.seriesId ? [{ seriesId: novel.seriesId }] : []),
      { novelId: null, seriesId: null },
    ],
  };
}

// ----- Reading ------------------------------------------------------------------------------

export async function listResearch(
  client: Db,
  actor: Actor,
  query: ResearchListQuery,
): Promise<ResearchDocumentDto[]> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const where: Prisma.ResearchDocumentWhereInput = { workspaceId };
  if (query.view === "active") Object.assign(where, { archivedAt: null, deletedAt: null });
  if (query.view === "archived")
    Object.assign(where, { archivedAt: { not: null }, deletedAt: null });
  if (query.view === "trash") where.deletedAt = { not: null };
  const and: Prisma.ResearchDocumentWhereInput[] = [];
  if (query.novelId) and.push(await visibleFrom(client, actor, query.novelId));
  if (query.entryId) and.push({ links: { some: { entryId: query.entryId } } });
  if (query.sceneId) and.push({ links: { some: { sceneId: query.sceneId } } });
  const q = query.q?.trim();
  if (q)
    and.push({
      OR: [
        { title: { contains: likePattern(q), mode: "insensitive" } },
        { author: { contains: likePattern(q), mode: "insensitive" } },
        { publisher: { contains: likePattern(q), mode: "insensitive" } },
      ],
    });
  if (and.length > 0) where.AND = and;
  const rows = await client.researchDocument.findMany({
    where,
    include,
    orderBy: [{ title: "asc" }, { createdAt: "asc" }],
    take: 1000,
  });
  return rows.filter((row) => rowAllowed(actor, row, "library.read")).map(dto);
}

export async function getResearch(
  client: Db,
  actor: Actor,
  id: string,
): Promise<ResearchDocumentDto> {
  return dto(await loadRow(client, actor, id, "library.read"));
}

/** The extracted text in reading order, a page of passages at a time (the reader view). */
export async function researchPassages(
  client: Db,
  actor: Actor,
  id: string,
  range: { from: number; limit: number },
): Promise<ResearchPassagesDto> {
  const row = await loadRow(client, actor, id, "library.read");
  const [total, passages] = await Promise.all([
    client.researchPassage.count({ where: { documentId: row.id } }),
    client.researchPassage.findMany({
      where: { documentId: row.id, ordinal: { gte: range.from } },
      orderBy: { ordinal: "asc" },
      take: range.limit,
      select: { id: true, ordinal: true, page: true, section: true, text: true },
    }),
  ]);
  return { documentId: row.id, total, from: range.from, passages };
}

/** The uploaded file, exactly as it was (served only as a download). */
export async function researchOriginal(
  client: Db,
  actor: Actor,
  id: string,
): Promise<{ bytes: Buffer; fileName: string }> {
  const row = await loadRow(client, actor, id, "library.read");
  const asset = await client.asset.findUniqueOrThrow({ where: { id: row.assetId } });
  const bytes = await readSource(asset.workspaceId, asset.storageKey);
  if (!bytes) throw notFound();
  return { bytes, fileName: asset.originalName };
}

// ----- Uploading ----------------------------------------------------------------------------

const invalid = (message: string, reason = "unsupported_file") =>
  new ApiError("invalid_request", message, {
    details: { reason, issues: [{ path: "file", message }] },
  });

/** Decides the format from the file's bytes first (PDF signature), then as imports do. */
export function detectResearchFormat(bytes: Buffer, fileName: string): ResearchFormat {
  if (bytes.subarray(0, 5).equals(PDF_SIG)) return "pdf";
  try {
    return detectFormat(bytes, fileName);
  } catch (error) {
    if (error instanceof ApiError)
      throw invalid(
        error.message
          .replace("are not imported", "can't be added")
          .replace("cannot be imported", "can't be added")
          .replace(
            /To import a Word document, use a \.docx file; project bundles are imported from the library\./,
            "Research documents can be PDF, Word (.docx), Markdown, HTML or text files.",
          ),
      );
    throw error;
  }
}

async function assertNotDuplicate(client: Db | Tx, workspaceId: string, sha256: string) {
  const existing = await client.researchDocument.findFirst({
    where: { workspaceId, asset: { sha256, kind: "research_source", status: "ready" } },
    select: { id: true, title: true, deletedAt: true },
  });
  if (!existing) return;
  throw new ApiError(
    "conflict",
    existing.deletedAt
      ? `This file is already in the trash as “${existing.title}”. Restore it instead.`
      : `This file is already in your research as “${existing.title}”.`,
    {
      details: {
        reason: "duplicate",
        researchDocumentId: existing.id,
        trashed: existing.deletedAt !== null,
      },
    },
  );
}

export async function uploadResearch(
  client: Db,
  actor: Actor,
  upload: { file: Buffer; originalName: string; fields: ResearchUploadFields },
  context: ServiceContext = {},
): Promise<ResearchDocumentDto> {
  const owner = await scopeOwner(client, actor, upload.fields.scope, "library.write");
  if (upload.file.length === 0) throw invalid("The file is empty.", "empty");
  if (upload.file.length > RESEARCH_MAX_BYTES)
    throw invalid("Research documents can be up to 50 MB.", "too_large");
  const fileName = cleanFileName(upload.originalName);
  const format = detectResearchFormat(upload.file, fileName);
  const sha256 = createHash("sha256").update(upload.file).digest("hex");
  await assertNotDuplicate(client, owner.workspaceId, sha256);
  await assertRoom(client, owner.workspaceId, upload.file.length);

  const assetId = newId();
  const storageKey = newId();
  const id = newId();
  await client.asset.create({
    data: {
      id: assetId,
      workspaceId: owner.workspaceId,
      kind: "research_source",
      status: "staged",
      storageKey,
      originalName: fileName,
      mime: RESEARCH_MIME[format],
      bytes: upload.file.length,
      storedBytes: upload.file.length,
      sha256,
      width: 0,
      height: 0,
      createdById: actor.userId,
    },
  });
  try {
    await writeSource(owner.workspaceId, storageKey, upload.file);
    await client.$transaction(async (tx) => {
      // Serialised per workspace so two uploads can't both take the last of the room.
      await lockLibrary(tx, owner.workspaceId);
      await assertNotDuplicate(tx, owner.workspaceId, sha256);
      await assertRoom(tx, owner.workspaceId, 0, await usedBytes(tx, owner.workspaceId));
      await tx.researchDocument.create({
        data: {
          id,
          workspaceId: owner.workspaceId,
          novelId: owner.novelId,
          seriesId: owner.seriesId,
          assetId,
          title: upload.fields.title,
          author: upload.fields.author,
          publisher: upload.fields.publisher,
          year: upload.fields.year,
          url: upload.fields.url,
          notes: upload.fields.notes,
          aiUse: upload.fields.aiUse,
          format,
          createdById: actor.userId,
        },
      });
      await tx.asset.update({ where: { id: assetId }, data: { status: "ready" } });
      await enqueueJob(tx, {
        type: "research.extract",
        workspaceId: owner.workspaceId,
        scope: { documentId: id },
        idempotencyKey: `research.extract:${id}:1`,
        maxAttempts: 2,
      });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "research.upload",
        objectType: "research_document",
        objectId: id,
        requestId: context.requestId,
        metadata: {
          bytes: upload.file.length,
          format,
          scope: owner.novelId ? "novel" : owner.seriesId ? "series" : "account",
        },
      });
    });
  } catch (error) {
    // Nothing points at the new file: schedule its removal.
    await client.$transaction((tx) => orphanAsset(tx, assetId)).catch(() => undefined);
    throw error;
  }
  return getResearch(client, actor, id);
}

// ----- Changing -----------------------------------------------------------------------------

async function bump(
  tx: Tx,
  row: Row,
  expectedVersion: number,
  data: Prisma.ResearchDocumentUpdateManyMutationInput,
) {
  const { count } = await tx.researchDocument.updateMany({
    where: { id: row.id, version: expectedVersion },
    data: { ...data, version: { increment: 1 } },
  });
  assertUpdated(
    count,
    await tx.researchDocument.findUnique({ where: { id: row.id }, select: { version: true } }),
  );
}

export async function updateResearch(
  client: Db,
  actor: Actor,
  id: string,
  input: ResearchUpdate,
  context: ServiceContext = {},
): Promise<ResearchDocumentDto> {
  const row = await loadRow(client, actor, id, "library.write");
  const { expectedVersion, ...given } = input;
  const changes = Object.fromEntries(
    Object.entries(given).filter(([, value]) => value !== undefined),
  ) as Prisma.ResearchDocumentUpdateManyMutationInput;
  await client.$transaction(async (tx) => {
    await bump(tx, row, expectedVersion, changes);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "research.update",
      objectType: "research_document",
      objectId: row.id,
      requestId: context.requestId,
      metadata: { fields: Object.keys(changes).sort().join(",") },
    });
  });
  return getResearch(client, actor, id);
}

export async function researchLifecycle(
  client: Db,
  actor: Actor,
  id: string,
  input: { action: "archive" | "unarchive" | "trash" | "restore"; expectedVersion: number },
  context: ServiceContext = {},
): Promise<ResearchDocumentDto> {
  const row = await loadRow(client, actor, id, "library.write");
  if (input.action === "trash" && row.deletedAt) return dto(row);
  if (input.action === "restore" && !row.deletedAt) return dto(row);
  const now = new Date();
  const data = {
    archive: { archivedAt: now },
    unarchive: { archivedAt: null },
    trash: { deletedAt: now },
    restore: { deletedAt: null },
  }[input.action];
  await client.$transaction(async (tx) => {
    await bump(tx, row, input.expectedVersion, data);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "research.lifecycle",
      objectType: "research_document",
      objectId: row.id,
      requestId: context.requestId,
      metadata: { action: input.action },
    });
  });
  return getResearch(client, actor, id);
}

/** Reads the text again (after a failure, or to pick up a fixed reader). */
export async function reextractResearch(
  client: Db,
  actor: Actor,
  id: string,
  context: ServiceContext = {},
): Promise<ResearchDocumentDto> {
  const row = await loadRow(client, actor, id, "library.write");
  if (row.status === "pending") return dto(row);
  await client.$transaction(async (tx) => {
    await tx.researchDocument.update({
      where: { id: row.id },
      data: { status: "pending", statusMessage: "" },
    });
    await enqueueJob(tx, {
      type: "research.extract",
      workspaceId: row.workspaceId,
      scope: { documentId: row.id },
      maxAttempts: 2,
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "research.extract",
      objectType: "research_document",
      objectId: row.id,
      requestId: context.requestId,
    });
  });
  return getResearch(client, actor, id);
}

export async function setResearchLink(
  client: Db,
  actor: Actor,
  id: string,
  target: AssetLinkTarget,
  linked: boolean,
  context: ServiceContext = {},
): Promise<ResearchDocumentDto> {
  const row = await loadRow(client, actor, id, "library.write");
  if (linked && (row.deletedAt || row.archivedAt))
    throw conflict("Restore the document before listing it with something.", "not_active");
  await client.$transaction(async (tx) => {
    const resolved = await linkTarget(tx, actor, row, target, "document");
    const where =
      "entryId" in resolved
        ? { documentId: row.id, entryId: resolved.entryId }
        : { documentId: row.id, sceneId: resolved.sceneId };
    const existing = await tx.researchLink.findFirst({ where, select: { id: true } });
    if (linked === (existing !== null)) return;
    if (linked) {
      await tx.researchLink.create({
        data: { id: newId(), workspaceId: row.workspaceId, ...where, ...resolved },
      });
    } else if (existing) {
      await tx.researchLink.delete({ where: { id: existing.id } });
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "research.link",
      objectType: "research_document",
      objectId: row.id,
      requestId: context.requestId,
      metadata: { linked, kind: "entryId" in resolved ? "entry" : "scene" },
    });
  });
  return getResearch(client, actor, id);
}

/** A novel's or series' own research documents go when it is deleted permanently. */
export async function purgeResearchOf(
  tx: Tx,
  owner: { novelId: string | null; seriesId: string | null },
  now?: Date,
): Promise<number> {
  const where = owner.novelId ? { novelId: owner.novelId } : { seriesId: owner.seriesId };
  const rows = await tx.researchDocument.findMany({ where, select: { id: true, assetId: true } });
  await tx.researchDocument.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  for (const row of rows) await orphanAsset(tx, row.assetId, now);
  return rows.length;
}

// ----- Extraction (job worker) ----------------------------------------------------------------

const SAFE_FAILURE =
  "The text couldn't be read from this file. The file is kept and can still be downloaded; try again later.";

/**
 * Extracts a document's text and replaces its passages. Problems with the file are recorded
 * on the document (status "failed" with a message for the author); the job itself succeeds.
 */
export async function runResearchExtraction(
  client: Db,
  documentId: string,
): Promise<Record<string, unknown>> {
  const doc = await client.researchDocument.findUnique({
    where: { id: documentId },
    include: { asset: true },
  });
  if (!doc) return { skipped: "document removed" };
  if (doc.asset.status !== "ready") return { skipped: `file is ${doc.asset.status}` };
  const bytes = await readSource(doc.workspaceId, doc.asset.storageKey);
  const fail = async (message: string) => {
    await client.researchDocument.updateMany({
      where: { id: doc.id },
      data: { status: "failed", statusMessage: message, extractedAt: new Date() },
    });
    return { failed: true };
  };
  if (!bytes) return fail("The stored file is missing. Add the document again.");
  let extraction;
  try {
    extraction = await extractResearchText(bytes, doc.format as ResearchFormat);
  } catch (error) {
    if (error instanceof ExtractionError) return fail(error.message);
    // Unexpected: logged for the operator (the error only, never the document's text).
    logger.warn(
      {
        documentId: doc.id,
        format: doc.format,
        err: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : "unknown",
      },
      "research extraction failed",
    );
    return fail(SAFE_FAILURE);
  }
  const noText = extraction.passages.length === 0;
  await client.$transaction(
    async (tx) => {
      const still = await tx.researchDocument.findUnique({
        where: { id: doc.id },
        select: { id: true },
      });
      if (!still) return;
      await tx.researchPassage.deleteMany({ where: { documentId: doc.id } });
      const rows = extraction.passages.map((passage, ordinal) => ({
        id: newId(),
        workspaceId: doc.workspaceId,
        documentId: doc.id,
        ordinal,
        page: passage.page,
        section: passage.section,
        text: passage.text,
        searchText: normalizeForSearch(passage.text),
      }));
      for (let at = 0; at < rows.length; at += 1000) {
        await tx.researchPassage.createMany({ data: rows.slice(at, at + 1000) });
      }
      await tx.researchDocument.update({
        where: { id: doc.id },
        data: {
          status: noText ? (doc.format === "pdf" ? "no_text" : "ready") : "ready",
          statusMessage: noText
            ? doc.format === "pdf"
              ? "No text found: this PDF may be scanned pages. It is kept and can be downloaded, but it can't be searched."
              : "This file has no text."
            : extraction.note,
          pageCount: extraction.pageCount,
          charCount: extraction.charCount,
          passageCount: rows.length,
          extractedAt: new Date(),
        },
      });
    },
    { timeout: 120_000 },
  );
  return { passages: extraction.passages.length, pages: extraction.pageCount };
}

// ----- Search ---------------------------------------------------------------------------------

/** Keyword search across passages, Research snippets and Codex research notes (ADR-123). */
export async function searchResearch(
  client: Db,
  actor: Actor,
  query: ResearchSearchQuery,
): Promise<ResearchSearchResultDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const needle = normalizeForSearch(query.q);
  const pattern = likePattern(needle);

  // Documents: the novel's view, or every document you can read. Trash is never searched.
  const docWhere: Prisma.ResearchDocumentWhereInput = { workspaceId, deletedAt: null };
  if (query.forAi) Object.assign(docWhere, { archivedAt: null, aiUse: "when_chosen" });
  if (query.novelId) docWhere.AND = [await visibleFrom(client, actor, query.novelId)];
  const docs = (await client.researchDocument.findMany({ where: docWhere, include })).filter(
    (row) => rowAllowed(actor, row, "library.read"),
  );
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  const passages = await client.researchPassage.findMany({
    where: { documentId: { in: [...byId.keys()] }, searchText: { contains: pattern } },
    orderBy: [{ documentId: "asc" }, { ordinal: "asc" }],
    take: RESEARCH_SEARCH_LIMIT * 5 + 1,
    select: { id: true, documentId: true, ordinal: true, page: true, section: true, text: true },
  });
  const limited = passages.length > RESEARCH_SEARCH_LIMIT * 5;
  const groups = new Map<string, ResearchSearchResultDto["documents"][number]>();
  for (const passage of passages.slice(0, RESEARCH_SEARCH_LIMIT * 5)) {
    const doc = byId.get(passage.documentId);
    if (!doc) continue;
    let group = groups.get(doc.id);
    if (!group) {
      group = {
        id: doc.id,
        title: doc.title,
        author: doc.author,
        year: doc.year,
        archived: doc.archivedAt !== null,
        hits: [],
        total: 0,
      };
      groups.set(doc.id, group);
    }
    group.total++;
    if (group.hits.length >= 5) continue;
    const excerpt = excerptOf(passage.text, needle);
    if (!excerpt) continue;
    group.hits.push({
      passageId: passage.id,
      ordinal: passage.ordinal,
      page: passage.page,
      section: passage.section,
      excerpt,
    });
  }
  const documents = [...groups.values()]
    .filter((group) => group.hits.length > 0)
    .sort((a, b) => b.total - a.total || a.title.localeCompare(b.title));

  if (query.forAi) return { query: query.q, documents, snippets: [], entries: [], limited };

  // Notes: snippets in the Research category, and Codex entries' Research notes.
  const bounds = await searchBounds(
    client,
    workspaceId,
    query.novelId ? { scope: "novel", novelId: query.novelId } : { scope: "library" },
  );
  const snippetRows = await client.snippet.findMany({
    where: {
      ...bounds.snippetOwners,
      deletedAt: null,
      category: { equals: "research", mode: "insensitive" },
      searchText: { contains: pattern },
    },
    take: RESEARCH_SEARCH_LIMIT,
    select: { id: true, title: true, novelId: true, seriesId: true, doc: true },
  });
  const snippets = snippetRows
    .filter((row) =>
      row.novelId
        ? can(actor, "library.read", { type: "novel", id: row.novelId, workspaceId })
        : can(actor, "library.read", { type: "series", id: row.seriesId ?? "", workspaceId }),
    )
    .flatMap((row) => {
      const excerpt = excerptOf(proseText(row.doc, { purpose: "export" }), needle);
      return excerpt ? [{ id: row.id, title: row.title, novelId: row.novelId, excerpt }] : [];
    });

  const entryRows = await client.codexEntry.findMany({
    where: { ...bounds.owners, deletedAt: null },
    select: { id: true, name: true, novelId: true, seriesId: true, research: true },
    take: 5000,
  });
  const entries = entryRows
    .filter((row) =>
      row.novelId
        ? can(actor, "library.read", { type: "novel", id: row.novelId, workspaceId })
        : can(actor, "library.read", { type: "series", id: row.seriesId ?? "", workspaceId }),
    )
    .flatMap((row) => {
      const text = proseText(row.research, { purpose: "export" });
      if (!text) return [];
      const excerpt = excerptOf(text, needle);
      return excerpt ? [{ id: row.id, name: row.name, novelId: row.novelId, excerpt }] : [];
    })
    .slice(0, RESEARCH_SEARCH_LIMIT);

  // Series notes open in the series' first book, as global search does.
  const seriesOf = new Map<string, string | null>();
  for (const row of [...snippetRows, ...entryRows]) seriesOf.set(row.id, row.seriesId);
  const books = await firstBooks(client, [
    ...new Set([...seriesOf.values()].filter((id): id is string => id !== null)),
  ]);
  const openIn = (id: string, novelId: string | null) => {
    const seriesId = seriesOf.get(id) ?? null;
    return novelId ?? (seriesId ? (books.get(seriesId) ?? null) : null);
  };
  return {
    query: query.q,
    documents,
    snippets: snippets.map((row) => ({ ...row, novelId: openIn(row.id, row.novelId) })),
    entries: entries.map((row) => ({ ...row, novelId: openIn(row.id, row.novelId) })),
    limited,
  };
}
