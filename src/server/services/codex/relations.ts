import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { ownerAccess, type OwnerScope } from "@/server/services/codex/common.ts";
import { canLink, loadEntry, ownerOf } from "@/server/services/codex/entries.ts";
import {
  assertFamilyLink,
  elderWarnings,
  familyDirectional,
  lockFamily,
} from "@/server/services/codex/family.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import {
  familyLabelFrom,
  storedFamilyRole,
  type FamilyRole,
  type RelationCreate,
  type RelationDto,
  type RelationUpdate,
  type ScopeDto,
} from "@/shared/schemas/codex.ts";

// Relations between entries (CDX-006, ADR-059). A novel entry may relate to its novel's and
// its series' entries; a series entry only to its series' entries. Each relation is shown
// on both entries: as written on its source, and as a reverse view on its target.
// Family roles (P14-06, ADR-130, ADR-138) are checked in family.ts.

/**
 * The stored role, orientation and words of a family choice made on `entryId` about `otherId`:
 * a younger-side choice (“Son of”) stores the other entry as the source (the elder).
 */
function storedFamily(input: RelationCreate, entryId: string) {
  const { role, younger } = storedFamilyRole(input.family);
  if (role === "none")
    return {
      family: role,
      sourceId: entryId,
      targetId: input.targetId,
      sourceWord: "neutral",
      targetWord: "neutral",
    } as const;
  return younger
    ? {
        family: role,
        sourceId: input.targetId,
        targetId: entryId,
        sourceWord: input.otherWord,
        targetWord: input.word,
      }
    : {
        family: role,
        sourceId: entryId,
        targetId: input.targetId,
        sourceWord: input.word,
        targetWord: input.otherWord,
      };
}

const OTHER = {
  select: {
    id: true,
    name: true,
    type: true,
    novelId: true,
    seriesId: true,
    archivedAt: true,
    deletedAt: true,
    workspaceId: true,
  },
} as const;

async function scopeTitle(client: Db, owner: OwnerScope): Promise<ScopeDto> {
  if (owner.novelId) {
    const novel = await client.novel.findUnique({
      where: { id: owner.novelId },
      select: { title: true },
    });
    return { kind: "novel", id: owner.novelId, title: novel?.title ?? "" };
  }
  const series = await client.series.findUnique({
    where: { id: owner.seriesId ?? "" },
    select: { title: true },
  });
  return { kind: "series", id: owner.seriesId ?? "", title: series?.title ?? "" };
}

/** An entry's relations, outgoing and reverse, leaving out trashed entries. */
export async function listRelations(
  client: Db,
  actor: Actor,
  entryId: string,
): Promise<RelationDto[]> {
  const { row: entry } = await loadEntry(client, actor, entryId, "library.read");
  const [outgoing, incoming] = await Promise.all([
    client.codexRelation.findMany({
      where: { sourceId: entryId },
      include: { target: OTHER },
      orderBy: { createdAt: "asc" },
    }),
    client.codexRelation.findMany({
      where: { targetId: entryId },
      include: { source: OTHER },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  // More than two biological parents is shown as a warning on each of those parent links.
  const children = new Set<string>();
  for (const r of outgoing) if (r.family === "parent_biological") children.add(r.targetId);
  if (incoming.some((r) => r.family === "parent_biological")) children.add(entryId);
  const parentCount = new Map<string, number>();
  if (children.size > 0) {
    const links = await client.codexRelation.findMany({
      where: {
        family: "parent_biological",
        targetId: { in: [...children] },
        source: { deletedAt: null },
      },
      select: { targetId: true },
    });
    for (const link of links)
      parentCount.set(link.targetId, (parentCount.get(link.targetId) ?? 0) + 1);
  }
  const elder = await elderWarnings(client, entry.workspaceId, [...outgoing, ...incoming]);
  const warningFor = (relation: { id: string; family: FamilyRole; targetId: string }) => {
    const count = parentCount.get(relation.targetId) ?? 0;
    if (relation.family === "parent_biological" && count > 2)
      return `The child has ${String(count)} biological parents.`;
    return elder.get(relation.id) ?? null;
  };
  const titles = new Map<string, ScopeDto>();
  const scopeFor = async (owner: OwnerScope) => {
    const key = `${owner.novelId ?? ""}:${owner.seriesId ?? ""}`;
    let scope = titles.get(key);
    if (!scope) {
      scope = await scopeTitle(client, owner);
      titles.set(key, scope);
    }
    return scope;
  };
  const out: RelationDto[] = [];
  for (const [direction, rows] of [
    ["out", outgoing.map((r) => ({ relation: r, other: r.target }))],
    ["in", incoming.map((r) => ({ relation: r, other: r.source }))],
  ] as const) {
    for (const { relation, other } of rows) {
      if (other.deletedAt) continue;
      out.push({
        id: relation.id,
        direction,
        kind: relation.kind,
        directional: relation.directional,
        family: relation.family,
        sourceWord: relation.sourceWord,
        targetWord: relation.targetWord,
        familyLabel:
          relation.family === "none" ? null : familyLabelFrom(relation, direction === "out"),
        warning: warningFor(relation),
        notes: relation.notes,
        version: relation.version,
        other: {
          id: other.id,
          name: other.name,
          type: other.type,
          scope: await scopeFor(ownerOf(other)),
          archived: other.archivedAt !== null,
        },
      });
    }
  }
  return out;
}

export async function createRelation(
  client: Db,
  actor: Actor,
  sourceId: string,
  input: RelationCreate,
  context: ServiceContext = {},
): Promise<RelationDto> {
  const { row: source } = await loadEntry(client, actor, sourceId, "library.write");
  if (input.targetId === sourceId) {
    throw new ApiError("invalid_request", "An entry can't relate to itself.", {
      details: { issues: [{ path: "targetId", message: "Choose another entry." }] },
    });
  }
  const target = await client.codexEntry.findUnique({ where: { id: input.targetId }, ...OTHER });
  if (!target || target.deletedAt || target.workspaceId !== source.workspaceId) throw notFound();
  // As entered, or (for a family link, shown on both entries alike) either way round.
  const linkable =
    (await canLink(client, ownerOf(source), ownerOf(target))) ||
    (input.family !== "none" && (await canLink(client, ownerOf(target), ownerOf(source))));
  if (!linkable) {
    throw conflict(
      "These entries belong to different books, so they can't be related.",
      "scope_mismatch",
    );
  }
  const stored = storedFamily(input, sourceId);
  const id = newId();
  try {
    await client.$transaction(async (tx) => {
      if (stored.family !== "none") {
        await lockFamily(tx, source.workspaceId);
        await assertFamilyLink(tx, {
          workspaceId: source.workspaceId,
          sourceId: stored.sourceId,
          targetId: stored.targetId,
          role: stored.family,
        });
      }
      await tx.codexRelation.create({
        data: {
          id,
          workspaceId: source.workspaceId,
          sourceId: stored.sourceId,
          targetId: stored.targetId,
          kind: input.kind,
          directional: familyDirectional(stored.family) ?? input.directional,
          family: stored.family,
          sourceWord: stored.sourceWord,
          targetWord: stored.targetWord,
          notes: input.notes,
        },
      });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "codex.relation_create",
        objectType: "codex_relation",
        objectId: id,
        requestId: context.requestId,
        metadata: {
          sourceId: stored.sourceId,
          targetId: stored.targetId,
          family: stored.family,
          sourceWord: stored.sourceWord,
          targetWord: stored.targetWord,
        },
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw conflict("These entries already have that relation.", "relation_exists");
    }
    throw error;
  }
  const [created] = (await listRelations(client, actor, sourceId)).filter((r) => r.id === id);
  if (!created) throw notFound();
  return created;
}

async function loadRelation(client: Db, actor: Actor, id: string) {
  const relation = await client.codexRelation.findUnique({
    where: { id },
    include: { source: OTHER },
  });
  if (!relation) throw notFound();
  await ownerAccess(client, actor, relation.workspaceId, ownerOf(relation.source), "library.write");
  return relation;
}

export async function updateRelation(
  client: Db,
  actor: Actor,
  id: string,
  input: RelationUpdate,
  context: ServiceContext = {},
): Promise<RelationDto> {
  const relation = await loadRelation(client, actor, id);
  try {
    await client.$transaction(async (tx) => {
      // A family link's direction follows its role; a link becoming family is checked.
      const family = input.family ?? relation.family;
      const forced = familyDirectional(family);
      if (forced !== null && input.directional !== undefined && input.directional !== forced) {
        throw new ApiError("invalid_request", "A family link's direction follows its role.", {
          details: {
            issues: [{ path: "directional", message: "Change the family role instead." }],
          },
        });
      }
      // Words belong to family links; a link leaving the family goes back to neutral.
      const wordsGiven = input.sourceWord !== undefined || input.targetWord !== undefined;
      if (family === "none" && wordsGiven) {
        throw new ApiError("invalid_request", "Words apply only to family links.", {
          details: {
            issues: [{ path: "sourceWord", message: "Choose a family role first." }],
          },
        });
      }
      const words =
        family === "none"
          ? relation.family === "none"
            ? {}
            : { sourceWord: "neutral" as const, targetWord: "neutral" as const }
          : {
              ...(input.sourceWord !== undefined ? { sourceWord: input.sourceWord } : {}),
              ...(input.targetWord !== undefined ? { targetWord: input.targetWord } : {}),
            };
      if (input.family !== undefined && input.family !== relation.family && family !== "none") {
        await lockFamily(tx, relation.workspaceId);
        await assertFamilyLink(tx, {
          workspaceId: relation.workspaceId,
          sourceId: relation.sourceId,
          targetId: relation.targetId,
          role: family,
          excludeId: id,
        });
      }
      const { count } = await tx.codexRelation.updateMany({
        where: { id, version: input.expectedVersion },
        data: {
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(forced !== null
            ? { directional: forced }
            : input.directional !== undefined
              ? { directional: input.directional }
              : {}),
          ...(input.family !== undefined ? { family: input.family } : {}),
          ...words,
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          version: { increment: 1 },
        },
      });
      if (count !== 1) {
        const current = await tx.codexRelation.findUnique({
          where: { id },
          select: { version: true },
        });
        if (!current) throw notFound();
        throw versionConflict(current.version);
      }
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "codex.relation_update",
        objectType: "codex_relation",
        objectId: id,
        requestId: context.requestId,
        metadata: { sourceId: relation.sourceId, family, ...words },
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw conflict("These entries already have that relation.", "relation_exists");
    }
    throw error;
  }
  const [updated] = (await listRelations(client, actor, relation.sourceId)).filter(
    (r) => r.id === id,
  );
  if (!updated) throw notFound();
  return updated;
}

export async function deleteRelation(
  client: Db,
  actor: Actor,
  id: string,
  expectedVersion: number,
  context: ServiceContext = {},
): Promise<void> {
  const relation = await loadRelation(client, actor, id);
  await client.$transaction(async (tx) => {
    const { count } = await tx.codexRelation.deleteMany({
      where: { id, version: expectedVersion },
    });
    if (count !== 1) {
      const current = await tx.codexRelation.findUnique({
        where: { id },
        select: { version: true },
      });
      if (!current) throw notFound();
      throw versionConflict(current.version);
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.relation_delete",
      objectType: "codex_relation",
      objectId: id,
      requestId: context.requestId,
      metadata: { sourceId: relation.sourceId },
    });
  });
}
