import "server-only";
import type { Crop } from "@/shared/schemas/library.ts";
import type { Prisma, RevisionReason } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import {
  isVisibleFrom,
  lockCodex,
  lockEntry,
  novelContext,
  ownerAccess,
  ownerFor,
  rulesChanged,
  visibleFrom,
  type JsonInput,
  type OwnerScope,
} from "@/server/services/codex/common.ts";
import { queueSourceIndex } from "@/server/services/codex/mention-index.ts";
import { assetUrl, conflict, iso } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import { normalizeTerm } from "@/shared/codex/mentions.ts";
import { checkNote, EMPTY_DOC, type DocJson } from "@/shared/editor/schema.ts";
import {
  FIELD_VALUE_SCHEMAS,
  type ChoiceOption,
  type CodexType,
  type DocShape,
  type EntryCreate,
  type EntryDto,
  type EntryLifecycle,
  type EntryLink,
  type EntryListQuery,
  type EntryRevisionDto,
  type EntrySummaryDto,
  type EntryUpdate,
  type ScopeDto,
} from "@/shared/schemas/codex.ts";
import { docWordCount, proseText } from "@/shared/text/word-count.ts";

// Codex entries (CDX-001…003, 016…020, ADR-057, ADR-064, ADR-065).

export const PERIODIC_ENTRY_REVISION_MS = 10 * 60 * 1000;

export const ENTRY_INCLUDE = {
  aliases: { select: { value: true, isExclusion: true }, orderBy: { createdAt: "asc" } },
  tags: { select: { tagId: true } },
  fieldValues: { select: { fieldId: true, value: true } },
  thumbnail: { select: { id: true, crop: true, altText: true } },
} as const satisfies Prisma.CodexEntryInclude;

export type EntryRow = Prisma.CodexEntryGetPayload<{ include: typeof ENTRY_INCLUDE }>;

const asDoc = (value: unknown): DocShape =>
  typeof value === "object" && value !== null && (value as { type?: unknown }).type === "doc"
    ? (value as DocShape)
    : EMPTY_DOC;

export function ownerOf(row: { novelId: string | null; seriesId: string | null }): OwnerScope {
  return { novelId: row.novelId, seriesId: row.seriesId };
}

export function summaryDto(row: EntryRow, scope: ScopeDto): EntrySummaryDto {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    category: row.category,
    scope,
    color: row.color,
    thumbnail: row.thumbnail ? assetUrl(row.thumbnail.id, "thumb") : null,
    aliases: row.aliases.filter((a) => !a.isExclusion).map((a) => a.value),
    tagIds: row.tags.map((t) => t.tagId).sort(),
    aiVisibility: row.aiVisibility,
    wordCount: row.wordCount,
    version: row.version,
    archivedAt: iso(row.archivedAt),
    deletedAt: iso(row.deletedAt),
  };
}

export function entryDto(row: EntryRow, scope: ScopeDto): EntryDto {
  return {
    ...summaryDto(row, scope),
    description: asDoc(row.description),
    research: asDoc(row.research),
    links: Array.isArray(row.links) ? (row.links as unknown as EntryLink[]) : [],
    exclusions: row.aliases.filter((a) => a.isExclusion).map((a) => a.value),
    trackingEnabled: row.trackingEnabled,
    caseSensitive: row.caseSensitive,
    pluralize: row.pluralize,
    trackIn: row.trackIn,
    fields: Object.fromEntries(row.fieldValues.map((v) => [v.fieldId, v.value])),
    thumbnailAssetId: row.thumbnailAssetId,
    thumbnailCrop: row.thumbnail?.crop ? (row.thumbnail.crop as unknown as Crop) : null,
    thumbnailAlt: row.thumbnail?.altText ?? "",
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function entrySearchText(
  name: string,
  category: string,
  aliases: string[],
  description: unknown,
) {
  return [name, category, ...aliases, proseText(description, { purpose: "words" })]
    .join(" ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .slice(0, 20000);
}

function invalid(path: string, message: string): ApiError {
  return new ApiError("invalid_request", message, { details: { issues: [{ path, message }] } });
}

function noteOrThrow(doc: unknown, path: string): DocJson {
  const checked = checkNote(doc);
  if (!checked.ok) {
    throw new ApiError("invalid_request", "This text could not be saved.", {
      details: {
        reason: "invalid_document",
        problem: checked.reason,
        issues: [{ path, message: checked.reason }],
      },
    });
  }
  return checked.doc;
}

// ----- Loading ----------------------------------------------------------------------------

export async function loadEntry(
  client: Db | Tx,
  actor: Actor,
  id: string,
  action: "library.read" | "library.write",
): Promise<{ row: EntryRow; scope: ScopeDto }> {
  const row = await client.codexEntry.findUnique({ where: { id }, include: ENTRY_INCLUDE });
  if (!row) throw notFound();
  const scope = await ownerAccess(client, actor, row.workspaceId, ownerOf(row), action);
  return { row, scope };
}

export async function getEntry(client: Db, actor: Actor, id: string): Promise<EntryDto> {
  const { row, scope } = await loadEntry(client, actor, id, "library.read");
  return entryDto(row, scope);
}

function scopeOf(
  novel: { id: string; title: string; seriesId: string | null; seriesTitle: string | null },
  owner: OwnerScope,
): ScopeDto {
  return owner.novelId
    ? { kind: "novel", id: owner.novelId, title: novel.title }
    : { kind: "series", id: owner.seriesId ?? "", title: novel.seriesTitle ?? "" };
}

/** Entries visible from a novel (its own and its series'), for the sidebar (CDX-017/020). */
export async function listEntries(
  client: Db,
  actor: Actor,
  novelId: string,
  query: EntryListQuery,
): Promise<EntrySummaryDto[]> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const where: Prisma.CodexEntryWhereInput = {
    ...visibleFrom(novel),
    ...(query.show === "trash"
      ? { deletedAt: { not: null } }
      : query.show === "archived"
        ? { deletedAt: null, archivedAt: { not: null } }
        : { deletedAt: null, archivedAt: null }),
    ...(query.type ? { type: query.type } : {}),
    ...(query.tagId ? { tags: { some: { tagId: query.tagId } } } : {}),
    ...(query.q ? { searchText: { contains: query.q.toLowerCase() } } : {}),
  };
  const rows = await client.codexEntry.findMany({
    where,
    include: ENTRY_INCLUDE,
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 2000,
  });
  return rows.map((row) => summaryDto(row, scopeOf(novel, ownerOf(row))));
}

// ----- Validation of related ids ------------------------------------------------------------

/** Fields an entry may hold: its scope's, and for a novel entry also its series' (ADR-058). */
export async function fieldsFor(
  tx: Tx,
  row: { novelId: string | null; seriesId: string | null; type: CodexType },
) {
  const scopes: OwnerScope[] = [];
  if (row.novelId) {
    scopes.push({ novelId: row.novelId, seriesId: null });
    const novel = await tx.novel.findUnique({
      where: { id: row.novelId },
      select: { seriesId: true },
    });
    if (novel?.seriesId) scopes.push({ novelId: null, seriesId: novel.seriesId });
  } else {
    scopes.push({ novelId: null, seriesId: row.seriesId });
  }
  const fields = await tx.codexFieldDefinition.findMany({
    where: { OR: scopes, archivedAt: null },
  });
  return new Map(
    fields
      .filter((field) => field.appliesTo.length === 0 || field.appliesTo.includes(row.type))
      .map((field) => [field.id, field]),
  );
}

/**
 * Whether `target` may be linked from an entry with owner `from` (relations, entry fields,
 * ADR-059): a novel entry sees its novel and its series; a series entry only its series.
 */
export async function canLink(tx: Db | Tx, from: OwnerScope, target: OwnerScope): Promise<boolean> {
  if (from.seriesId) return target.seriesId === from.seriesId;
  if (target.novelId) return target.novelId === from.novelId;
  const novel = await tx.novel.findUnique({
    where: { id: from.novelId ?? "" },
    select: { seriesId: true },
  });
  return novel?.seriesId !== null && novel?.seriesId === target.seriesId;
}

/** Validates one field value against its definition (CDX-004). Returns the value to store. */
export async function validateFieldValue(
  tx: Tx,
  field: { kind: string; options: unknown },
  value: unknown,
  entry: { id: string; workspaceId: string; novelId: string | null; seriesId: string | null },
  path: string,
): Promise<JsonInput> {
  switch (field.kind) {
    case "text": {
      const parsed = FIELD_VALUE_SCHEMAS.text.safeParse(value);
      if (!parsed.success) throw invalid(path, "Use up to 500 characters of text.");
      return parsed.data;
    }
    case "rich_text":
      return noteOrThrow(value, path) as unknown as JsonInput;
    case "choice": {
      const options = Array.isArray(field.options) ? (field.options as ChoiceOption[]) : [];
      if (typeof value !== "string" || !options.some((option) => option.id === value)) {
        throw invalid(path, "Choose one of the field's options.");
      }
      return value;
    }
    case "entry_ref": {
      const parsed = FIELD_VALUE_SCHEMAS.entry_ref.safeParse(value);
      if (!parsed.success || parsed.data === entry.id)
        throw invalid(path, "Choose another Codex entry.");
      const target = await tx.codexEntry.findUnique({
        where: { id: parsed.data },
        select: { workspaceId: true, novelId: true, seriesId: true, deletedAt: true },
      });
      if (
        !target ||
        target.deletedAt ||
        target.workspaceId !== entry.workspaceId ||
        !(await canLink(tx, ownerOf(entry), ownerOf(target)))
      ) {
        throw invalid(path, "That entry can't be linked from here.");
      }
      return parsed.data;
    }
    default:
      throw invalid(path, "Unknown field kind.");
  }
}

function normalizedList(values: string[], fold = true): { value: string; normalized: string }[] {
  const seen = new Set<string>();
  const out: { value: string; normalized: string }[] = [];
  for (const value of values) {
    const normalized = normalizeTerm(value, fold);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({ value: value.trim(), normalized });
  }
  return out;
}

async function writeAliases(
  tx: Tx,
  entry: { id: string; workspaceId: string },
  aliases: string[] | undefined,
  exclusions: string[] | undefined,
): Promise<void> {
  const write = async (values: string[], isExclusion: boolean) => {
    await tx.codexAlias.deleteMany({ where: { entryId: entry.id, isExclusion } });
    const rows = normalizedList(values);
    if (rows.length === 0) return;
    await tx.codexAlias.createMany({
      data: rows.map((row) => ({
        id: newId(),
        workspaceId: entry.workspaceId,
        entryId: entry.id,
        value: row.value,
        normalized: row.normalized,
        isExclusion,
      })),
    });
  };
  if (aliases) await write(aliases, false);
  if (exclusions) await write(exclusions, true);
}

// ----- Revisions -------------------------------------------------------------------------------

export async function snapshotEntry(
  tx: Tx,
  actor: Actor,
  entryId: string,
  reason: RevisionReason,
  label = "",
): Promise<string> {
  const row = await tx.codexEntry.findUnique({ where: { id: entryId }, include: ENTRY_INCLUDE });
  if (!row) throw notFound();
  const id = newId();
  const dto = entryDto(row, {
    kind: row.novelId ? "novel" : "series",
    id: row.novelId ?? row.seriesId ?? "",
    title: "",
  });
  await tx.codexEntryRevision.create({
    data: {
      id,
      workspaceId: row.workspaceId,
      entryId,
      snapshot: dto as unknown as JsonInput,
      entryVersion: row.version,
      reason,
      label,
      createdById: actor.userId,
    },
  });
  return id;
}

async function periodicDue(tx: Tx, entryId: string, now: Date): Promise<boolean> {
  const last = await tx.codexEntryRevision.findFirst({
    where: { entryId },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return !last || now.getTime() - last.createdAt.getTime() >= PERIODIC_ENTRY_REVISION_MS;
}

// ----- Create / update ----------------------------------------------------------------------------

export async function createEntry(
  client: Db,
  actor: Actor,
  novelId: string,
  input: EntryCreate,
  context: ServiceContext = {},
): Promise<EntryDto> {
  return client.$transaction(async (tx) => {
    const novel = await novelContext(tx, actor, novelId, "library.write");
    const owner = ownerFor(novel, input.scope);
    await lockCodex(tx, owner);
    const id = await insertEntry(tx, actor, novel, owner, input, EMPTY_DOC, context);
    const row = await tx.codexEntry.findUniqueOrThrow({ where: { id }, include: ENTRY_INCLUDE });
    return entryDto(row, scopeOf(novel, owner));
  });
}

/**
 * Inserts one entry inside the caller's transaction (the Codex lock is the caller's). Used by
 * createEntry and by extraction, which creates a whole batch in one transaction (EXT-004).
 */
export async function insertEntry(
  tx: Tx,
  actor: Actor,
  novel: { workspaceId: string },
  owner: OwnerScope,
  input: Omit<EntryCreate, "scope">,
  description: DocJson,
  context: ServiceContext,
): Promise<string> {
  const id = newId();
  const aliases = input.aliases ?? [];
  const category = input.category ?? "";
  await tx.codexEntry.create({
    data: {
      id,
      workspaceId: novel.workspaceId,
      novelId: owner.novelId,
      seriesId: owner.seriesId,
      type: input.type,
      name: input.name,
      category,
      description: description as unknown as JsonInput,
      research: EMPTY_DOC as unknown as JsonInput,
      searchText: entrySearchText(input.name, category, aliases, description),
      wordCount: docWordCount(description),
    },
  });
  await writeAliases(tx, { id, workspaceId: novel.workspaceId }, aliases, undefined);
  await rulesChanged(tx, novel.workspaceId, owner);
  await queueSourceIndex(tx, "entry", id, novel.workspaceId, owner, 1);
  await recordAudit(tx, {
    actorId: actor.userId,
    action: "codex.create",
    objectType: "codex_entry",
    objectId: id,
    requestId: context.requestId,
    metadata: { novelId: owner.novelId, seriesId: owner.seriesId, type: input.type },
  });
  return id;
}

/** Fields whose change alters what matches this entry (ADR-061). */
const MATCHING_KEYS = [
  "name",
  "aliases",
  "exclusions",
  "trackingEnabled",
  "caseSensitive",
  "pluralize",
  "trackIn",
] as const;

export async function updateEntry(
  client: Db,
  actor: Actor,
  id: string,
  input: EntryUpdate,
  context: ServiceContext = {},
): Promise<EntryDto> {
  const now = context.now ?? new Date();
  const { scope } = await loadEntry(client, actor, id, "library.write");
  return client.$transaction(async (tx) => {
    await lockEntry(tx, id);
    const row = await tx.codexEntry.findUnique({ where: { id }, include: ENTRY_INCLUDE });
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    if (row.deletedAt) throw conflict("This entry is in the trash. Restore it first.", "in_trash");
    if (await periodicDue(tx, id, now)) await snapshotEntry(tx, actor, id, "periodic");

    const owner = ownerOf(row);
    const data: Prisma.CodexEntryUpdateInput = { version: { increment: 1 } };
    if (input.name !== undefined) data.name = input.name;
    if (input.type !== undefined) data.type = input.type;
    if (input.category !== undefined) data.category = input.category;
    if (input.color !== undefined) data.color = input.color;
    if (input.aiVisibility !== undefined) data.aiVisibility = input.aiVisibility;
    if (input.trackingEnabled !== undefined) data.trackingEnabled = input.trackingEnabled;
    if (input.caseSensitive !== undefined) data.caseSensitive = input.caseSensitive;
    if (input.pluralize !== undefined) data.pluralize = input.pluralize;
    if (input.trackIn !== undefined) data.trackIn = input.trackIn;
    if (input.links !== undefined) data.links = input.links;
    let description: unknown = row.description;
    if (input.description !== undefined) {
      description = noteOrThrow(input.description, "description");
      data.description = description as JsonInput;
      data.wordCount = docWordCount(description);
    }
    if (input.research !== undefined) {
      data.research = noteOrThrow(input.research, "research") as unknown as JsonInput;
    }
    if (input.tagIds !== undefined) {
      const tags = await tx.codexTag.count({
        where: { id: { in: input.tagIds }, workspaceId: row.workspaceId },
      });
      if (tags !== input.tagIds.length) throw invalid("tagIds", "A tag no longer exists.");
      await tx.codexEntryTag.deleteMany({ where: { entryId: id } });
      if (input.tagIds.length > 0) {
        await tx.codexEntryTag.createMany({
          data: input.tagIds.map((tagId) => ({ entryId: id, tagId, workspaceId: row.workspaceId })),
        });
      }
    }
    if (input.fields !== undefined) {
      const fields = await fieldsFor(tx, {
        novelId: row.novelId,
        seriesId: row.seriesId,
        type: input.type ?? row.type,
      });
      for (const [fieldId, value] of Object.entries(input.fields)) {
        const field = fields.get(fieldId);
        if (!field)
          throw invalid(`fields.${fieldId}`, "This field isn't available for this entry.");
        if (value === null) {
          await tx.codexFieldValue.deleteMany({ where: { entryId: id, fieldId } });
          continue;
        }
        const stored = await validateFieldValue(tx, field, value, row, `fields.${fieldId}`);
        await tx.codexFieldValue.upsert({
          where: { entryId_fieldId: { entryId: id, fieldId } },
          create: { entryId: id, fieldId, workspaceId: row.workspaceId, value: stored },
          update: { value: stored },
        });
      }
    }
    if (input.thumbnailAssetId !== undefined) {
      if (input.thumbnailAssetId !== null) {
        const asset = await tx.asset.findUnique({ where: { id: input.thumbnailAssetId } });
        if (
          !asset ||
          asset.workspaceId !== row.workspaceId ||
          asset.kind !== "codex_thumbnail" ||
          asset.status !== "ready"
        ) {
          throw invalid("thumbnailAssetId", "Upload the picture again.");
        }
      }
      data.thumbnail = input.thumbnailAssetId
        ? { connect: { id: input.thumbnailAssetId } }
        : { disconnect: true };
      if (row.thumbnailAssetId && row.thumbnailAssetId !== input.thumbnailAssetId) {
        await orphanAsset(tx, row.thumbnailAssetId, now);
      }
    }
    await writeAliases(tx, row, input.aliases, input.exclusions);
    const aliases = input.aliases ?? row.aliases.filter((a) => !a.isExclusion).map((a) => a.value);
    data.searchText = entrySearchText(
      input.name ?? row.name,
      input.category ?? row.category,
      aliases,
      description,
    );
    const updated = await tx.codexEntry.update({ where: { id }, data, include: ENTRY_INCLUDE });

    if (MATCHING_KEYS.some((key) => input[key] !== undefined)) {
      await lockCodex(tx, owner);
      await rulesChanged(tx, row.workspaceId, owner);
    }
    await queueSourceIndex(tx, "entry", id, row.workspaceId, owner, updated.version);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.update",
      objectType: "codex_entry",
      objectId: id,
      requestId: context.requestId,
      metadata: { novelId: owner.novelId, seriesId: owner.seriesId, version: updated.version },
    });
    return entryDto(updated, scope);
  });
}

export async function changeEntryLifecycle(
  client: Db,
  actor: Actor,
  id: string,
  input: EntryLifecycle,
  context: ServiceContext = {},
): Promise<EntryDto> {
  const now = context.now ?? new Date();
  const { scope } = await loadEntry(client, actor, id, "library.write");
  return client.$transaction(async (tx) => {
    await lockEntry(tx, id);
    const row = await tx.codexEntry.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    const data: Prisma.CodexEntryUpdateInput = { version: { increment: 1 } };
    if (input.action === "archive") data.archivedAt = now;
    if (input.action === "unarchive") data.archivedAt = null;
    if (input.action === "trash") data.deletedAt = now;
    if (input.action === "restore") data.deletedAt = null;
    const updated = await tx.codexEntry.update({ where: { id }, data, include: ENTRY_INCLUDE });
    const owner = ownerOf(row);
    await lockCodex(tx, owner);
    await rulesChanged(tx, row.workspaceId, owner);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: `codex.${input.action}`,
      objectType: "codex_entry",
      objectId: id,
      requestId: context.requestId,
      metadata: { novelId: owner.novelId, seriesId: owner.seriesId },
    });
    return entryDto(updated, scope);
  });
}

// ----- History (CDX-018) ------------------------------------------------------------------------

export async function listEntryRevisions(
  client: Db,
  actor: Actor,
  id: string,
): Promise<EntryRevisionDto[]> {
  await loadEntry(client, actor, id, "library.read");
  const rows = await client.codexEntryRevision.findMany({
    where: { entryId: id },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return rows.map((row) => ({
    id: row.id,
    entryVersion: row.entryVersion,
    reason: row.reason,
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    name:
      typeof (row.snapshot as { name?: unknown }).name === "string"
        ? (row.snapshot as { name: string }).name
        : "",
  }));
}

export async function getEntryRevision(
  client: Db,
  actor: Actor,
  revisionId: string,
): Promise<EntryRevisionDto & { snapshot: EntryDto }> {
  const row = await client.codexEntryRevision.findUnique({ where: { id: revisionId } });
  if (!row) throw notFound();
  await loadEntry(client, actor, row.entryId, "library.read");
  const snapshotDto = row.snapshot as unknown as EntryDto;
  return {
    id: row.id,
    entryVersion: row.entryVersion,
    reason: row.reason,
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    name: snapshotDto.name,
    snapshot: snapshotDto,
  };
}

export async function createEntryCheckpoint(
  client: Db,
  actor: Actor,
  id: string,
  label: string,
  context: ServiceContext = {},
): Promise<EntryRevisionDto> {
  await loadEntry(client, actor, id, "library.write");
  const revisionId = await client.$transaction(async (tx) => {
    await lockEntry(tx, id);
    const revision = await snapshotEntry(tx, actor, id, "checkpoint", label);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.checkpoint",
      objectType: "codex_entry",
      objectId: id,
      requestId: context.requestId,
      metadata: { revisionId: revision },
    });
    return revision;
  });
  const [created] = (await listEntryRevisions(client, actor, id)).filter(
    (r) => r.id === revisionId,
  );
  if (!created) throw notFound();
  return created;
}

/** Restores a revision as a new version, keeping the current state as a revision first. */
export async function restoreEntryRevision(
  client: Db,
  actor: Actor,
  revisionId: string,
  expectedVersion: number,
  context: ServiceContext = {},
): Promise<EntryDto> {
  const revision = await client.codexEntryRevision.findUnique({ where: { id: revisionId } });
  if (!revision) throw notFound();
  const { scope } = await loadEntry(client, actor, revision.entryId, "library.write");
  const saved = revision.snapshot as unknown as EntryDto;
  const id = revision.entryId;
  return client.$transaction(async (tx) => {
    await lockEntry(tx, id);
    const row = await tx.codexEntry.findUnique({ where: { id }, include: ENTRY_INCLUDE });
    if (!row) throw notFound();
    if (row.version !== expectedVersion) throw versionConflict(row.version);
    await snapshotEntry(tx, actor, id, "before_restore");
    const description = noteOrThrow(saved.description, "description");
    const research = noteOrThrow(saved.research, "research");
    await writeAliases(tx, row, saved.aliases, saved.exclusions);
    // Tags and field values come back where their tag or field still exists.
    const tags = await tx.codexTag.findMany({
      where: { id: { in: saved.tagIds }, workspaceId: row.workspaceId },
      select: { id: true },
    });
    await tx.codexEntryTag.deleteMany({ where: { entryId: id } });
    if (tags.length > 0) {
      await tx.codexEntryTag.createMany({
        data: tags.map((tag) => ({ entryId: id, tagId: tag.id, workspaceId: row.workspaceId })),
      });
    }
    const fields = await fieldsFor(tx, {
      novelId: row.novelId,
      seriesId: row.seriesId,
      type: saved.type,
    });
    await tx.codexFieldValue.deleteMany({ where: { entryId: id } });
    for (const [fieldId, value] of Object.entries(saved.fields)) {
      const field = fields.get(fieldId);
      if (!field) continue;
      try {
        const stored = await validateFieldValue(tx, field, value, row, `fields.${fieldId}`);
        await tx.codexFieldValue.create({
          data: { entryId: id, fieldId, workspaceId: row.workspaceId, value: stored },
        });
      } catch {
        // A value that no longer fits its field (e.g. a removed option) is left out.
      }
    }
    const updated = await tx.codexEntry.update({
      where: { id },
      data: {
        name: saved.name,
        type: saved.type,
        category: saved.category,
        color: saved.color,
        description: description as unknown as JsonInput,
        research: research as unknown as JsonInput,
        links: saved.links,
        aiVisibility: saved.aiVisibility,
        trackingEnabled: saved.trackingEnabled,
        caseSensitive: saved.caseSensitive,
        pluralize: saved.pluralize,
        trackIn: saved.trackIn,
        wordCount: docWordCount(description),
        searchText: entrySearchText(saved.name, saved.category, saved.aliases, description),
        version: { increment: 1 },
      },
      include: ENTRY_INCLUDE,
    });
    const owner = ownerOf(row);
    await lockCodex(tx, owner);
    await rulesChanged(tx, row.workspaceId, owner);
    await queueSourceIndex(tx, "entry", id, row.workspaceId, owner, updated.version);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.revision_restore",
      objectType: "codex_entry",
      objectId: id,
      requestId: context.requestId,
      metadata: { revisionId, version: updated.version },
    });
    return entryDto(updated, scope);
  });
}

export { isVisibleFrom };
