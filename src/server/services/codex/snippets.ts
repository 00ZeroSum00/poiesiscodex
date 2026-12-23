import "server-only";
import type { Prisma, RevisionReason } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  novelContext,
  ownerAccess,
  ownerFor,
  visibleFrom,
  type JsonInput,
} from "@/server/services/codex/common.ts";
import { queueSourceIndex } from "@/server/services/codex/mention-index.ts";
import { conflict, iso } from "@/server/services/library/common.ts";
import { contentHash } from "@/server/services/manuscript/content.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import { docToMarkdown, docToText } from "@/shared/editor/markdown.ts";
import { checkNote, EMPTY_DOC, SCHEMA_VERSION, type DocJson } from "@/shared/editor/schema.ts";
import type {
  DocShape,
  ScopeDto,
  SnippetCreate,
  SnippetDto,
  SnippetListQuery,
  SnippetRevisionDto,
  SnippetSummaryDto,
  SnippetUpdate,
  EntryLifecycle,
} from "@/shared/schemas/codex.ts";
import type { SaveContentRequest, SaveResultDto } from "@/shared/schemas/manuscript.ts";
import { docWordCount, proseText } from "@/shared/text/word-count.ts";

// Snippets (SNP-001…004, ADR-064): titled notes for a novel or its series. The body has
// its own version and uses the same save protocol as scene prose (expected version, tab
// id, idempotent retry), so the browser's autosave and drafts work unchanged.

export const PERIODIC_SNIPPET_REVISION_MS = 10 * 60 * 1000;

type SnippetRow = Prisma.SnippetGetPayload<object>;

const asDoc = (value: unknown): DocShape =>
  typeof value === "object" && value !== null && (value as { type?: unknown }).type === "doc"
    ? (value as DocShape)
    : EMPTY_DOC;

function dto(row: SnippetRow, scope: ScopeDto): SnippetDto {
  return {
    id: row.id,
    scope,
    title: row.title,
    doc: asDoc(row.doc),
    bodyVersion: row.bodyVersion,
    wordCount: row.wordCount,
    category: row.category,
    starred: row.starred,
    pinned: row.pinned,
    aiVisibility: row.aiVisibility,
    version: row.version,
    archivedAt: iso(row.archivedAt),
    deletedAt: iso(row.deletedAt),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function summary(row: SnippetRow, scope: ScopeDto): SnippetSummaryDto {
  const full: Partial<SnippetDto> = dto(row, scope);
  delete full.doc;
  const rest = full as Omit<SnippetDto, "doc">;
  const preview = proseText(row.doc, { purpose: "words" })
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  return { ...rest, preview };
}

const ownerOf = (row: { novelId: string | null; seriesId: string | null }) => ({
  novelId: row.novelId,
  seriesId: row.seriesId,
});

function noteOrThrow(doc: unknown): DocJson {
  const checked = checkNote(doc);
  if (!checked.ok) {
    throw new ApiError("invalid_request", "This text could not be saved.", {
      details: { reason: "invalid_document", problem: checked.reason },
    });
  }
  return checked.doc;
}

export const snippetSearchText = (title: string, category: string, doc: unknown) =>
  [title, category, proseText(doc, { purpose: "words" })]
    .join(" ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .slice(0, 20000);

async function loadSnippet(
  client: Db | Tx,
  actor: Actor,
  id: string,
  action: "library.read" | "library.write",
): Promise<{ row: SnippetRow; scope: ScopeDto }> {
  const row = await client.snippet.findUnique({ where: { id } });
  if (!row) throw notFound();
  const scope = await ownerAccess(client, actor, row.workspaceId, ownerOf(row), action);
  return { row, scope };
}

export async function listSnippets(
  client: Db,
  actor: Actor,
  novelId: string,
  query: SnippetListQuery,
): Promise<SnippetSummaryDto[]> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const rows = await client.snippet.findMany({
    where: {
      ...visibleFrom(novel),
      ...(query.show === "trash"
        ? { deletedAt: { not: null } }
        : query.show === "archived"
          ? { deletedAt: null, archivedAt: { not: null } }
          : { deletedAt: null, archivedAt: null }),
      ...(query.category ? { category: query.category } : {}),
      ...(query.q ? { searchText: { contains: query.q.toLowerCase() } } : {}),
    },
    orderBy: [{ starred: "desc" }, { title: "asc" }, { id: "asc" }],
    take: 2000,
  });
  return rows.map((row) =>
    summary(
      row,
      row.novelId
        ? { kind: "novel", id: novel.id, title: novel.title }
        : { kind: "series", id: novel.seriesId ?? "", title: novel.seriesTitle ?? "" },
    ),
  );
}

export async function getSnippet(client: Db, actor: Actor, id: string): Promise<SnippetDto> {
  const { row, scope } = await loadSnippet(client, actor, id, "library.read");
  return dto(row, scope);
}

export async function createSnippet(
  client: Db,
  actor: Actor,
  novelId: string,
  input: SnippetCreate,
  context: ServiceContext = {},
): Promise<SnippetDto> {
  const id = newId();
  return client.$transaction(async (tx) => {
    const novel = await novelContext(tx, actor, novelId, "library.write");
    const owner = ownerFor(novel, input.scope);
    const doc = input.doc ? noteOrThrow(input.doc) : EMPTY_DOC;
    const category = input.category ?? "";
    const row = await tx.snippet.create({
      data: {
        id,
        workspaceId: novel.workspaceId,
        novelId: owner.novelId,
        seriesId: owner.seriesId,
        title: input.title,
        doc: doc as unknown as JsonInput,
        schemaVersion: SCHEMA_VERSION,
        wordCount: docWordCount(doc),
        category,
        searchText: snippetSearchText(input.title, category, doc),
      },
    });
    await queueSourceIndex(tx, "snippet", id, novel.workspaceId, owner, 1);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "snippet.create",
      objectType: "snippet",
      objectId: id,
      requestId: context.requestId,
      metadata: { novelId: owner.novelId, seriesId: owner.seriesId },
    });
    return dto(
      row,
      owner.novelId
        ? { kind: "novel", id: novel.id, title: novel.title }
        : { kind: "series", id: novel.seriesId ?? "", title: novel.seriesTitle ?? "" },
    );
  });
}

async function lockSnippet(tx: Tx, id: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.snippet:${id}`}))`;
}

export async function updateSnippet(
  client: Db,
  actor: Actor,
  id: string,
  input: SnippetUpdate,
  context: ServiceContext = {},
): Promise<SnippetDto> {
  const { scope } = await loadSnippet(client, actor, id, "library.write");
  return client.$transaction(async (tx) => {
    await lockSnippet(tx, id);
    const row = await tx.snippet.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    if (row.deletedAt) throw conflict("This musing is in the trash. Restore it first.", "in_trash");
    const title = input.title ?? row.title;
    const category = input.category ?? row.category;
    const updated = await tx.snippet.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.starred !== undefined ? { starred: input.starred } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        ...(input.aiVisibility !== undefined ? { aiVisibility: input.aiVisibility } : {}),
        searchText: snippetSearchText(title, category, row.doc),
        version: { increment: 1 },
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "snippet.update",
      objectType: "snippet",
      objectId: id,
      requestId: context.requestId,
      metadata: { version: updated.version },
    });
    return dto(updated, scope);
  });
}

async function snapshot(
  tx: Tx,
  actor: Actor,
  row: SnippetRow,
  reason: RevisionReason,
  label = "",
): Promise<string> {
  const id = newId();
  await tx.snippetRevision.create({
    data: {
      id,
      workspaceId: row.workspaceId,
      snippetId: row.id,
      title: row.title,
      doc: row.doc as JsonInput,
      schemaVersion: row.schemaVersion,
      bodyVersion: row.bodyVersion,
      wordCount: row.wordCount,
      reason,
      label,
      createdById: actor.userId,
    },
  });
  return id;
}

async function writeBody(
  tx: Tx,
  actor: Actor,
  row: SnippetRow,
  doc: DocJson,
  clientId: string | null,
  now: Date,
): Promise<SnippetRow> {
  const newest = await tx.snippetRevision.findFirst({
    where: { snippetId: row.id },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (!newest || now.getTime() - newest.createdAt.getTime() >= PERIODIC_SNIPPET_REVISION_MS) {
    await snapshot(tx, actor, row, "periodic");
  }
  const updated = await tx.snippet.update({
    where: { id: row.id },
    data: {
      doc: doc as unknown as JsonInput,
      schemaVersion: SCHEMA_VERSION,
      bodyVersion: row.bodyVersion + 1,
      wordCount: docWordCount(doc),
      lastClientId: clientId,
      lastHash: clientId ? contentHash(doc) : null,
      searchText: snippetSearchText(row.title, row.category, doc),
    },
  });
  await queueSourceIndex(tx, "snippet", row.id, row.workspaceId, ownerOf(row), updated.bodyVersion);
  return updated;
}

/** Saves a snippet's body (same protocol as scene prose, ADR-050/064). */
export async function saveSnippetBody(
  client: Db,
  actor: Actor,
  id: string,
  input: SaveContentRequest,
  context: ServiceContext = {},
): Promise<SaveResultDto> {
  const doc = noteOrThrow(input.doc);
  const hash = contentHash(doc);
  await loadSnippet(client, actor, id, "library.write");
  return client.$transaction(async (tx) => {
    await lockSnippet(tx, id);
    const row = await tx.snippet.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.deletedAt || row.archivedAt) {
      throw conflict("This musing is archived or in the trash.", "archived");
    }
    if (row.bodyVersion !== input.expectedVersion) {
      if (
        row.bodyVersion === input.expectedVersion + 1 &&
        row.lastClientId === input.clientId &&
        row.lastHash === hash
      ) {
        return {
          sceneId: id,
          version: row.bodyVersion,
          wordCount: row.wordCount,
          updatedAt: row.updatedAt.toISOString(),
          replayed: true,
        };
      }
      throw versionConflict(row.bodyVersion);
    }
    const updated = await writeBody(tx, actor, row, doc, input.clientId, context.now ?? new Date());
    return {
      sceneId: id,
      version: updated.bodyVersion,
      wordCount: updated.wordCount,
      updatedAt: updated.updatedAt.toISOString(),
      replayed: false,
    };
  });
}

export async function changeSnippetLifecycle(
  client: Db,
  actor: Actor,
  id: string,
  input: EntryLifecycle,
  context: ServiceContext = {},
): Promise<SnippetDto> {
  const now = context.now ?? new Date();
  const { scope } = await loadSnippet(client, actor, id, "library.write");
  return client.$transaction(async (tx) => {
    await lockSnippet(tx, id);
    const { count } = await tx.snippet.updateMany({
      where: { id, version: input.expectedVersion },
      data: {
        ...(input.action === "archive" ? { archivedAt: now } : {}),
        ...(input.action === "unarchive" ? { archivedAt: null } : {}),
        ...(input.action === "trash" ? { deletedAt: now, pinned: false } : {}),
        ...(input.action === "restore" ? { deletedAt: null } : {}),
        version: { increment: 1 },
      },
    });
    const row = await tx.snippet.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (count !== 1) throw versionConflict(row.version);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: `snippet.${input.action}`,
      objectType: "snippet",
      objectId: id,
      requestId: context.requestId,
      metadata: { version: row.version },
    });
    return dto(row, scope);
  });
}

// ----- History and export (SNP-003) -------------------------------------------------------

export async function listSnippetRevisions(
  client: Db,
  actor: Actor,
  id: string,
): Promise<SnippetRevisionDto[]> {
  await loadSnippet(client, actor, id, "library.read");
  const rows = await client.snippetRevision.findMany({
    where: { snippetId: id },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return rows.map((row) => ({
    id: row.id,
    bodyVersion: row.bodyVersion,
    reason: row.reason,
    label: row.label,
    wordCount: row.wordCount,
    createdAt: row.createdAt.toISOString(),
    title: row.title,
  }));
}

export async function getSnippetRevision(
  client: Db,
  actor: Actor,
  revisionId: string,
): Promise<SnippetRevisionDto & { doc: DocShape }> {
  const row = await client.snippetRevision.findUnique({ where: { id: revisionId } });
  if (!row) throw notFound();
  await loadSnippet(client, actor, row.snippetId, "library.read");
  return {
    id: row.id,
    bodyVersion: row.bodyVersion,
    reason: row.reason,
    label: row.label,
    wordCount: row.wordCount,
    createdAt: row.createdAt.toISOString(),
    title: row.title,
    doc: asDoc(row.doc),
  };
}

export async function createSnippetCheckpoint(
  client: Db,
  actor: Actor,
  id: string,
  label: string,
  context: ServiceContext = {},
): Promise<SnippetRevisionDto> {
  await loadSnippet(client, actor, id, "library.write");
  const revisionId = await client.$transaction(async (tx) => {
    await lockSnippet(tx, id);
    const row = await tx.snippet.findUniqueOrThrow({ where: { id } });
    const created = await snapshot(tx, actor, row, "checkpoint", label);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "snippet.checkpoint",
      objectType: "snippet",
      objectId: id,
      requestId: context.requestId,
      metadata: { revisionId: created },
    });
    return created;
  });
  const revision = (await listSnippetRevisions(client, actor, id)).find((r) => r.id === revisionId);
  if (!revision) throw notFound();
  return revision;
}

/** Restores a revision's title and body as a new version, keeping the current one first. */
export async function restoreSnippetRevision(
  client: Db,
  actor: Actor,
  revisionId: string,
  expectedVersion: number,
  context: ServiceContext = {},
): Promise<SnippetDto> {
  const revision = await client.snippetRevision.findUnique({ where: { id: revisionId } });
  if (!revision) throw notFound();
  const { scope } = await loadSnippet(client, actor, revision.snippetId, "library.write");
  const doc = noteOrThrow(revision.doc);
  return client.$transaction(async (tx) => {
    await lockSnippet(tx, revision.snippetId);
    const row = await tx.snippet.findUnique({ where: { id: revision.snippetId } });
    if (!row) throw notFound();
    if (row.bodyVersion !== expectedVersion) throw versionConflict(row.bodyVersion);
    await snapshot(tx, actor, row, "before_restore");
    // (The "before_restore" revision was just taken, so no periodic one is due: epoch time.)
    const written = await writeBody(
      tx,
      actor,
      { ...row, title: revision.title },
      doc,
      null,
      new Date(0),
    );
    const updated = await tx.snippet.update({
      where: { id: row.id },
      data: { title: revision.title, version: { increment: 1 } },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "snippet.revision_restore",
      objectType: "snippet",
      objectId: row.id,
      requestId: context.requestId,
      metadata: { revisionId, version: written.bodyVersion },
    });
    return dto(updated, scope);
  });
}

export async function exportSnippet(
  client: Db,
  actor: Actor,
  id: string,
  format: "markdown" | "text",
  context: ServiceContext = {},
): Promise<{ fileName: string; body: string; mime: string }> {
  const { row } = await loadSnippet(client, actor, id, "library.read");
  const doc = asDoc(row.doc);
  const body =
    format === "markdown"
      ? `# ${row.title}\n\n${docToMarkdown(doc)}\n`
      : `${row.title.toUpperCase()}\n\n${docToText(doc)}\n`;
  const safe =
    row.title
      .replace(/[^\p{L}\p{N} _-]+/gu, "")
      .trim()
      .slice(0, 80) || "snippet";
  await client.$transaction((tx) =>
    recordAudit(tx, {
      actorId: actor.userId,
      action: "snippet.export",
      objectType: "snippet",
      objectId: id,
      requestId: context.requestId,
      metadata: { format },
    }),
  );
  return {
    fileName: `${safe}.${format === "markdown" ? "md" : "txt"}`,
    body,
    mime: format === "markdown" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
  };
}
