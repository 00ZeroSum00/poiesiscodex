import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import { purgeCodex } from "@/server/services/codex/purge.ts";
import {
  assertUpdated,
  conflict,
  COVER_SELECT,
  coverDto,
  iso,
  lockLibrary,
  workspaceOf,
} from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/library/novels.ts";
import {
  evenRanks,
  needsRebalance,
  placeholderRank,
  rankBetween,
} from "@/server/services/library/ranks.ts";
import type {
  LibraryMove,
  LibraryQuery,
  LifecycleRequest,
  Page,
  PurgeRequest,
  SeriesCreate,
  SeriesDto,
  SeriesOrder,
  SeriesUpdate,
} from "@/shared/schemas/library.ts";

// Series (LIB-003, LIB-007). A series' reading order is the order of its books' series
// ranks. Books in the trash keep their place but are not counted or shown.

const SERIES_INCLUDE = {
  cover: { select: COVER_SELECT },
  novels: {
    where: { deletedAt: null },
    orderBy: [{ seriesRank: "asc" }, { id: "asc" }],
    select: {
      id: true,
      title: true,
      seriesNumber: true,
      status: true,
      archivedAt: true,
      version: true,
      cover: { select: COVER_SELECT },
    },
  },
} as const satisfies Prisma.SeriesInclude;

type SeriesRow = Prisma.SeriesGetPayload<{ include: typeof SERIES_INCLUDE }>;

function toDto(row: SeriesRow): SeriesDto {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    cover: coverDto(row.cover),
    books: row.novels.map((novel, index) => ({
      id: novel.id,
      title: novel.title,
      position: index + 1,
      number: novel.seriesNumber === null ? null : Number(novel.seriesNumber),
      status: novel.status,
      cover: coverDto(novel.cover),
      archivedAt: iso(novel.archivedAt ?? row.archivedAt),
      version: novel.version,
    })),
    archivedAt: iso(row.archivedAt),
    deletedAt: iso(row.deletedAt),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function showFilter(show: LibraryQuery["show"]): Prisma.SeriesWhereInput {
  switch (show) {
    case "active":
      return { deletedAt: null, archivedAt: null };
    case "archived":
      return { deletedAt: null, archivedAt: { not: null } };
    case "trash":
      return { deletedAt: { not: null } };
  }
}

function orderFor(sort: LibraryQuery["sort"]): Prisma.SeriesOrderByWithRelationInput[] {
  switch (sort) {
    case "manual":
      return [{ libraryRank: "asc" }, { id: "asc" }];
    case "title":
      return [{ title: "asc" }, { id: "asc" }];
    case "updated":
      return [{ updatedAt: "desc" }, { id: "desc" }];
    case "created":
      return [{ createdAt: "desc" }, { id: "desc" }];
  }
}

export async function listSeries(
  client: Db,
  actor: Actor,
  query: LibraryQuery,
): Promise<Page<SeriesDto>> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const search = query.q
    ? {
        OR: [
          { title: { contains: query.q, mode: "insensitive" as const } },
          { description: { contains: query.q, mode: "insensitive" as const } },
          {
            novels: {
              some: { deletedAt: null, title: { contains: query.q, mode: "insensitive" as const } },
            },
          },
        ],
      }
    : {};
  const rows = await client.series.findMany({
    where: { AND: [{ workspaceId }, showFilter(query.show), search] },
    include: SERIES_INCLUDE,
    orderBy: orderFor(query.sort),
    take: query.limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, query.limit);
  return {
    items: page.map(toDto),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  };
}

async function loadSeries(
  client: Db | Tx,
  actor: Actor,
  id: string,
  action: "library.read" | "library.write" | "library.purge",
): Promise<SeriesRow> {
  const row = await client.series.findUnique({ where: { id }, include: SERIES_INCLUDE });
  if (!row) throw notFound();
  assertCan(actor, action, { type: "series", id: row.id, workspaceId: row.workspaceId });
  return row;
}

export async function getSeries(client: Db | Tx, actor: Actor, id: string): Promise<SeriesDto> {
  return toDto(await loadSeries(client, actor, id, "library.read"));
}

async function rebalanceSeriesRanks(tx: Tx, workspaceId: string): Promise<void> {
  const rows = await tx.series.findMany({
    where: { workspaceId },
    select: { id: true },
    orderBy: [{ libraryRank: "asc" }, { id: "asc" }],
  });
  for (const row of rows) {
    await tx.series.update({
      where: { id: row.id },
      data: { libraryRank: placeholderRank(row.id) },
    });
  }
  const ranks = evenRanks(rows.length);
  for (const [index, row] of rows.entries()) {
    const rank = ranks[index];
    if (rank === undefined) throw new Error("Rank list shorter than row list.");
    await tx.series.update({ where: { id: row.id }, data: { libraryRank: rank } });
  }
}

export async function topSeriesRank(tx: Tx, workspaceId: string): Promise<string> {
  const first = await tx.series.findFirst({
    where: { workspaceId },
    select: { libraryRank: true },
    orderBy: { libraryRank: "asc" },
  });
  const rank = rankBetween(null, first?.libraryRank ?? null);
  if (!needsRebalance(rank)) return rank;
  await rebalanceSeriesRanks(tx, workspaceId);
  return topSeriesRank(tx, workspaceId);
}

export async function createSeries(
  client: Db,
  actor: Actor,
  input: SeriesCreate,
  context: ServiceContext = {},
): Promise<SeriesDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.write", { type: "workspace", id: workspaceId });
  const id = newId();
  await client.$transaction(async (tx) => {
    await lockLibrary(tx, workspaceId);
    await tx.series.create({
      data: {
        id,
        workspaceId,
        title: input.title,
        description: input.description ?? "",
        libraryRank: await topSeriesRank(tx, workspaceId),
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "series.create",
      objectType: "series",
      objectId: id,
      requestId: context.requestId,
    });
  });
  return getSeries(client, actor, id);
}

export async function updateSeries(
  client: Db,
  actor: Actor,
  id: string,
  patch: SeriesUpdate,
  context: ServiceContext = {},
): Promise<SeriesDto> {
  await client.$transaction(async (tx) => {
    const row = await loadSeries(tx, actor, id, "library.write");
    if (row.version !== patch.expectedVersion) throw versionConflict(row.version);
    if (row.deletedAt) {
      throw conflict("This series is in the trash. Restore it before editing.", "in_trash");
    }
    const data: Prisma.SeriesUncheckedUpdateManyInput = {};
    const changed: string[] = [];
    if (patch.title !== undefined && patch.title !== row.title) {
      data.title = patch.title;
      changed.push("title");
    }
    if (patch.description !== undefined && patch.description !== row.description) {
      data.description = patch.description;
      changed.push("description");
    }
    if (changed.length === 0) return;
    const result = await tx.series.updateMany({
      where: { id, version: patch.expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    assertUpdated(
      result.count,
      await tx.series.findUnique({ where: { id }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "series.update",
      objectType: "series",
      objectId: id,
      requestId: context.requestId,
      metadata: { fields: changed.join(",") },
    });
  });
  return getSeries(client, actor, id);
}

/**
 * Sets the reading order (LIB-003). The request lists every book currently shown in the
 * series exactly once; books in the trash keep their relative order at the end.
 */
export async function reorderSeries(
  client: Db,
  actor: Actor,
  id: string,
  order: SeriesOrder,
  context: ServiceContext = {},
): Promise<SeriesDto> {
  await client.$transaction(async (tx) => {
    const row = await loadSeries(tx, actor, id, "library.write");
    if (row.version !== order.expectedVersion) throw versionConflict(row.version);
    await lockLibrary(tx, row.workspaceId);

    const members = await tx.novel.findMany({
      where: { seriesId: id },
      select: { id: true, deletedAt: true },
      orderBy: [{ seriesRank: "asc" }, { id: "asc" }],
    });
    const visible = members.filter((member) => member.deletedAt === null).map((m) => m.id);
    const requested = new Set(order.novelIds);
    if (
      requested.size !== order.novelIds.length ||
      requested.size !== visible.length ||
      visible.some((novelId) => !requested.has(novelId))
    ) {
      throw new ApiError(
        "invalid_request",
        "The new order must list every book in the series exactly once.",
        { details: { issues: [{ path: "novelIds", message: "Does not match the series." }] } },
      );
    }
    const trashed = members.filter((member) => member.deletedAt !== null).map((m) => m.id);
    const final = [...order.novelIds, ...trashed];

    // Two passes keep the unique (seriesId, seriesRank) index satisfied throughout.
    for (const novelId of final) {
      await tx.novel.update({
        where: { id: novelId },
        data: { seriesRank: placeholderRank(novelId) },
      });
    }
    const ranks = evenRanks(final.length);
    for (const [index, novelId] of final.entries()) {
      const rank = ranks[index];
      if (rank === undefined) throw new Error("Rank list shorter than book list.");
      await tx.novel.update({ where: { id: novelId }, data: { seriesRank: rank } });
    }
    const result = await tx.series.updateMany({
      where: { id, version: order.expectedVersion },
      data: { version: { increment: 1 } },
    });
    assertUpdated(
      result.count,
      await tx.series.findUnique({ where: { id }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "series.reorder",
      objectType: "series",
      objectId: id,
      requestId: context.requestId,
      metadata: { books: order.novelIds.length },
    });
  });
  return getSeries(client, actor, id);
}

export async function changeSeriesLifecycle(
  client: Db,
  actor: Actor,
  id: string,
  request: LifecycleRequest,
  context: ServiceContext = {},
): Promise<SeriesDto> {
  const now = context.now ?? new Date();
  await client.$transaction(async (tx) => {
    const row = await loadSeries(tx, actor, id, "library.write");
    if (row.version !== request.expectedVersion) throw versionConflict(row.version);
    const data: Prisma.SeriesUncheckedUpdateManyInput = {};
    switch (request.action) {
      case "archive":
        if (row.deletedAt) throw conflict("This series is in the trash.", "in_trash");
        if (row.archivedAt) return;
        data.archivedAt = now;
        break;
      case "unarchive":
        if (row.deletedAt) throw conflict("This series is in the trash.", "in_trash");
        if (!row.archivedAt) return;
        data.archivedAt = null;
        break;
      case "trash":
        if (row.deletedAt) return;
        // Never leave books inside a series nobody can see (MP§5 invariants).
        if (row.novels.length > 0) {
          throw conflict(
            `This series still has ${String(row.novels.length)} book(s). Move them out of the series or to the trash first.`,
            "series_not_empty",
            { books: row.novels.length },
          );
        }
        data.deletedAt = now;
        break;
      case "untrash":
        if (!row.deletedAt) return;
        data.deletedAt = null;
        break;
    }
    const result = await tx.series.updateMany({
      where: { id, version: request.expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    assertUpdated(
      result.count,
      await tx.series.findUnique({ where: { id }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: `series.${request.action}`,
      objectType: "series",
      objectId: id,
      requestId: context.requestId,
    });
  });
  return getSeries(client, actor, id);
}

export async function purgeSeries(
  client: Db,
  actor: Actor,
  id: string,
  request: PurgeRequest,
  context: ServiceContext = {},
): Promise<void> {
  await client.$transaction(async (tx) => {
    const row = await loadSeries(tx, actor, id, "library.purge");
    if (row.version !== request.expectedVersion) throw versionConflict(row.version);
    if (!row.deletedAt) {
      throw conflict(
        "Move the series to the trash before deleting it permanently.",
        "not_in_trash",
      );
    }
    if (request.confirmTitle.trim() !== row.title.trim()) {
      throw new ApiError("invalid_request", "Type the series title exactly to confirm.", {
        details: { issues: [{ path: "confirmTitle", message: "Does not match the title." }] },
      });
    }
    // Books in the trash still belong to the series: they must be purged or restored first.
    const members = await tx.novel.count({ where: { seriesId: id } });
    if (members > 0) {
      throw conflict(
        `${String(members)} book(s) in the trash still belong to this series. Delete or restore them first.`,
        "series_has_books",
        { books: members },
      );
    }
    const entries = await purgeCodex(tx, { novelId: null, seriesId: id }, context.now);
    await tx.series.delete({ where: { id } });
    if (row.coverAssetId) await orphanAsset(tx, row.coverAssetId, context.now);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "series.purge",
      objectType: "series",
      objectId: id,
      requestId: context.requestId,
      metadata: { hadCover: row.coverAssetId !== null, entries },
    });
  });
}

/** Manual library order among series: place after `afterId` (or first when null). */
export async function moveSeries(
  client: Db,
  actor: Actor,
  id: string,
  move: LibraryMove,
  context: ServiceContext = {},
): Promise<SeriesDto> {
  await client.$transaction(async (tx) => {
    const row = await loadSeries(tx, actor, id, "library.write");
    if (row.version !== move.expectedVersion) throw versionConflict(row.version);
    if (move.afterId === id) {
      throw new ApiError("invalid_request", "A series cannot be placed after itself.");
    }
    await lockLibrary(tx, row.workspaceId);
    const rankFor = async (): Promise<string> => {
      let before: string | null = null;
      if (move.afterId) {
        const after = await tx.series.findFirst({
          where: { id: move.afterId, workspaceId: row.workspaceId },
          select: { libraryRank: true },
        });
        if (!after) throw notFound();
        before = after.libraryRank;
      }
      const next = await tx.series.findFirst({
        where: {
          workspaceId: row.workspaceId,
          id: { not: id },
          ...(before === null ? {} : { libraryRank: { gt: before } }),
        },
        select: { libraryRank: true },
        orderBy: { libraryRank: "asc" },
      });
      return rankBetween(before, next?.libraryRank ?? null);
    };
    let rank = await rankFor();
    if (needsRebalance(rank)) {
      await rebalanceSeriesRanks(tx, row.workspaceId);
      rank = await rankFor();
    }
    const result = await tx.series.updateMany({
      where: { id, version: move.expectedVersion },
      data: { libraryRank: rank, version: { increment: 1 } },
    });
    assertUpdated(
      result.count,
      await tx.series.findUnique({ where: { id }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "library.move",
      objectType: "series",
      objectId: id,
      requestId: context.requestId,
      metadata: { afterId: move.afterId },
    });
  });
  return getSeries(client, actor, id);
}
