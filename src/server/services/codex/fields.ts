import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  lockCodex,
  novelContext,
  ownerAccess,
  ownerFor,
  visibleFrom,
  type JsonInput,
  type OwnerScope,
} from "@/server/services/codex/common.ts";
import { snapshotEntry } from "@/server/services/codex/entries.ts";
import { conflict, iso, workspaceOf } from "@/server/services/library/common.ts";
import { rankBetween } from "@/server/services/library/ranks.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import { EMPTY_DOC } from "@/shared/editor/schema.ts";
import type {
  ChoiceOption,
  FieldCreate,
  FieldDto,
  FieldImpactDto,
  FieldKind,
  FieldUpdate,
  ScopeDto,
  TagCreate,
  TagDto,
  TagUpdate,
} from "@/shared/schemas/codex.ts";
import { proseText } from "@/shared/text/word-count.ts";

// Tags (workspace-wide, ADR-057) and custom field definitions (ADR-058, CDX-004/005).

// ----- Tags ---------------------------------------------------------------------------------

const tagExists = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const duplicateTag = () => conflict("There is already a tag with that name.", "tag_exists");

export async function listTags(client: Db, actor: Actor): Promise<TagDto[]> {
  const workspaceId = workspaceOf(actor);
  const tags = await client.codexTag.findMany({ where: { workspaceId }, orderBy: { name: "asc" } });
  return tags.map((tag) => ({
    id: tag.id,
    name: tag.name,
    color: tag.color,
    version: tag.version,
  }));
}

function assertWrite(actor: Actor): string {
  const workspaceId = workspaceOf(actor);
  if (actor.workspace?.role === "viewer") throw notFound();
  return workspaceId;
}

export async function createTag(
  client: Db,
  actor: Actor,
  input: TagCreate,
  context: ServiceContext = {},
): Promise<TagDto> {
  const workspaceId = assertWrite(actor);
  const id = newId();
  try {
    return await client.$transaction(async (tx) => {
      const tag = await tx.codexTag.create({
        data: { id, workspaceId, name: input.name, color: input.color },
      });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "codex.tag_create",
        objectType: "codex_tag",
        objectId: id,
        requestId: context.requestId,
        metadata: { color: tag.color },
      });
      return { id, name: tag.name, color: tag.color, version: tag.version };
    });
  } catch (error) {
    if (tagExists(error)) throw duplicateTag();
    throw error;
  }
}

export async function updateTag(
  client: Db,
  actor: Actor,
  id: string,
  input: TagUpdate,
  context: ServiceContext = {},
): Promise<TagDto> {
  const workspaceId = assertWrite(actor);
  try {
    return await client.$transaction(async (tx) => {
      const current = await tx.codexTag.findFirst({ where: { id, workspaceId } });
      if (!current) throw notFound();
      const { count } = await tx.codexTag.updateMany({
        where: { id, workspaceId, version: input.expectedVersion },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
          version: { increment: 1 },
        },
      });
      if (count !== 1) throw versionConflict(current.version);
      const tag = await tx.codexTag.findUniqueOrThrow({ where: { id } });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "codex.tag_update",
        objectType: "codex_tag",
        objectId: id,
        requestId: context.requestId,
        metadata: { color: tag.color },
      });
      return { id, name: tag.name, color: tag.color, version: tag.version };
    });
  } catch (error) {
    if (tagExists(error)) throw duplicateTag();
    throw error;
  }
}

/** Removes a tag from every entry (the UI confirms first). */
export async function deleteTag(
  client: Db,
  actor: Actor,
  id: string,
  expectedVersion: number,
  context: ServiceContext = {},
): Promise<void> {
  const workspaceId = assertWrite(actor);
  await client.$transaction(async (tx) => {
    const current = await tx.codexTag.findFirst({ where: { id, workspaceId } });
    if (!current) throw notFound();
    const entries = await tx.codexEntryTag.count({ where: { tagId: id } });
    const { count } = await tx.codexTag.deleteMany({
      where: { id, workspaceId, version: expectedVersion },
    });
    if (count !== 1) throw versionConflict(current.version);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.tag_delete",
      objectType: "codex_tag",
      objectId: id,
      requestId: context.requestId,
      metadata: { entries },
    });
  });
}

// ----- Field definitions ----------------------------------------------------------------------

type FieldRow = Prisma.CodexFieldDefinitionGetPayload<{
  include: { _count: { select: { values: true } } };
}>;

function fieldDto(row: FieldRow, scope: ScopeDto): FieldDto {
  return {
    id: row.id,
    scope,
    label: row.label,
    kind: row.kind,
    options: Array.isArray(row.options) ? (row.options as unknown as ChoiceOption[]) : [],
    appliesTo: row.appliesTo,
    aiVisible: row.aiVisible,
    version: row.version,
    archivedAt: iso(row.archivedAt),
    valueCount: row._count.values,
  };
}

const ownerOf = (row: { novelId: string | null; seriesId: string | null }): OwnerScope => ({
  novelId: row.novelId,
  seriesId: row.seriesId,
});

/** Fields visible from a novel, its own then its series', in their order. */
export async function listFields(client: Db, actor: Actor, novelId: string): Promise<FieldDto[]> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const rows = await client.codexFieldDefinition.findMany({
    where: visibleFrom(novel),
    include: { _count: { select: { values: true } } },
    orderBy: [{ rank: "asc" }, { id: "asc" }],
  });
  const scope = (row: FieldRow): ScopeDto =>
    row.novelId
      ? { kind: "novel", id: novel.id, title: novel.title }
      : { kind: "series", id: novel.seriesId ?? "", title: novel.seriesTitle ?? "" };
  return rows
    .map((row) => fieldDto(row, scope(row)))
    .sort((a, b) => (a.scope.kind === b.scope.kind ? 0 : a.scope.kind === "series" ? 1 : -1));
}

function checkOptions(kind: FieldKind, options: ChoiceOption[] | undefined): ChoiceOption[] {
  if (kind !== "choice") return [];
  if (!options || options.length === 0) {
    throw new ApiError("invalid_request", "A choice field needs at least one option.", {
      details: { issues: [{ path: "options", message: "Add at least one option." }] },
    });
  }
  return options;
}

export async function createField(
  client: Db,
  actor: Actor,
  novelId: string,
  input: FieldCreate,
  context: ServiceContext = {},
): Promise<FieldDto> {
  const id = newId();
  return client.$transaction(async (tx) => {
    const novel = await novelContext(tx, actor, novelId, "library.write");
    const owner = ownerFor(novel, input.scope);
    await lockCodex(tx, owner);
    const last = await tx.codexFieldDefinition.findFirst({
      where: { novelId: owner.novelId, seriesId: owner.seriesId },
      orderBy: { rank: "desc" },
      select: { rank: true },
    });
    const row = await tx.codexFieldDefinition.create({
      data: {
        id,
        workspaceId: novel.workspaceId,
        novelId: owner.novelId,
        seriesId: owner.seriesId,
        label: input.label,
        kind: input.kind,
        options: checkOptions(input.kind, input.options),
        appliesTo: input.appliesTo ?? [],
        aiVisible: input.aiVisible ?? true,
        rank: rankBetween(last?.rank ?? null, null),
      },
      include: { _count: { select: { values: true } } },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.field_create",
      objectType: "codex_field",
      objectId: id,
      requestId: context.requestId,
      metadata: { novelId: owner.novelId, seriesId: owner.seriesId, kind: input.kind },
    });
    return fieldDto(
      row,
      owner.novelId
        ? { kind: "novel", id: novel.id, title: novel.title }
        : { kind: "series", id: novel.seriesId ?? "", title: novel.seriesTitle ?? "" },
    );
  });
}

async function loadField(
  client: Db | Tx,
  actor: Actor,
  id: string,
  action: "library.read" | "library.write",
) {
  const row = await client.codexFieldDefinition.findUnique({
    where: { id },
    include: { _count: { select: { values: true } } },
  });
  if (!row) throw notFound();
  const scope = await ownerAccess(client, actor, row.workspaceId, ownerOf(row), action);
  return { row, scope };
}

/** Converts a stored value to another kind, or returns undefined when it can't be kept. */
function convertValue(
  value: unknown,
  from: FieldKind,
  to: FieldKind,
  options: ChoiceOption[],
): unknown {
  if (from === to) return value;
  if (from === "text" && to === "rich_text" && typeof value === "string") {
    return value
      ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: value }] }] }
      : EMPTY_DOC;
  }
  if (from === "rich_text" && to === "text") {
    const text = proseText(value, { purpose: "words" }).replace(/\s+/g, " ").trim();
    return text ? text.slice(0, 500) : undefined;
  }
  if (from === "choice" && to === "text" && typeof value === "string") {
    return options.find((option) => option.id === value)?.label;
  }
  return undefined;
}

/** What a kind change, option removal or deletion would do to stored values (ADR-058). */
export async function fieldImpact(
  client: Db,
  actor: Actor,
  id: string,
  change: { kind?: FieldKind | undefined; options?: ChoiceOption[] | undefined; delete?: boolean },
): Promise<FieldImpactDto> {
  const { row } = await loadField(client, actor, id, "library.read");
  return computeImpact(client, row, change);
}

async function computeImpact(
  client: Db | Tx,
  row: FieldRow,
  change: { kind?: FieldKind | undefined; options?: ChoiceOption[] | undefined; delete?: boolean },
): Promise<FieldImpactDto & { cleared: number; affected: string[] }> {
  const values = await client.codexFieldValue.findMany({ where: { fieldId: row.id } });
  const progressions = await client.codexProgression.count({
    where: { fieldId: row.id, archivedAt: null },
  });
  const options = Array.isArray(row.options) ? (row.options as unknown as ChoiceOption[]) : [];
  let converted = 0;
  let cleared = 0;
  const affected: string[] = [];
  for (const value of values) {
    if (change.delete) {
      cleared++;
      affected.push(value.entryId);
      continue;
    }
    if (change.kind && change.kind !== row.kind) {
      const next = convertValue(value.value, row.kind, change.kind, options);
      if (next === undefined) cleared++;
      else converted++;
      affected.push(value.entryId);
      continue;
    }
    if (
      row.kind === "choice" &&
      change.options &&
      !change.options.some((option) => option.id === value.value)
    ) {
      cleared++;
      affected.push(value.entryId);
    }
  }
  return { values: values.length, converted, cleared, progressions, affected };
}

export async function updateField(
  client: Db,
  actor: Actor,
  id: string,
  input: FieldUpdate,
  context: ServiceContext = {},
): Promise<FieldDto> {
  const { scope } = await loadField(client, actor, id, "library.write");
  return client.$transaction(async (tx) => {
    const row = await tx.codexFieldDefinition.findUnique({
      where: { id },
      include: { _count: { select: { values: true } } },
    });
    if (!row) throw notFound();
    const owner = ownerOf(row);
    await lockCodex(tx, owner);
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    const kind = input.kind ?? row.kind;
    const options =
      input.options ??
      (Array.isArray(row.options) ? (row.options as unknown as ChoiceOption[]) : []);
    if (input.options !== undefined || input.kind !== undefined) checkOptions(kind, options);

    // Changes that touch stored values need confirmation and keep a revision of each entry.
    const impact = await computeImpact(tx, row, { kind: input.kind, options: input.options });
    if (
      impact.affected.length > 0 ||
      (input.kind && input.kind !== row.kind && impact.progressions > 0)
    ) {
      if (input.confirm !== true) {
        throw conflict("This change affects values already stored.", "confirm_required", {
          impact: {
            values: impact.values,
            converted: impact.converted,
            cleared: impact.cleared,
            progressions: impact.progressions,
          },
        });
      }
      for (const entryId of new Set(impact.affected))
        await snapshotEntry(
          tx,
          actor,
          entryId,
          "before_destructive",
          `Before changing the field “${row.label}”`,
        );
      const oldOptions = Array.isArray(row.options)
        ? (row.options as unknown as ChoiceOption[])
        : [];
      const values = await tx.codexFieldValue.findMany({ where: { fieldId: id } });
      for (const value of values) {
        let next: unknown = value.value;
        if (input.kind && input.kind !== row.kind)
          next = convertValue(value.value, row.kind, input.kind, oldOptions);
        else if (kind === "choice" && !options.some((option) => option.id === value.value))
          next = undefined;
        if (next === undefined) {
          await tx.codexFieldValue.delete({
            where: { entryId_fieldId: { entryId: value.entryId, fieldId: id } },
          });
        } else if (next !== value.value) {
          await tx.codexFieldValue.update({
            where: { entryId_fieldId: { entryId: value.entryId, fieldId: id } },
            data: { value: next as JsonInput },
          });
        }
      }
      if (input.kind && input.kind !== row.kind) {
        // Progressions hold values of the old kind: they stop applying until re-entered.
        await tx.codexProgression.updateMany({
          where: { fieldId: id, archivedAt: null },
          data: { archivedAt: context.now ?? new Date(), version: { increment: 1 } },
        });
      }
    }

    let rank: string | undefined;
    if (input.afterId !== undefined) {
      const siblings = await tx.codexFieldDefinition.findMany({
        where: { novelId: row.novelId, seriesId: row.seriesId, id: { not: id } },
        orderBy: { rank: "asc" },
        select: { id: true, rank: true },
      });
      const index = input.afterId === null ? -1 : siblings.findIndex((s) => s.id === input.afterId);
      if (input.afterId !== null && index < 0)
        throw conflict("That field moved or was removed.", "stale_position");
      rank = rankBetween(siblings[index]?.rank ?? null, siblings[index + 1]?.rank ?? null);
    }
    const updated = await tx.codexFieldDefinition.update({
      where: { id },
      data: {
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.options !== undefined || input.kind !== undefined
          ? { options: kind === "choice" ? options : [] }
          : {}),
        ...(input.appliesTo !== undefined ? { appliesTo: input.appliesTo } : {}),
        ...(input.aiVisible !== undefined ? { aiVisible: input.aiVisible } : {}),
        ...(input.archived !== undefined
          ? { archivedAt: input.archived ? (context.now ?? new Date()) : null }
          : {}),
        ...(rank !== undefined ? { rank } : {}),
        version: { increment: 1 },
      },
      include: { _count: { select: { values: true } } },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.field_update",
      objectType: "codex_field",
      objectId: id,
      requestId: context.requestId,
      metadata: { kind: updated.kind, converted: impact.converted, cleared: impact.cleared },
    });
    return fieldDto(updated, scope);
  });
}

/** Deletes a field and its values, keeping a revision of each entry that had one. */
export async function deleteField(
  client: Db,
  actor: Actor,
  id: string,
  input: { expectedVersion: number; confirm?: true | undefined },
  context: ServiceContext = {},
): Promise<void> {
  await loadField(client, actor, id, "library.write");
  await client.$transaction(async (tx) => {
    const row = await tx.codexFieldDefinition.findUnique({
      where: { id },
      include: { _count: { select: { values: true } } },
    });
    if (!row) throw notFound();
    await lockCodex(tx, ownerOf(row));
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    const impact = await computeImpact(tx, row, { delete: true });
    const used = await tx.codexProgression.count({ where: { fieldId: id } });
    if ((impact.values > 0 || used > 0) && input.confirm !== true) {
      throw conflict("This field has stored values.", "confirm_required", {
        impact: {
          values: impact.values,
          converted: 0,
          cleared: impact.cleared,
          progressions: used,
        },
      });
    }
    // Progressions that change this field would lose their meaning: archive the field instead.
    if (used > 0) {
      throw conflict(
        "Some progressions change this field. Archive the field instead, or delete those progressions first.",
        "field_in_use",
        { progressions: used },
      );
    }
    for (const entryId of new Set(impact.affected))
      await snapshotEntry(
        tx,
        actor,
        entryId,
        "before_destructive",
        `Before deleting the field “${row.label}”`,
      );
    await tx.codexFieldDefinition.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.field_delete",
      objectType: "codex_field",
      objectId: id,
      requestId: context.requestId,
      metadata: { values: impact.values },
    });
  });
}
