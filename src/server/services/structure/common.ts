import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { notFound, versionConflict } from "@/server/http/errors.ts";
import { assertCan, type Action, type Actor } from "@/server/permissions/index.ts";
import { conflict } from "@/server/services/library/common.ts";
import {
  evenRanks,
  needsRebalance,
  placeholderRank,
  rankBetween,
} from "@/server/services/library/ranks.ts";
import type { NodeKind } from "@/shared/schemas/structure.ts";

// Shared building blocks for the structure services (ADR-042, ADR-043).
// Table and column names below are fixed constants, never user input; values always go
// through query parameters.

export interface ServiceContext {
  requestId?: string | undefined;
  now?: Date | undefined;
}

const TABLE: Record<NodeKind, Prisma.Sql> = {
  act: Prisma.raw('"Act"'),
  chapter: Prisma.raw('"Chapter"'),
  scene: Prisma.raw('"Scene"'),
};

const PARENT_COLUMN: Record<NodeKind, Prisma.Sql> = {
  act: Prisma.raw('"novelId"'),
  chapter: Prisma.raw('"actId"'),
  scene: Prisma.raw('"chapterId"'),
};

export const KIND_NAME: Record<NodeKind, string> = {
  act: "act",
  chapter: "chapter",
  scene: "scene",
};

/**
 * Serialises structural changes within one novel (ranks, parents, archive state), so two
 * concurrent moves cannot compute the same rank or interleave a split. Held until commit.
 */
export async function lockStructure(tx: Tx, novelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.structure:${novelId}`}))`;
}

/** Resolves a novel the actor may act on; trashed or foreign novels are 404. */
export async function novelScope(
  client: Db | Tx,
  actor: Actor,
  novelId: string,
  action: Action,
): Promise<{ id: string; workspaceId: string }> {
  const novel = await client.novel.findUnique({
    where: { id: novelId },
    select: { id: true, workspaceId: true, deletedAt: true },
  });
  if (!novel || novel.deletedAt) throw notFound();
  assertCan(actor, action, { type: "novel", id: novel.id, workspaceId: novel.workspaceId });
  return { id: novel.id, workspaceId: novel.workspaceId };
}

export interface NodeRow {
  id: string;
  workspaceId: string;
  novelId: string;
  parentId: string;
  rank: string;
  title: string;
  version: number;
  archivedAt: Date | null;
  /** The node itself or an ancestor is archived. */
  hidden: boolean;
  /** Which ancestor is archived (closest first), if any. */
  archivedAncestor: { kind: "act" | "chapter"; id: string } | null;
}

interface RawNode {
  id: string;
  workspaceId: string;
  novelId: string;
  parentId: string;
  rank: string;
  title: string;
  version: number;
  archivedAt: Date | null;
  novelDeletedAt: Date | null;
  chapterId: string | null;
  chapterArchivedAt: Date | null;
  actId: string | null;
  actArchivedAt: Date | null;
}

/** Loads a node with its ancestors' archive state; 404 when missing, foreign or trashed. */
export async function loadNode(
  client: Db | Tx,
  actor: Actor,
  kind: NodeKind,
  id: string,
  action: Action,
): Promise<NodeRow> {
  let rows: RawNode[];
  if (kind === "act") {
    rows = await client.$queryRaw<RawNode[]>`
      SELECT a.id, a."workspaceId", a."novelId", a."novelId" AS "parentId", a.rank, a.title,
             a.version, a."archivedAt", n."deletedAt" AS "novelDeletedAt",
             NULL::uuid AS "chapterId", NULL::timestamptz AS "chapterArchivedAt",
             NULL::uuid AS "actId", NULL::timestamptz AS "actArchivedAt"
      FROM "Act" a JOIN "Novel" n ON n.id = a."novelId"
      WHERE a.id = ${id}::uuid`;
  } else if (kind === "chapter") {
    rows = await client.$queryRaw<RawNode[]>`
      SELECT c.id, c."workspaceId", c."novelId", c."actId" AS "parentId", c.rank, c.title,
             c.version, c."archivedAt", n."deletedAt" AS "novelDeletedAt",
             NULL::uuid AS "chapterId", NULL::timestamptz AS "chapterArchivedAt",
             a.id AS "actId", a."archivedAt" AS "actArchivedAt"
      FROM "Chapter" c JOIN "Novel" n ON n.id = c."novelId" JOIN "Act" a ON a.id = c."actId"
      WHERE c.id = ${id}::uuid`;
  } else {
    rows = await client.$queryRaw<RawNode[]>`
      SELECT s.id, s."workspaceId", s."novelId", s."chapterId" AS "parentId", s.rank, s.title,
             s.version, s."archivedAt", n."deletedAt" AS "novelDeletedAt",
             c.id AS "chapterId", c."archivedAt" AS "chapterArchivedAt",
             a.id AS "actId", a."archivedAt" AS "actArchivedAt"
      FROM "Scene" s JOIN "Novel" n ON n.id = s."novelId"
        JOIN "Chapter" c ON c.id = s."chapterId" JOIN "Act" a ON a.id = c."actId"
      WHERE s.id = ${id}::uuid`;
  }
  const row = rows[0];
  if (!row || row.novelDeletedAt) throw notFound();
  assertCan(actor, action, { type: "novel", id: row.novelId, workspaceId: row.workspaceId });
  const archivedAncestor =
    row.chapterId && row.chapterArchivedAt
      ? { kind: "chapter" as const, id: row.chapterId }
      : row.actId && row.actArchivedAt
        ? { kind: "act" as const, id: row.actId }
        : null;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    novelId: row.novelId,
    parentId: row.parentId,
    rank: row.rank,
    title: row.title,
    version: row.version,
    archivedAt: row.archivedAt,
    hidden: row.archivedAt !== null || archivedAncestor !== null,
    archivedAncestor,
  };
}

/**
 * The usual start of a structural change: load the node, check permission, take the
 * novel's lock, then load again so the version check sees committed state.
 */
export async function lockedNode(
  tx: Tx,
  actor: Actor,
  kind: NodeKind,
  id: string,
  expectedVersion: number | null,
): Promise<NodeRow> {
  const first = await loadNode(tx, actor, kind, id, "library.write");
  await lockStructure(tx, first.novelId);
  const node = await loadNode(tx, actor, kind, id, "library.write");
  if (expectedVersion !== null && node.version !== expectedVersion) {
    throw versionConflict(node.version);
  }
  return node;
}

export function assertVisible(kind: NodeKind, node: NodeRow): void {
  if (node.hidden) {
    throw conflict(
      node.archivedAt
        ? `This ${KIND_NAME[kind]} is archived. Restore it first.`
        : `This ${KIND_NAME[kind]} is inside an archived ${node.archivedAncestor?.kind ?? "part"}. Restore that first.`,
      "archived",
    );
  }
}

/** An active parent in the same novel to put a chapter (act) or scene (chapter) under. */
export async function activeParent(
  tx: Tx,
  kind: "chapter" | "scene",
  novelId: string,
  parentId: string,
): Promise<void> {
  const found =
    kind === "chapter"
      ? await tx.act.findFirst({
          where: { id: parentId, novelId, archivedAt: null },
          select: { id: true },
        })
      : await tx.chapter.findFirst({
          where: { id: parentId, novelId, archivedAt: null, act: { archivedAt: null } },
          select: { id: true },
        });
  if (!found) {
    throw conflict(
      kind === "chapter"
        ? "That act is no longer available. Reload to see the current structure."
        : "That chapter is no longer available. Reload to see the current structure.",
      "parent_unavailable",
    );
  }
}

export async function siblings(
  tx: Tx,
  kind: NodeKind,
  parentId: string,
): Promise<{ id: string; rank: string }[]> {
  return tx.$queryRaw<{ id: string; rank: string }[]>`
    SELECT id, rank FROM ${TABLE[kind]}
    WHERE ${PARENT_COLUMN[kind]} = ${parentId}::uuid
    ORDER BY rank`;
}

async function setRank(tx: Tx, kind: NodeKind, id: string, rank: string): Promise<void> {
  await tx.$executeRaw`UPDATE ${TABLE[kind]} SET rank = ${rank} WHERE id = ${id}::uuid`;
}

/**
 * Rank for placing `movingId` (null for a new node) under `parentId`: after `afterId`,
 * first when `afterId` is null, last when undefined. Archived siblings count, so they keep
 * their places. When keys grow too long the whole list is rewritten in two passes
 * (placeholders first) and the rank reserved for the moving node is returned.
 */
export async function placeRank(
  tx: Tx,
  kind: NodeKind,
  parentId: string,
  movingId: string | null,
  afterId: string | null | undefined,
): Promise<string> {
  const all = await siblings(tx, kind, parentId);
  const others = all.filter((sibling) => sibling.id !== movingId);
  let index: number;
  if (afterId === undefined) index = others.length;
  else if (afterId === null) index = 0;
  else {
    const at = others.findIndex((sibling) => sibling.id === afterId);
    if (at === -1) {
      throw conflict(
        "The structure changed while you were moving this. Reload and try again.",
        "stale_position",
      );
    }
    index = at + 1;
  }
  const rank = rankBetween(others[index - 1]?.rank ?? null, others[index]?.rank ?? null);
  if (!needsRebalance(rank)) return rank;

  const ranks = evenRanks(others.length + 1);
  const movingIsHere = movingId !== null && all.some((sibling) => sibling.id === movingId);
  for (const sibling of others) await setRank(tx, kind, sibling.id, placeholderRank(sibling.id));
  if (movingIsHere && movingId) await setRank(tx, kind, movingId, placeholderRank(movingId));
  for (const [position, sibling] of others.entries()) {
    const final = ranks[position < index ? position : position + 1];
    if (final) await setRank(tx, kind, sibling.id, final);
  }
  const reserved = ranks[index];
  if (!reserved) throw new Error("Rank rebalance produced no key.");
  return reserved;
}

/** Title for a copy: "Name (copy)", kept within the 200-character limit. */
export function copyTitle(title: string): string {
  if (!title) return "";
  const suffix = " (copy)";
  return title.length + suffix.length <= 200
    ? title + suffix
    : title.slice(0, 200 - suffix.length) + suffix;
}

/** The fields of a patch that were actually sent (exactOptionalPropertyTypes-friendly). */
export function sentFields<T extends Record<string, unknown>>(
  patch: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}
