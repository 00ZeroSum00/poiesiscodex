import { withDetailHistory } from "@/server/services/structure/detail-history.ts";
import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  lockCodex,
  lockEntry,
  novelContext,
  rulesChanged,
  type JsonInput,
  type OwnerScope,
} from "@/server/services/codex/common.ts";
import {
  ENTRY_INCLUDE,
  entryDto,
  loadEntry,
  ownerOf,
  snapshotEntry,
} from "@/server/services/codex/entries.ts";
import { queueSourceIndex } from "@/server/services/codex/mention-index.ts";
import { labelsFor, loadStory } from "@/server/services/codex/story.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import type {
  EntryDto,
  EntryScopeChange,
  MembershipImpactDto,
  MembershipResolution,
  ScopeImpactDto,
} from "@/shared/schemas/codex.ts";

// Scope changes (LIB-009/010, ADR-067). Nothing that becomes invalid is changed silently:
// a preview lists it, and the owner chooses to cancel, detach (archive progressions,
// remove references, relations and field values that would cross scopes) or, for a book
// leaving its series, copy the series entries it uses into the book.

// ----- Entry: novel ↔ series --------------------------------------------------------------

interface EntryImpact {
  progressionIds: string[];
  referenceKeys: { sceneId: string; entryId: string }[];
  povSceneIds: string[];
  relationIds: string[];
  /** Field values to clear: [entryId, fieldId]. */
  fieldValues: { entryId: string; fieldId: string }[];
}

async function computeEntryImpact(
  tx: Db | Tx,
  entry: { id: string; workspaceId: string; novelId: string | null; seriesId: string | null },
  to: OwnerScope,
): Promise<EntryImpact> {
  const impact: EntryImpact = {
    progressionIds: [],
    referenceKeys: [],
    povSceneIds: [],
    relationIds: [],
    fieldValues: [],
  };
  if (to.seriesId) {
    // Novel N → its series S. Progressions, references and POVs stay valid (N is in S).
    const novelId = entry.novelId ?? "";
    // A series entry may relate only to series entries, except by a family link to an entry
    // of one of its books (ADR-130), which N is.
    const outgoing = await tx.codexRelation.findMany({
      where: { sourceId: entry.id, target: { novelId }, family: "none" },
      select: { id: true },
    });
    // (Relations into it stay valid: book entries may relate to series entries.)
    impact.relationIds = outgoing.map((r) => r.id);
    // Fields of the novel don't apply to a series entry; references to novel entries neither.
    const values = await tx.codexFieldValue.findMany({
      where: { entryId: entry.id },
      include: { field: { select: { novelId: true, kind: true } } },
    });
    for (const value of values) {
      if (value.field.novelId)
        impact.fieldValues.push({ entryId: entry.id, fieldId: value.fieldId });
      else if (value.field.kind === "entry_ref" && typeof value.value === "string") {
        const target = await tx.codexEntry.findUnique({
          where: { id: value.value },
          select: { novelId: true },
        });
        if (target?.novelId) impact.fieldValues.push({ entryId: entry.id, fieldId: value.fieldId });
      }
    }
    return impact;
  }
  // Series S → one of its books M: everything in other books loses sight of it.
  const keep = to.novelId ?? "";
  const progressions = await tx.codexProgression.findMany({
    where: { entryId: entry.id, anchorNovelId: { not: keep }, archivedAt: null },
    select: { id: true },
  });
  impact.progressionIds = progressions.map((p) => p.id);
  const references = await tx.sceneReference.findMany({
    where: { entryId: entry.id, novelId: { not: keep } },
    select: { sceneId: true, entryId: true },
  });
  impact.referenceKeys = references;
  const pov = await tx.scene.findMany({
    where: { povEntryId: entry.id, novelId: { not: keep } },
    select: { id: true },
  });
  impact.povSceneIds = pov.map((s) => s.id);
  // Other books' entries and series entries can no longer relate to a book entry (series
  // entries still can by a family link); nor can it, by a family link, to other books' entries.
  const incoming = await tx.codexRelation.findMany({
    where: {
      OR: [
        { targetId: entry.id, source: { seriesId: { not: null } }, family: "none" },
        {
          targetId: entry.id,
          source: { novelId: { not: null } },
          NOT: { source: { novelId: keep } },
        },
        {
          sourceId: entry.id,
          family: { not: "none" },
          target: { novelId: { not: null } },
          NOT: { target: { novelId: keep } },
        },
      ],
    },
    select: { id: true },
  });
  impact.relationIds = incoming.map((r) => r.id);
  // Entry fields elsewhere that point at it.
  const refs = await tx.codexFieldValue.findMany({
    where: {
      field: { kind: "entry_ref" },
      value: { equals: entry.id },
      OR: [{ entry: { seriesId: { not: null } } }, { entry: { novelId: { not: keep } } }],
    },
    select: { entryId: true, fieldId: true },
  });
  impact.fieldValues = refs;
  return impact;
}

async function impactDto(
  tx: Db | Tx,
  entry: { novelId: string | null; seriesId: string | null },
  impact: EntryImpact,
): Promise<ScopeImpactDto> {
  const story = await loadStory(tx, ownerOf(entry));
  const progressions = await tx.codexProgression.findMany({
    where: { id: { in: impact.progressionIds } },
    select: { id: true, anchorSceneId: true },
  });
  const sceneIds = [
    ...progressions.map((p) => p.anchorSceneId),
    ...impact.referenceKeys.map((r) => r.sceneId),
    ...impact.povSceneIds,
  ];
  const labels = await labelsFor(tx, story, sceneIds);
  const label = (id: string) =>
    labels.get(id) ?? { sceneId: id, novelId: "", label: "Scene", archived: false };
  const relations = await tx.codexRelation.findMany({
    where: { id: { in: impact.relationIds } },
    include: {
      source: { select: { id: true, name: true } },
      target: { select: { id: true, name: true } },
    },
  });
  return {
    progressions: progressions.map((p) => ({ id: p.id, anchor: label(p.anchorSceneId) })),
    references: impact.referenceKeys.map((r) => label(r.sceneId)),
    povScenes: impact.povSceneIds.map(label),
    relations: relations.map((r) => ({
      id: r.id,
      otherName: `${r.source.name} → ${r.target.name}`,
    })),
    fieldValues: impact.fieldValues.length,
  };
}

const isEmpty = (impact: EntryImpact) =>
  impact.progressionIds.length +
    impact.referenceKeys.length +
    impact.povSceneIds.length +
    impact.relationIds.length +
    impact.fieldValues.length ===
  0;

async function targetOwner(
  tx: Db | Tx,
  entry: { novelId: string | null; seriesId: string | null },
  to: "novel" | "series",
  novelId: string | undefined,
): Promise<OwnerScope> {
  if (to === "series") {
    if (!entry.novelId) throw conflict("This entry already belongs to the series.", "same_scope");
    const novel = await tx.novel.findUnique({
      where: { id: entry.novelId },
      select: { seriesId: true, series: { select: { deletedAt: true } } },
    });
    if (!novel?.seriesId || novel.series?.deletedAt)
      throw conflict("This novel is not part of a series.", "no_series");
    return { novelId: null, seriesId: novel.seriesId };
  }
  if (!entry.seriesId) throw conflict("This entry already belongs to a novel.", "same_scope");
  const novel = await tx.novel.findUnique({
    where: { id: novelId ?? "" },
    select: { seriesId: true, deletedAt: true },
  });
  if (!novel || novel.deletedAt || novel.seriesId !== entry.seriesId) {
    throw conflict("Choose a book of this series.", "not_in_series");
  }
  return { novelId: novelId ?? null, seriesId: null };
}

export async function entryScopeImpact(
  client: Db,
  actor: Actor,
  entryId: string,
  to: "novel" | "series",
  novelId: string | undefined,
): Promise<ScopeImpactDto> {
  const { row } = await loadEntry(client, actor, entryId, "library.write");
  const target = await targetOwner(client, row, to, novelId);
  return impactDto(client, row, await computeEntryImpact(client, row, target));
}

async function detachEntryImpact(
  tx: Tx,
  actor: Actor,
  impact: EntryImpact,
  now: Date,
): Promise<void> {
  if (impact.progressionIds.length > 0) {
    await tx.codexProgression.updateMany({
      where: { id: { in: impact.progressionIds } },
      data: { archivedAt: now, version: { increment: 1 } },
    });
  }
  for (const key of impact.referenceKeys) {
    await tx.sceneReference.deleteMany({ where: { sceneId: key.sceneId, entryId: key.entryId } });
  }
  if (impact.povSceneIds.length > 0) {
    await withDetailHistory(tx, actor, impact.povSceneIds, () =>
      tx.scene.updateMany({
        where: { id: { in: impact.povSceneIds } },
        data: { povEntryId: null, version: { increment: 1 } },
      }),
    );
  }
  if (impact.relationIds.length > 0)
    await tx.codexRelation.deleteMany({ where: { id: { in: impact.relationIds } } });
  for (const value of impact.fieldValues) {
    await tx.codexFieldValue.deleteMany({
      where: { entryId: value.entryId, fieldId: value.fieldId },
    });
  }
}

/** Moves an entry between a novel and its series (LIB-009). */
export async function changeEntryScope(
  client: Db,
  actor: Actor,
  entryId: string,
  input: EntryScopeChange,
  context: ServiceContext = {},
): Promise<EntryDto> {
  const now = context.now ?? new Date();
  await loadEntry(client, actor, entryId, "library.write");
  return client.$transaction(async (tx) => {
    await lockEntry(tx, entryId);
    const row = await tx.codexEntry.findUnique({ where: { id: entryId } });
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    const from = ownerOf(row);
    const to = await targetOwner(tx, row, input.to, input.novelId);
    await lockCodex(tx, from);
    await lockCodex(tx, to);
    const impact = await computeEntryImpact(tx, row, to);
    if (!isEmpty(impact)) {
      if (input.confirm !== "detach") {
        throw conflict("Moving this entry affects links in other books.", "confirm_required", {
          impact: await impactDto(tx, row, impact),
        });
      }
      const affected = new Set([entryId, ...impact.fieldValues.map((v) => v.entryId)]);
      for (const id of affected)
        await snapshotEntry(
          tx,
          actor,
          id,
          "before_destructive",
          "Before moving an entry between a book and its series",
        );
      await detachEntryImpact(tx, actor, impact, now);
    }
    const updated = await tx.codexEntry.update({
      where: { id: entryId },
      data: { novelId: to.novelId, seriesId: to.seriesId, version: { increment: 1 } },
      include: ENTRY_INCLUDE,
    });
    await rulesChanged(tx, row.workspaceId, from);
    await rulesChanged(tx, row.workspaceId, to);
    await queueSourceIndex(tx, "entry", entryId, row.workspaceId, to, updated.version);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.scope_change",
      objectType: "codex_entry",
      objectId: entryId,
      requestId: context.requestId,
      metadata: {
        to: input.to,
        progressions: impact.progressionIds.length,
        references: impact.referenceKeys.length,
        relations: impact.relationIds.length,
      },
    });
    const scopeTitle = to.novelId
      ? ((await tx.novel.findUnique({ where: { id: to.novelId }, select: { title: true } }))
          ?.title ?? "")
      : ((await tx.series.findUnique({ where: { id: to.seriesId ?? "" }, select: { title: true } }))
          ?.title ?? "");
    return entryDto(updated, {
      kind: to.novelId ? "novel" : "series",
      id: to.novelId ?? to.seriesId ?? "",
      title: scopeTitle,
    });
  });
}

// ----- A book leaving its series (LIB-010) -------------------------------------------------

interface MembershipRows {
  entryIds: Set<string>;
  progressionIds: string[];
  references: { sceneId: string; entryId: string }[];
  povScenes: { id: string; povEntryId: string }[];
  relations: { id: string; sourceId: string; targetId: string }[];
  fieldValues: {
    entryId: string;
    fieldId: string;
    value: Prisma.JsonValue;
    kind: string;
    seriesField: boolean;
  }[];
}

async function membershipRows(
  tx: Db | Tx,
  novelId: string,
  seriesId: string,
): Promise<MembershipRows> {
  const seriesEntry = { seriesId };
  const [progressions, references, povScenes, relations, values] = await Promise.all([
    tx.codexProgression.findMany({
      where: { anchorNovelId: novelId, archivedAt: null, entry: seriesEntry },
      select: { id: true, entryId: true },
    }),
    tx.sceneReference.findMany({
      where: { novelId, entry: seriesEntry },
      select: { sceneId: true, entryId: true },
    }),
    tx.scene.findMany({
      where: { novelId, povEntry: seriesEntry },
      select: { id: true, povEntryId: true },
    }),
    tx.codexRelation.findMany({
      where: {
        OR: [
          { source: { novelId }, target: seriesEntry },
          // A family link from a series entry to one of the book's (ADR-130).
          { source: seriesEntry, target: { novelId }, family: { not: "none" } },
        ],
      },
      select: { id: true, sourceId: true, targetId: true },
    }),
    tx.codexFieldValue.findMany({
      where: { entry: { novelId } },
      include: { field: { select: { seriesId: true, kind: true } } },
    }),
  ]);
  const entryIds = new Set<string>([
    ...progressions.map((p) => p.entryId),
    ...references.map((r) => r.entryId),
    ...povScenes.flatMap((s) => (s.povEntryId ? [s.povEntryId] : [])),
  ]);
  const seriesEntries = new Set(
    (await tx.codexEntry.findMany({ where: { seriesId }, select: { id: true } })).map((e) => e.id),
  );
  // The series end of each relation (the source, for a family link from a series entry).
  for (const r of relations) entryIds.add(seriesEntries.has(r.sourceId) ? r.sourceId : r.targetId);
  const fieldValues: MembershipRows["fieldValues"] = [];
  for (const value of values) {
    const seriesField = value.field.seriesId === seriesId;
    const pointsAtSeries =
      value.field.kind === "entry_ref" &&
      typeof value.value === "string" &&
      seriesEntries.has(value.value);
    if (seriesField || pointsAtSeries) {
      fieldValues.push({
        entryId: value.entryId,
        fieldId: value.fieldId,
        value: value.value,
        kind: value.field.kind,
        seriesField,
      });
      if (pointsAtSeries && typeof value.value === "string") entryIds.add(value.value);
    }
  }
  return {
    entryIds,
    progressionIds: progressions.map((p) => p.id),
    references,
    povScenes: povScenes.flatMap((s) =>
      s.povEntryId ? [{ id: s.id, povEntryId: s.povEntryId }] : [],
    ),
    relations,
    fieldValues,
  };
}

const membershipEmpty = (rows: MembershipRows) =>
  rows.progressionIds.length +
    rows.references.length +
    rows.povScenes.length +
    rows.relations.length +
    rows.fieldValues.length ===
  0;

async function membershipDto(tx: Db | Tx, rows: MembershipRows): Promise<MembershipImpactDto> {
  const entries = await tx.codexEntry.findMany({
    where: { id: { in: [...rows.entryIds] } },
    select: { id: true, name: true, type: true },
    orderBy: { name: "asc" },
  });
  return {
    entries,
    progressions: rows.progressionIds.length,
    references: rows.references.length,
    povScenes: rows.povScenes.length,
    relations: rows.relations.length,
  };
}

/** What leaving its current series would affect for a novel (the preview). */
export async function membershipImpact(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<MembershipImpactDto> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const series = await client.novel.findUnique({
    where: { id: novel.id },
    select: { seriesId: true },
  });
  if (!series?.seriesId)
    return { entries: [], progressions: 0, references: 0, povScenes: 0, relations: 0 };
  return membershipDto(client, await membershipRows(client, novel.id, series.seriesId));
}

/**
 * Called inside the transaction that takes a novel out of its series. Without a resolution
 * and with anything affected, it refuses (409 `codex_impact`) so the owner can choose.
 */
export async function resolveLeavingSeries(
  tx: Tx,
  actor: Actor,
  novel: { id: string; workspaceId: string },
  seriesId: string,
  resolution: MembershipResolution | undefined,
  now: Date,
): Promise<{ resolution: MembershipResolution | "none"; copied: number }> {
  await lockCodex(tx, { novelId: null, seriesId });
  await lockCodex(tx, { novelId: novel.id, seriesId: null });
  const rows = await membershipRows(tx, novel.id, seriesId);
  const novelOwner = { novelId: novel.id, seriesId: null };
  const after = async (copied: number, chosen: MembershipResolution | "none") => {
    await rulesChanged(tx, novel.workspaceId, novelOwner);
    await rulesChanged(tx, novel.workspaceId, { novelId: null, seriesId });
    if (chosen !== "none") {
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "codex.membership_resolve",
        objectType: "novel",
        objectId: novel.id,
        metadata: { seriesId, resolution: chosen, copied },
      });
    }
    return { resolution: chosen, copied };
  };
  if (membershipEmpty(rows)) return after(0, "none");
  if (!resolution) {
    throw conflict("Leaving the series affects Codex links in this book.", "codex_impact", {
      impact: await membershipDto(tx, rows),
    });
  }
  if (resolution === "detach") {
    for (const entryId of new Set(rows.fieldValues.map((v) => v.entryId))) {
      await snapshotEntry(
        tx,
        actor,
        entryId,
        "before_destructive",
        "Before the book left its series",
      );
    }
    if (rows.progressionIds.length > 0) {
      await tx.codexProgression.updateMany({
        where: { id: { in: rows.progressionIds } },
        data: { archivedAt: now, version: { increment: 1 } },
      });
    }
    for (const ref of rows.references)
      await tx.sceneReference.deleteMany({ where: { sceneId: ref.sceneId, entryId: ref.entryId } });
    if (rows.povScenes.length > 0) {
      const povSceneIds = rows.povScenes.map((s) => s.id);
      await withDetailHistory(tx, actor, povSceneIds, () =>
        tx.scene.updateMany({
          where: { id: { in: povSceneIds } },
          data: { povEntryId: null, version: { increment: 1 } },
        }),
      );
    }
    if (rows.relations.length > 0)
      await tx.codexRelation.deleteMany({ where: { id: { in: rows.relations.map((r) => r.id) } } });
    for (const v of rows.fieldValues)
      await tx.codexFieldValue.deleteMany({ where: { entryId: v.entryId, fieldId: v.fieldId } });
    return after(0, "detach");
  }

  // Copy: each series entry the book uses becomes a book entry; links follow the copy.
  const copies = new Map<string, string>();
  const sources = await tx.codexEntry.findMany({
    where: { id: { in: [...rows.entryIds] } },
    include: { aliases: true, tags: true },
  });
  for (const source of sources) {
    const id = newId();
    copies.set(source.id, id);
    await tx.codexEntry.create({
      data: {
        id,
        workspaceId: source.workspaceId,
        novelId: novel.id,
        type: source.type,
        category: source.category,
        name: source.name,
        description: source.description as JsonInput,
        research: source.research as JsonInput,
        links: source.links as JsonInput,
        color: source.color,
        aiVisibility: source.aiVisibility,
        trackingEnabled: source.trackingEnabled,
        caseSensitive: source.caseSensitive,
        pluralize: source.pluralize,
        trackIn: source.trackIn,
        searchText: source.searchText,
        wordCount: source.wordCount,
      },
    });
    if (source.aliases.length > 0) {
      await tx.codexAlias.createMany({
        data: source.aliases.map((alias) => ({
          id: newId(),
          workspaceId: alias.workspaceId,
          entryId: id,
          value: alias.value,
          normalized: alias.normalized,
          isExclusion: alias.isExclusion,
        })),
      });
    }
    if (source.tags.length > 0) {
      await tx.codexEntryTag.createMany({
        data: source.tags.map((tag) => ({
          entryId: id,
          tagId: tag.tagId,
          workspaceId: tag.workspaceId,
        })),
      });
    }
    await queueSourceIndex(tx, "entry", id, source.workspaceId, novelOwner, 1);
  }
  const copyOf = (id: string) => copies.get(id) ?? id;
  // Progressions anchored in this book move to the copy, keeping their order.
  const moving = await tx.codexProgression.findMany({
    where: { id: { in: rows.progressionIds } },
    orderBy: { sequence: "asc" },
  });
  const nextSequence = new Map<string, number>();
  for (const progression of moving) {
    const target = copyOf(progression.entryId);
    const sequence = (nextSequence.get(target) ?? 0) + 1;
    nextSequence.set(target, sequence);
    await tx.codexProgression.update({
      where: { id: progression.id },
      data: {
        entryId: target,
        sequence,
        // Field updates of series fields can't move with it: archived for review.
        ...(progression.fieldId ? { archivedAt: now, fieldId: progression.fieldId } : {}),
        version: { increment: 1 },
      },
    });
  }
  for (const ref of rows.references) {
    await tx.sceneReference.update({
      where: { sceneId_entryId: { sceneId: ref.sceneId, entryId: ref.entryId } },
      data: { entryId: copyOf(ref.entryId) },
    });
  }
  for (const scene of rows.povScenes) {
    await tx.scene.update({
      where: { id: scene.id },
      data: { povEntryId: copyOf(scene.povEntryId), version: { increment: 1 } },
    });
  }
  for (const relation of rows.relations) {
    await tx.codexRelation.update({
      where: { id: relation.id },
      data: copies.has(relation.sourceId)
        ? { sourceId: copyOf(relation.sourceId) }
        : { targetId: copyOf(relation.targetId) },
    });
  }
  for (const v of rows.fieldValues) {
    if (!v.seriesField && v.kind === "entry_ref" && typeof v.value === "string") {
      await tx.codexFieldValue.update({
        where: { entryId_fieldId: { entryId: v.entryId, fieldId: v.fieldId } },
        data: { value: copyOf(v.value) },
      });
    } else {
      await snapshotEntry(
        tx,
        actor,
        v.entryId,
        "before_destructive",
        "Before the book left its series",
      );
      await tx.codexFieldValue.deleteMany({ where: { entryId: v.entryId, fieldId: v.fieldId } });
    }
  }
  return after(copies.size, "copy");
}
