import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { assertCan, can, type Action, type Actor } from "@/server/permissions/index.ts";
import { storedBytesOf } from "@/server/services/assets/images.ts";
import {
  processLibraryImage,
  uploadHash,
  type ProcessedLibraryImage,
} from "@/server/services/assets/library-images.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import { writeVariants } from "@/server/services/assets/storage.ts";
import { assertUpdated, conflict, lockLibrary } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import type {
  AssetLinkDto,
  AssetLinkTarget,
  AssetScope,
  LibraryAssetDto,
  LibraryAssetListQuery,
  LibraryAssetUpdate,
  LibraryUploadFields,
  StorageUsageDto,
} from "@/shared/schemas/assets.ts";
import { formatBytes } from "@/shared/text/bytes.ts";

// Asset library: images and maps (ADR-122), within the workspace's storage limit (ADR-124).
// A library image belongs to the whole library, a series or a novel, and is seen from a
// novel when it belongs to that novel, its series or the whole library. Items of a trashed
// novel or series are not found until it is restored. Editors may add and change images;
// permanent deletion is the owner's (history/purge.ts).

export interface Owner {
  workspaceId: string;
  novelId: string | null;
  seriesId: string | null;
}

const include = {
  asset: true,
  novel: { select: { title: true, deletedAt: true } },
  series: { select: { title: true, deletedAt: true } },
  links: {
    include: {
      entry: { select: { id: true, name: true } },
      scene: { select: { id: true, title: true, novelId: true } },
    },
    orderBy: { createdAt: "asc" },
  },
} satisfies Prisma.LibraryAssetInclude;

type Row = Prisma.LibraryAssetGetPayload<{ include: typeof include }>;

function workspaceOf(actor: Actor): string {
  if (!actor.workspace) throw notFound();
  return actor.workspace.id;
}

/** The owner a new image or research document goes to, checked for the action. */
export async function scopeOwner(
  client: Db | Tx,
  actor: Actor,
  scope: AssetScope,
  action: Action,
): Promise<Owner & { title: string }> {
  const workspaceId = workspaceOf(actor);
  if (scope.level === "account") {
    assertCan(actor, action, { type: "workspace", id: workspaceId });
    return { workspaceId, novelId: null, seriesId: null, title: "All novels" };
  }
  if (scope.level === "novel") {
    const novel = await client.novel.findFirst({
      where: { id: scope.novelId, workspaceId, deletedAt: null },
      select: { id: true, title: true },
    });
    if (!novel) throw notFound();
    assertCan(actor, action, { type: "novel", id: novel.id, workspaceId });
    return { workspaceId, novelId: novel.id, seriesId: null, title: novel.title };
  }
  const series = await client.series.findFirst({
    where: { id: scope.seriesId, workspaceId, deletedAt: null },
    select: { id: true, title: true },
  });
  if (!series) throw notFound();
  assertCan(actor, action, { type: "series", id: series.id, workspaceId });
  return { workspaceId, novelId: null, seriesId: series.id, title: series.title };
}

/** Whether the actor may do this to a library item (its novel or series not in the trash). */
export function rowAllowed(
  actor: Actor,
  row: Pick<Row, "workspaceId" | "novelId" | "seriesId" | "novel" | "series">,
  action: Action,
): boolean {
  if (row.novel?.deletedAt || row.series?.deletedAt) return false;
  if (row.novelId)
    return can(actor, action, { type: "novel", id: row.novelId, workspaceId: row.workspaceId });
  if (row.seriesId)
    return can(actor, action, { type: "series", id: row.seriesId, workspaceId: row.workspaceId });
  return can(actor, action, { type: "workspace", id: row.workspaceId });
}

/** A library item the actor may do this to; 404 otherwise. */
export async function loadRow(
  client: Db | Tx,
  actor: Actor,
  id: string,
  action: Action,
): Promise<Row> {
  const row = await client.libraryAsset.findFirst({
    where: { id, workspaceId: workspaceOf(actor) },
    include,
  });
  if (!row || !rowAllowed(actor, row, action)) throw notFound();
  return row;
}

/** Library-image access for permanent deletion (history/purge.ts). */
export async function libraryAssetForPurge(tx: Tx, actor: Actor, id: string) {
  return loadRow(tx, actor, id, "library.purge");
}

function dto(row: Row): LibraryAssetDto {
  return {
    id: row.id,
    assetId: row.assetId,
    title: row.title,
    caption: row.caption,
    altText: row.altText,
    folder: row.folder,
    tags: row.tags,
    isMap: row.isMap,
    scope: row.novelId
      ? { level: "novel", id: row.novelId, title: row.novel?.title ?? "" }
      : row.seriesId
        ? { level: "series", id: row.seriesId, title: row.series?.title ?? "" }
        : { level: "account", id: null, title: "All novels" },
    width: row.asset.width,
    height: row.asset.height,
    storedBytes: row.asset.storedBytes,
    originalName: row.asset.originalName,
    version: row.version,
    archived: row.archivedAt !== null,
    trashed: row.deletedAt !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    links: row.links.flatMap((link): AssetLinkDto[] =>
      link.entry
        ? [{ kind: "entry" as const, id: link.entry.id, title: link.entry.name, novelId: null }]
        : link.scene
          ? [
              {
                kind: "scene" as const,
                id: link.scene.id,
                title: link.scene.title || "Untitled scene",
                novelId: link.scene.novelId,
              },
            ]
          : [],
    ),
  };
}

// ----- Reading ----------------------------------------------------------------------------

export async function listLibraryAssets(
  client: Db,
  actor: Actor,
  query: LibraryAssetListQuery,
): Promise<LibraryAssetDto[]> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const where: Prisma.LibraryAssetWhereInput = { workspaceId };
  if (query.view === "active") Object.assign(where, { archivedAt: null, deletedAt: null });
  if (query.view === "archived")
    Object.assign(where, { archivedAt: { not: null }, deletedAt: null });
  if (query.view === "trash") where.deletedAt = { not: null };
  const and: Prisma.LibraryAssetWhereInput[] = [];
  if (query.novelId) {
    const novel = await client.novel.findFirst({
      where: { id: query.novelId, workspaceId, deletedAt: null },
      select: { id: true, seriesId: true },
    });
    if (!novel) throw notFound();
    assertCan(actor, "library.read", { type: "novel", id: novel.id, workspaceId });
    and.push({
      OR: [
        { novelId: novel.id },
        ...(novel.seriesId ? [{ seriesId: novel.seriesId }] : []),
        { novelId: null, seriesId: null },
      ],
    });
  }
  if (query.entryId) and.push({ links: { some: { entryId: query.entryId } } });
  if (query.sceneId) and.push({ links: { some: { sceneId: query.sceneId } } });
  if (query.folder !== undefined) where.folder = query.folder;
  if (query.tag) where.tags = { has: query.tag };
  const q = query.q?.trim();
  if (q)
    and.push({
      OR: [
        { title: { contains: q, mode: "insensitive" } },
        { caption: { contains: q, mode: "insensitive" } },
        { altText: { contains: q, mode: "insensitive" } },
        { tags: { has: q } },
      ],
    });
  if (and.length > 0) where.AND = and;
  const rows = await client.libraryAsset.findMany({
    where,
    include,
    orderBy: [{ folder: "asc" }, { title: "asc" }, { createdAt: "asc" }],
    take: 1000,
  });
  return rows.filter((row) => rowAllowed(actor, row, "library.read")).map(dto);
}

export async function getLibraryAsset(
  client: Db,
  actor: Actor,
  id: string,
): Promise<LibraryAssetDto> {
  return dto(await loadRow(client, actor, id, "library.read"));
}

// ----- Storage limit (ADR-124) ------------------------------------------------------------

export async function usedBytes(client: Db | Tx, workspaceId: string): Promise<number> {
  const sum = await client.asset.aggregate({
    where: { workspaceId, status: { not: "orphaned" } },
    _sum: { storedBytes: true },
  });
  return sum._sum.storedBytes ?? 0;
}

async function quotaOf(client: Db | Tx, workspaceId: string) {
  const workspace = await client.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { storageQuotaBytes: true, version: true },
  });
  return { quota: Number(workspace.storageQuotaBytes), version: workspace.version };
}

/** Refuses an addition that would pass the limit, with what is used and what is left. */
export async function assertRoom(
  client: Db | Tx,
  workspaceId: string,
  adding: number,
  used?: number,
) {
  const { quota } = await quotaOf(client, workspaceId);
  const current = used ?? (await usedBytes(client, workspaceId));
  if (current + adding <= quota) return;
  const left = Math.max(0, quota - current);
  throw new ApiError(
    "conflict",
    `There isn't room for this file: it needs about ${formatBytes(adding)}, and ${formatBytes(left)} of the ${formatBytes(quota)} storage limit is left. Delete files permanently from the trash, or ask the owner to raise the limit in Settings.`,
    { details: { reason: "storage_full", usedBytes: current, quotaBytes: quota } },
  );
}

export async function storageUsage(client: Db, actor: Actor): Promise<StorageUsageDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const [{ quota, version }, groups] = await Promise.all([
    quotaOf(client, workspaceId),
    client.asset.groupBy({
      by: ["kind"],
      where: { workspaceId, status: { not: "orphaned" } },
      _sum: { storedBytes: true },
    }),
  ]);
  const byKind = groups
    .map((g) => ({ kind: g.kind, bytes: g._sum.storedBytes ?? 0 }))
    .filter((g) => g.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes);
  return {
    usedBytes: byKind.reduce((sum, g) => sum + g.bytes, 0),
    quotaBytes: quota,
    version,
    byKind,
  };
}

/** Owner only (as permanent deletion is): changing the limit never deletes anything. */
export async function setStorageQuota(
  client: Db,
  actor: Actor,
  input: { quotaGb: number; expectedVersion: number },
  context: ServiceContext = {},
): Promise<StorageUsageDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.purge", { type: "workspace", id: workspaceId });
  await client.$transaction(async (tx) => {
    const bytes = BigInt(input.quotaGb) * 1024n * 1024n * 1024n;
    const { count } = await tx.workspace.updateMany({
      where: { id: workspaceId, version: input.expectedVersion },
      data: { storageQuotaBytes: bytes, version: { increment: 1 } },
    });
    assertUpdated(
      count,
      await tx.workspace.findUnique({ where: { id: workspaceId }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "workspace.storage_quota",
      objectType: "workspace",
      objectId: workspaceId,
      requestId: context.requestId,
      metadata: { quotaGb: input.quotaGb },
    });
  });
  return storageUsage(client, actor);
}

// ----- Uploading --------------------------------------------------------------------------

async function assertNotDuplicate(client: Db | Tx, workspaceId: string, sha256: string) {
  const existing = await client.libraryAsset.findFirst({
    where: { workspaceId, asset: { sha256, kind: "library_image", status: "ready" } },
    select: { id: true, title: true, deletedAt: true },
  });
  if (!existing) return;
  throw new ApiError(
    "conflict",
    existing.deletedAt
      ? `This image is already in the trash as “${existing.title}”. Restore it instead.`
      : `This image is already in your library as “${existing.title}”.`,
    {
      details: {
        reason: "duplicate",
        libraryAssetId: existing.id,
        trashed: existing.deletedAt !== null,
      },
    },
  );
}

export async function uploadLibraryAsset(
  client: Db,
  actor: Actor,
  upload: { file: Buffer; originalName: string; fields: LibraryUploadFields },
  context: ServiceContext = {},
): Promise<LibraryAssetDto> {
  const owner = await scopeOwner(client, actor, upload.fields.scope, "library.write");
  // Cheap checks before the image work: duplicates, and room for at least the upload.
  await assertNotDuplicate(client, owner.workspaceId, uploadHash(upload.file));
  await assertRoom(client, owner.workspaceId, upload.file.length);
  const processed: ProcessedLibraryImage = await processLibraryImage(upload.file);
  const stored = storedBytesOf(processed);

  const assetId = newId();
  const storageKey = newId();
  const id = newId();
  await client.asset.create({
    data: {
      id: assetId,
      workspaceId: owner.workspaceId,
      kind: "library_image",
      status: "staged",
      storageKey,
      originalName: upload.originalName.slice(0, 255),
      mime: "image/webp",
      bytes: processed.bytes,
      storedBytes: stored,
      sha256: processed.uploadSha256,
      width: processed.width,
      height: processed.height,
      altText: upload.fields.altText,
      variants: processed.variants,
      createdById: actor.userId,
    },
  });
  try {
    await writeVariants(owner.workspaceId, storageKey, {
      original: processed.original,
      preview: processed.preview,
      thumb: processed.thumb,
    });
    await client.$transaction(async (tx) => {
      // Serialised per workspace so two uploads can't both take the last of the room.
      await lockLibrary(tx, owner.workspaceId);
      await assertNotDuplicate(tx, owner.workspaceId, processed.uploadSha256);
      const used = await usedBytes(tx, owner.workspaceId);
      await assertRoom(tx, owner.workspaceId, 0, used);
      await tx.libraryAsset.create({
        data: {
          id,
          workspaceId: owner.workspaceId,
          novelId: owner.novelId,
          seriesId: owner.seriesId,
          assetId,
          title: upload.fields.title,
          caption: upload.fields.caption,
          altText: upload.fields.altText,
          folder: upload.fields.folder,
          tags: upload.fields.tags,
          isMap: upload.fields.isMap,
          createdById: actor.userId,
        },
      });
      await tx.asset.update({ where: { id: assetId }, data: { status: "ready" } });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "asset.library_upload",
        objectType: "library_asset",
        objectId: id,
        requestId: context.requestId,
        metadata: {
          storedBytes: stored,
          type: processed.sourceMime,
          scope: owner.novelId ? "novel" : owner.seriesId ? "series" : "account",
        },
      });
    });
  } catch (error) {
    // Nothing points at the new files: schedule their removal.
    await client.$transaction((tx) => orphanAsset(tx, assetId)).catch(() => undefined);
    throw error;
  }
  return getLibraryAsset(client, actor, id);
}

// ----- Changing ---------------------------------------------------------------------------

export async function updateLibraryAsset(
  client: Db,
  actor: Actor,
  id: string,
  input: LibraryAssetUpdate,
  context: ServiceContext = {},
): Promise<LibraryAssetDto> {
  const row = await loadRow(client, actor, id, "library.write");
  const { expectedVersion, ...given } = input;
  // Only the fields sent are changed.
  const changes = Object.fromEntries(
    Object.entries(given).filter(([, value]) => value !== undefined),
  ) as Prisma.LibraryAssetUpdateManyMutationInput;
  await client.$transaction(async (tx) => {
    if (given.isMap === false) {
      // A map with layers or features stays a map (ADR-129): they would be hidden, not gone.
      // Taken before the Atlas's shared lock, so a feature can't be added in between.
      await tx.$queryRaw`SELECT 1 FROM "LibraryAsset" WHERE id = ${row.id}::uuid FOR NO KEY UPDATE`;
      const [layers, features] = await Promise.all([
        tx.mapLayer.count({ where: { libraryAssetId: row.id } }),
        tx.mapFeature.count({ where: { libraryAssetId: row.id } }),
      ]);
      if (layers + features > 0)
        throw conflict(
          "This map has layers or features in the Atlas. Delete them there before unticking Map.",
          "map_in_use",
          { layers, features },
        );
    }
    const { count } = await tx.libraryAsset.updateMany({
      where: { id: row.id, version: expectedVersion },
      data: { ...changes, version: { increment: 1 } },
    });
    assertUpdated(
      count,
      await tx.libraryAsset.findUnique({ where: { id: row.id }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "asset.library_update",
      objectType: "library_asset",
      objectId: row.id,
      requestId: context.requestId,
      metadata: { fields: Object.keys(changes).sort().join(",") },
    });
  });
  return getLibraryAsset(client, actor, id);
}

export async function libraryAssetLifecycle(
  client: Db,
  actor: Actor,
  id: string,
  input: { action: "archive" | "unarchive" | "trash" | "restore"; expectedVersion: number },
  context: ServiceContext = {},
): Promise<LibraryAssetDto> {
  const row = await loadRow(client, actor, id, "library.write");
  const now = new Date();
  const data = {
    archive: { archivedAt: now },
    unarchive: { archivedAt: null },
    trash: { deletedAt: now },
    restore: { deletedAt: null },
  }[input.action];
  if (input.action === "trash" && row.deletedAt) return dto(row);
  if (input.action === "restore" && !row.deletedAt) return dto(row);
  await client.$transaction(async (tx) => {
    const { count } = await tx.libraryAsset.updateMany({
      where: { id: row.id, version: input.expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    assertUpdated(
      count,
      await tx.libraryAsset.findUnique({ where: { id: row.id }, select: { version: true } }),
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "asset.library_lifecycle",
      objectType: "library_asset",
      objectId: row.id,
      requestId: context.requestId,
      metadata: { action: input.action },
    });
  });
  return getLibraryAsset(client, actor, id);
}

/**
 * An entry or scene a library item may be linked to: same workspace, writable, and it can see
 * the item (the item belongs to its novel, its series or the whole library).
 */
export async function linkTarget(
  tx: Tx,
  actor: Actor,
  row: Owner,
  target: AssetLinkTarget,
  noun = "image",
): Promise<{ entryId: string } | { sceneId: string; novelId: string }> {
  const visible = (novelId: string | null, seriesId: string | null) =>
    (row.novelId === null && row.seriesId === null) ||
    (row.novelId !== null && row.novelId === novelId) ||
    (row.seriesId !== null && row.seriesId === seriesId);
  if ("entryId" in target) {
    const entry = await tx.codexEntry.findFirst({
      where: { id: target.entryId, workspaceId: row.workspaceId, deletedAt: null },
      select: {
        id: true,
        novelId: true,
        seriesId: true,
        novel: { select: { seriesId: true, deletedAt: true } },
        series: { select: { deletedAt: true } },
      },
    });
    if (!entry || entry.novel?.deletedAt || entry.series?.deletedAt) throw notFound();
    const resource = entry.novelId
      ? { type: "novel" as const, id: entry.novelId, workspaceId: row.workspaceId }
      : { type: "series" as const, id: entry.seriesId ?? "", workspaceId: row.workspaceId };
    assertCan(actor, "library.write", resource);
    if (!visible(entry.novelId, entry.seriesId ?? entry.novel?.seriesId ?? null))
      throw conflict(`This ${noun} belongs to another novel or series.`, "out_of_scope");
    return { entryId: entry.id };
  }
  const scene = await tx.scene.findFirst({
    where: { id: target.sceneId, workspaceId: row.workspaceId },
    select: { id: true, novelId: true, novel: { select: { seriesId: true, deletedAt: true } } },
  });
  if (!scene || scene.novel.deletedAt) throw notFound();
  assertCan(actor, "library.write", {
    type: "novel",
    id: scene.novelId,
    workspaceId: row.workspaceId,
  });
  if (!visible(scene.novelId, scene.novel.seriesId))
    throw conflict(`This ${noun} belongs to another novel or series.`, "out_of_scope");
  return { sceneId: scene.id, novelId: scene.novelId };
}

export async function setLibraryAssetLink(
  client: Db,
  actor: Actor,
  id: string,
  target: AssetLinkTarget,
  linked: boolean,
  context: ServiceContext = {},
): Promise<LibraryAssetDto> {
  const row = await loadRow(client, actor, id, "library.write");
  if (linked && (row.deletedAt || row.archivedAt))
    throw conflict("Restore the image before showing it with something.", "not_active");
  await client.$transaction(async (tx) => {
    const resolved = await linkTarget(tx, actor, row, target);
    const where =
      "entryId" in resolved
        ? { libraryAssetId: row.id, entryId: resolved.entryId }
        : { libraryAssetId: row.id, sceneId: resolved.sceneId };
    const existing = await tx.assetLink.findFirst({ where, select: { id: true } });
    if (linked === (existing !== null)) return;
    if (linked) {
      await tx.assetLink.create({
        data: { id: newId(), workspaceId: row.workspaceId, ...where, ...resolved },
      });
    } else if (existing) {
      await tx.assetLink.delete({ where: { id: existing.id } });
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "asset.library_link",
      objectType: "library_asset",
      objectId: row.id,
      requestId: context.requestId,
      metadata: { linked, kind: "entryId" in resolved ? "entry" : "scene" },
    });
  });
  return getLibraryAsset(client, actor, id);
}

/** A novel's or series' own library images go when it is deleted permanently. */
export async function purgeLibraryAssetsOf(
  tx: Tx,
  owner: { novelId: string | null; seriesId: string | null },
  now?: Date,
): Promise<number> {
  const where = owner.novelId ? { novelId: owner.novelId } : { seriesId: owner.seriesId };
  const rows = await tx.libraryAsset.findMany({ where, select: { id: true, assetId: true } });
  await tx.libraryAsset.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  for (const row of rows) await orphanAsset(tx, row.assetId, now);
  return rows.length;
}
