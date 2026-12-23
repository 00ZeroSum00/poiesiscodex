import "server-only";
import {
  appendBodyTx,
  applySetupTx,
  resolveTemplate,
} from "@/server/services/structure/templates.ts";
import { purgeImports } from "@/server/services/import/import.ts";
import { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import { purgeCodex, purgeNovelLinks } from "@/server/services/codex/purge.ts";
import { resolveLeavingSeries } from "@/server/services/codex/scope.ts";
import {
  assertUpdated,
  conflict,
  COVER_SELECT,
  coverDto,
  iso,
  lockLibrary,
  workspaceOf,
} from "@/server/services/library/common.ts";
import {
  evenRanks,
  needsRebalance,
  placeholderRank,
  rankBetween,
} from "@/server/services/library/ranks.ts";
import { readExportDefaults } from "@/shared/schemas/export.ts";
import { formatSeriesNumber } from "@/shared/schemas/library.ts";
import type {
  LibraryMove,
  LibraryQuery,
  LifecycleRequest,
  NovelCreate,
  NovelDto,
  NovelUpdate,
  Page,
  PurgeRequest,
} from "@/shared/schemas/library.ts";

// Novels (LIB-001, LIB-006, LIB-007, FND-020). Every function takes an Actor, resolves
// the novel to its workspace and checks permission before anything else; a novel in
// another workspace is indistinguishable from a missing one (404).

export interface ServiceContext {
  requestId?: string | undefined;
  now?: Date | undefined;
}

const NOVEL_INCLUDE = {
  cover: { select: COVER_SELECT },
  series: { select: { id: true, title: true, archivedAt: true, deletedAt: true } },
} as const satisfies Prisma.NovelInclude;

type NovelRow = Prisma.NovelGetPayload<{ include: typeof NOVEL_INCLUDE }>;

type Positions = Map<string, { position: number; total: number }>;

/** 1-based reading positions of non-trashed books, for every series in `seriesIds`. */
export async function seriesPositions(client: Db | Tx, seriesIds: string[]): Promise<Positions> {
  const positions: Positions = new Map();
  if (seriesIds.length === 0) return positions;
  const members = await client.novel.findMany({
    where: { seriesId: { in: seriesIds }, deletedAt: null },
    select: { id: true, seriesId: true },
    orderBy: [{ seriesRank: "asc" }, { id: "asc" }],
  });
  const totals = new Map<string, number>();
  for (const member of members) {
    const seriesId = member.seriesId ?? "";
    const position = (totals.get(seriesId) ?? 0) + 1;
    totals.set(seriesId, position);
    positions.set(member.id, { position, total: 0 });
  }
  for (const member of members) {
    const entry = positions.get(member.id);
    if (entry) entry.total = totals.get(member.seriesId ?? "") ?? 0;
  }
  return positions;
}

function toDto(row: NovelRow, positions: Positions): NovelDto {
  const place = positions.get(row.id);
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    authorName: row.authorName,
    penName: row.penName,
    description: row.description,
    status: row.status,
    defaultPov: row.defaultPov,
    defaultTense: row.defaultTense,
    language: row.language,
    exportDefaults: readExportDefaults(row.exportDefaults),
    chatMentions: row.chatMentions,
    series: row.series
      ? {
          id: row.series.id,
          title: row.series.title,
          position: place?.position ?? 0,
          total: place?.total ?? 0,
          number: row.seriesNumber === null ? null : Number(row.seriesNumber),
        }
      : null,
    cover: coverDto(row.cover),
    // A book in an archived series counts as archived (it is hidden with its series).
    archivedAt: iso(row.archivedAt ?? row.series?.archivedAt ?? null),
    deletedAt: iso(row.deletedAt),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toDtos(client: Db | Tx, rows: NovelRow[]): Promise<NovelDto[]> {
  const seriesIds = [...new Set(rows.flatMap((row) => (row.seriesId ? [row.seriesId] : [])))];
  const positions = await seriesPositions(client, seriesIds);
  return rows.map((row) => toDto(row, positions));
}

export function showFilter(show: LibraryQuery["show"]): Prisma.NovelWhereInput {
  switch (show) {
    case "active":
      return {
        deletedAt: null,
        archivedAt: null,
        OR: [{ seriesId: null }, { series: { archivedAt: null, deletedAt: null } }],
      };
    case "archived":
      return {
        deletedAt: null,
        OR: [{ archivedAt: { not: null } }, { series: { archivedAt: { not: null } } }],
      };
    case "trash":
      return { deletedAt: { not: null } };
  }
}

function orderFor(sort: LibraryQuery["sort"]): Prisma.NovelOrderByWithRelationInput[] {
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

export async function listNovels(
  client: Db,
  actor: Actor,
  query: LibraryQuery,
): Promise<Page<NovelDto>> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const search = query.q
    ? {
        OR: (["title", "subtitle", "authorName", "penName", "description"] as const).map(
          (field) => ({ [field]: { contains: query.q, mode: "insensitive" as const } }),
        ),
      }
    : {};
  const rows = await client.novel.findMany({
    where: {
      AND: [
        { workspaceId },
        showFilter(query.show),
        query.status ? { status: query.status } : {},
        query.seriesId ? { seriesId: query.seriesId } : {},
        search,
      ],
    },
    include: NOVEL_INCLUDE,
    orderBy: orderFor(query.sort),
    take: query.limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, query.limit);
  return {
    items: await toDtos(client, page),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  };
}

/** Loads a novel and checks `action` on it; missing and forbidden are both 404. */
async function loadNovel(
  client: Db | Tx,
  actor: Actor,
  id: string,
  action: "library.read" | "library.write" | "library.purge",
): Promise<NovelRow> {
  const row = await client.novel.findUnique({ where: { id }, include: NOVEL_INCLUDE });
  if (!row) throw notFound();
  assertCan(actor, action, { type: "novel", id: row.id, workspaceId: row.workspaceId });
  return row;
}

export async function getNovel(client: Db | Tx, actor: Actor, id: string): Promise<NovelDto> {
  const row = await loadNovel(client, actor, id, "library.read");
  const [dto] = await toDtos(client, [row]);
  if (!dto) throw notFound();
  return dto;
}

/** Rewrites every novel's library rank evenly, keeping the current order. */
async function rebalanceNovelRanks(tx: Tx, workspaceId: string): Promise<void> {
  const rows = await tx.novel.findMany({
    where: { workspaceId },
    select: { id: true },
    orderBy: [{ libraryRank: "asc" }, { id: "asc" }],
  });
  for (const row of rows) {
    await tx.novel.update({
      where: { id: row.id },
      data: { libraryRank: placeholderRank(row.id) },
    });
  }
  const ranks = evenRanks(rows.length);
  for (const [index, row] of rows.entries()) {
    const rank = ranks[index];
    if (rank === undefined) throw new Error("Rank list shorter than row list.");
    await tx.novel.update({ where: { id: row.id }, data: { libraryRank: rank } });
  }
}

/** Rank for a new novel at the top of the manual order. */
export async function topNovelRank(tx: Tx, workspaceId: string): Promise<string> {
  const first = await tx.novel.findFirst({
    where: { workspaceId },
    select: { libraryRank: true },
    orderBy: { libraryRank: "asc" },
  });
  const rank = rankBetween(null, first?.libraryRank ?? null);
  if (!needsRebalance(rank)) return rank;
  await rebalanceNovelRanks(tx, workspaceId);
  return topNovelRank(tx, workspaceId);
}

/** Rank after the last book of a series. Series reorders rewrite all ranks, so no rebalance. */
async function endOfSeriesRank(tx: Tx, seriesId: string): Promise<string> {
  const last = await tx.novel.findFirst({
    where: { seriesId },
    select: { seriesRank: true },
    orderBy: { seriesRank: "desc" },
  });
  return rankBetween(last?.seriesRank ?? null, null);
}

/** A series the novel may join: same workspace (else 404), not archived or in the trash. */
async function joinableSeries(tx: Tx, workspaceId: string, seriesId: string) {
  const series = await tx.series.findFirst({
    where: { id: seriesId, workspaceId },
    select: { id: true, archivedAt: true, deletedAt: true },
  });
  if (!series) throw notFound();
  if (series.deletedAt || series.archivedAt) {
    throw conflict("That series is archived or in the trash. Restore it first.", "series_inactive");
  }
  return series;
}

export async function createNovel(
  client: Db,
  actor: Actor,
  input: NovelCreate,
  context: ServiceContext = {},
): Promise<NovelDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.write", { type: "workspace", id: workspaceId });
  const user = await client.user.findUnique({
    where: { id: actor.userId },
    select: { name: true },
  });
  const id = newId();
  const template = input.templateId
    ? await resolveTemplate(client, workspaceId, input.templateId)
    : null;
  const defaults = template?.setup?.novel ?? {};
  await client.$transaction(async (tx) => {
    await lockLibrary(tx, workspaceId);
    let seriesRank: string | null = null;
    if (input.seriesId) {
      const series = await joinableSeries(tx, workspaceId, input.seriesId);
      seriesRank = await endOfSeriesRank(tx, series.id);
      await tx.series.update({ where: { id: series.id }, data: { version: { increment: 1 } } });
    }
    await tx.novel.create({
      data: {
        id,
        workspaceId,
        title: input.title,
        subtitle: input.subtitle ?? "",
        authorName: input.authorName ?? user?.name ?? "",
        penName: input.penName ?? "",
        description: input.description ?? "",
        status: input.status ?? "planning",
        language: input.language ?? defaults.language ?? "en",
        defaultPov: defaults.defaultPov ?? null,
        defaultTense: defaults.defaultTense ?? null,
        ...(defaults.exportDefaults ? { exportDefaults: defaults.exportDefaults } : {}),
        seriesId: input.seriesId ?? null,
        seriesRank,
        libraryRank: await topNovelRank(tx, workspaceId),
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "novel.create",
      objectType: "novel",
      objectId: id,
      requestId: context.requestId,
      metadata: { seriesId: input.seriesId ?? null, template: input.templateId ?? null },
    });
    if (template && input.templateId) {
      const novel = { id, workspaceId };
      if (template.setup) await applySetupTx(tx, novel, template.setup);
      await appendBodyTx(
        tx,
        actor,
        novel,
        template.body,
        "structure.template_applied",
        { template: input.templateId },
        context,
      );
    }
  });
  return getNovel(client, actor, id);
}

const EDITABLE = [
  "chatMentions",
  "title",
  "subtitle",
  "authorName",
  "penName",
  "description",
  "status",
  "language",
  "defaultPov",
  "defaultTense",
] as const;

/** Refuses a book number another book of the series already has (trashed books included). */
async function assertSeriesNumberFree(
  tx: Tx,
  seriesId: string,
  novelId: string,
  value: number,
): Promise<void> {
  const other = await tx.novel.findFirst({
    where: { seriesId, seriesNumber: value, id: { not: novelId } },
    select: { id: true, title: true, deletedAt: true },
  });
  if (other) {
    throw conflict(
      `“${other.title}”${other.deletedAt ? " (in the trash)" : ""} is already book ${formatSeriesNumber(value)} of this series. Choose another number.`,
      "series_number_taken",
      { novelId: other.id },
    );
  }
}

export async function updateNovel(
  client: Db,
  actor: Actor,
  id: string,
  patch: NovelUpdate,
  context: ServiceContext = {},
): Promise<NovelDto> {
  try {
    await client.$transaction(async (tx) => {
      const row = await loadNovel(tx, actor, id, "library.write");
      if (row.version !== patch.expectedVersion) throw versionConflict(row.version);
      if (row.deletedAt) {
        throw conflict("This novel is in the trash. Restore it before editing.", "in_trash");
      }

      const data: Prisma.NovelUncheckedUpdateManyInput = {};
      const changed: string[] = [];
      for (const field of EDITABLE) {
        if (patch[field] !== undefined && patch[field] !== row[field]) {
          Object.assign(data, { [field]: patch[field] });
          changed.push(field);
        }
      }

      let seriesChange: { from: string | null; to: string | null } | null = null;
      let codex: { resolution: string; copied: number } | null = null;
      if (patch.seriesId !== undefined && patch.seriesId !== row.seriesId) {
        await lockLibrary(tx, row.workspaceId);
        if (row.seriesId) {
          codex = await resolveLeavingSeries(
            tx,
            actor,
            row,
            row.seriesId,
            patch.codexResolution,
            context.now ?? new Date(),
          );
        }
        // A book number belongs to one series: it goes with the old one.
        data.seriesNumber = null;
        if (row.seriesNumber !== null) changed.push("seriesNumber");
        if (patch.seriesId === null) {
          data.seriesId = null;
          data.seriesRank = null;
        } else {
          const series = await joinableSeries(tx, row.workspaceId, patch.seriesId);
          data.seriesId = series.id;
          data.seriesRank = await endOfSeriesRank(tx, series.id);
        }
        for (const seriesId of [row.seriesId, patch.seriesId]) {
          if (seriesId) {
            await tx.series.update({
              where: { id: seriesId },
              data: { version: { increment: 1 } },
            });
          }
        }
        seriesChange = { from: row.seriesId, to: patch.seriesId };
        changed.push("series");
      }

      if (patch.seriesNumber !== undefined) {
        const seriesId = patch.seriesId === undefined ? row.seriesId : patch.seriesId;
        const current = seriesChange || row.seriesNumber === null ? null : Number(row.seriesNumber);
        if (patch.seriesNumber !== null && seriesId === null) {
          throw conflict(
            "Only a book in a series has a book number. Add it to a series first.",
            "not_in_series",
          );
        }
        if (patch.seriesNumber !== current) {
          if (patch.seriesNumber !== null && seriesId !== null) {
            await assertSeriesNumberFree(tx, seriesId, id, patch.seriesNumber);
          }
          data.seriesNumber = patch.seriesNumber;
          if (!changed.includes("seriesNumber")) changed.push("seriesNumber");
        }
      }

      if (patch.exportDefaults !== undefined) {
        const merged = { ...readExportDefaults(row.exportDefaults), ...patch.exportDefaults };
        if (JSON.stringify(merged) !== JSON.stringify(readExportDefaults(row.exportDefaults))) {
          data.exportDefaults = merged;
          changed.push("exportDefaults");
        }
      }

      if (changed.length === 0) return;
      const result = await tx.novel.updateMany({
        where: { id, version: patch.expectedVersion },
        data: { ...data, version: { increment: 1 } },
      });
      assertUpdated(
        result.count,
        await tx.novel.findUnique({ where: { id }, select: { version: true } }),
      );
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "novel.update",
        objectType: "novel",
        objectId: id,
        requestId: context.requestId,
        metadata: {
          fields: changed.join(","),
          ...(seriesChange ? { fromSeriesId: seriesChange.from, toSeriesId: seriesChange.to } : {}),
          ...(codex ? { codexResolution: codex.resolution, codexCopied: codex.copied } : {}),
        },
      });
    });
  } catch (error) {
    // Two saves at once that pass the check above: the unique index decides (ADR-137).
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002" &&
      JSON.stringify(error.meta ?? {}).includes("seriesNumber")
    ) {
      throw conflict(
        "Another book of this series already has that number. Choose another number.",
        "series_number_taken",
      );
    }
    throw error;
  }
  return getNovel(client, actor, id);
}

export async function changeNovelLifecycle(
  client: Db,
  actor: Actor,
  id: string,
  request: LifecycleRequest,
  context: ServiceContext = {},
): Promise<NovelDto> {
  const now = context.now ?? new Date();
  await client.$transaction(async (tx) => {
    const row = await loadNovel(tx, actor, id, "library.write");
    if (row.version !== request.expectedVersion) throw versionConflict(row.version);

    const data: Prisma.NovelUncheckedUpdateManyInput = {};
    switch (request.action) {
      case "archive":
        if (row.deletedAt) throw conflict("This novel is in the trash.", "in_trash");
        if (row.archivedAt) return;
        data.archivedAt = now;
        break;
      case "unarchive":
        if (row.deletedAt) throw conflict("This novel is in the trash.", "in_trash");
        if (!row.archivedAt && !row.series?.archivedAt) return;
        data.archivedAt = null;
        break;
      case "trash":
        if (row.deletedAt) return;
        data.deletedAt = now;
        break;
      case "untrash":
        if (!row.deletedAt) return;
        data.deletedAt = null;
        break;
    }

    // Coming back while the series is archived or in the trash would leave the book
    // hidden inside it: the owner must choose to restore it as a standalone novel.
    const restoring = request.action === "unarchive" || request.action === "untrash";
    if (restoring && row.series && (row.series.archivedAt || row.series.deletedAt)) {
      if (!request.detachFromSeries) {
        throw conflict(
          `This novel belongs to the series “${row.series.title}”, which is archived or in the trash. Restore the series, or restore this novel on its own.`,
          "series_inactive",
          { seriesId: row.series.id },
        );
      }
      await lockLibrary(tx, row.workspaceId);
      await resolveLeavingSeries(tx, actor, row, row.series.id, request.codexResolution, now);
      data.seriesId = null;
      data.seriesRank = null;
      data.seriesNumber = null;
      await tx.series.update({ where: { id: row.series.id }, data: { version: { increment: 1 } } });
    }

    const result = await tx.novel.updateMany({
      where: { id, version: request.expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    assertUpdated(
      result.count,
      await tx.novel.findUnique({ where: { id }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: `novel.${request.action}`,
      objectType: "novel",
      objectId: id,
      requestId: context.requestId,
      metadata:
        data.seriesId === null && row.seriesId ? { detachedFromSeriesId: row.seriesId } : {},
    });
  });
  return getNovel(client, actor, id);
}

/** Permanent deletion (FND-020): only from the trash, owner only, title typed to confirm. */
export async function purgeNovel(
  client: Db,
  actor: Actor,
  id: string,
  request: PurgeRequest,
  context: ServiceContext = {},
): Promise<void> {
  await client.$transaction(async (tx) => {
    const row = await loadNovel(tx, actor, id, "library.purge");
    if (row.version !== request.expectedVersion) throw versionConflict(row.version);
    if (!row.deletedAt) {
      throw conflict("Move the novel to the trash before deleting it permanently.", "not_in_trash");
    }
    if (request.confirmTitle.trim() !== row.title.trim()) {
      throw new ApiError("invalid_request", "Type the novel's title exactly to confirm.", {
        details: { issues: [{ path: "confirmTitle", message: "Does not match the title." }] },
      });
    }
    // The owner confirmed deleting the whole novel, so its structure goes with it
    // (children first; label links cascade with their scenes and labels).
    await purgeNovelLinks(tx, id);
    await tx.sceneDetailChange.deleteMany({ where: { novelId: id } });
    await tx.sceneRevision.deleteMany({ where: { novelId: id } });
    await tx.sceneContent.deleteMany({ where: { novelId: id } });
    const scenes = await tx.scene.deleteMany({ where: { novelId: id } });
    const entries = await purgeCodex(tx, { novelId: id, seriesId: null }, context.now);
    await tx.chapter.deleteMany({ where: { novelId: id } });
    await tx.act.deleteMany({ where: { novelId: id } });
    await tx.sceneLabel.deleteMany({ where: { novelId: id } });
    await purgeImports(tx, id, context.now);
    await tx.novel.delete({ where: { id } });
    if (row.coverAssetId) await orphanAsset(tx, row.coverAssetId, context.now);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "novel.purge",
      objectType: "novel",
      objectId: id,
      requestId: context.requestId,
      metadata: { hadCover: row.coverAssetId !== null, scenes: scenes.count, entries },
    });
  });
}

/** Manual library order: place the novel after `afterId` (or first when null). */
export async function moveNovel(
  client: Db,
  actor: Actor,
  id: string,
  move: LibraryMove,
  context: ServiceContext = {},
): Promise<NovelDto> {
  await client.$transaction(async (tx) => {
    const row = await loadNovel(tx, actor, id, "library.write");
    if (row.version !== move.expectedVersion) throw versionConflict(row.version);
    if (move.afterId === id) {
      throw new ApiError("invalid_request", "A novel cannot be placed after itself.");
    }
    await lockLibrary(tx, row.workspaceId);

    const rankFor = async (): Promise<string> => {
      let before: string | null = null;
      if (move.afterId) {
        const after = await tx.novel.findFirst({
          where: { id: move.afterId, workspaceId: row.workspaceId },
          select: { libraryRank: true },
        });
        if (!after) throw notFound();
        before = after.libraryRank;
      }
      const next = await tx.novel.findFirst({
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
      await rebalanceNovelRanks(tx, row.workspaceId);
      rank = await rankFor();
    }
    const result = await tx.novel.updateMany({
      where: { id, version: move.expectedVersion },
      data: { libraryRank: rank, version: { increment: 1 } },
    });
    assertUpdated(
      result.count,
      await tx.novel.findUnique({ where: { id }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "novel.move",
      objectType: "novel",
      objectId: id,
      requestId: context.requestId,
      metadata: { afterId: move.afterId },
    });
  });
  return getNovel(client, actor, id);
}

/** Novels the actor can open, for the project switcher (active and archived, not trash). */
export async function listNovelChoices(
  client: Db,
  actor: Actor,
): Promise<{ id: string; title: string; archived: boolean }[]> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const rows = await client.novel.findMany({
    where: { workspaceId, deletedAt: null },
    select: { id: true, title: true, archivedAt: true, series: { select: { archivedAt: true } } },
    orderBy: [{ libraryRank: "asc" }, { id: "asc" }],
    take: 500,
  });
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    archived: row.archivedAt !== null || (row.series?.archivedAt ?? null) !== null,
  }));
}
