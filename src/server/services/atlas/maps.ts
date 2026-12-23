import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { linkTarget, loadRow, rowAllowed, type Owner } from "@/server/services/assets/library.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import { MAX_FEATURES, MAX_LAYERS, pointsProblem } from "@/shared/atlas/geometry.ts";
import type {
  FeatureCreate,
  FeatureListQuery,
  FeatureUpdate,
  LayerCreate,
  LayerOrder,
  LayerUpdate,
  MapDto,
  MapFeatureDto,
  MapLayerDto,
  MapListQuery,
  MapScopeDto,
  MapSummaryDto,
} from "@/shared/schemas/atlas.ts";
import type { LabelColor } from "@/shared/schemas/structure.ts";

// Atlas (P14-04, ADR-129, EXN-004): layers and features on a library image marked Map. The
// map's library scope decides who sees and changes them (library.read / library.write on its
// novel, series or the whole library) and what they may be linked to (the asset link rules).
// Points are fractions of the image, so they never depend on display size or zoom.
//
// Lock order: the map's library row first, then the layer or feature. Feature changes hold
// the map with a shared lock; layer structure (add, delete, reorder) and unticking Map take
// it exclusively (FOR NO KEY UPDATE), so a feature never lands on a layer being deleted or on
// an image that stopped being a map.

// ----- Rows and DTOs --------------------------------------------------------------------------

const FEATURE_INCLUDE = {
  map: { select: { title: true } },
  links: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      entry: { select: { id: true, name: true, type: true, archivedAt: true, deletedAt: true } },
      scene: { select: { id: true, title: true, novelId: true, archivedAt: true } },
    },
  },
} satisfies Prisma.MapFeatureInclude;

type FeatureRow = Prisma.MapFeatureGetPayload<{ include: typeof FEATURE_INCLUDE }>;

const FEATURE_ORDER = [
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.MapFeatureOrderByWithRelationInput[];

function featureDto(row: FeatureRow): MapFeatureDto {
  return {
    id: row.id,
    mapId: row.libraryAssetId,
    mapTitle: row.map.title,
    layerId: row.layerId,
    kind: row.kind,
    label: row.label,
    notes: row.notes,
    color: row.color as LabelColor | null,
    points: row.xs.map((x, i) => ({ x, y: row.ys[i] ?? 0 })),
    entries: row.links.flatMap((link) =>
      link.entry
        ? [
            {
              id: link.entry.id,
              name: link.entry.name,
              type: link.entry.type,
              available: !link.entry.archivedAt && !link.entry.deletedAt,
            },
          ]
        : [],
    ),
    scenes: row.links.flatMap((link) =>
      link.scene
        ? [
            {
              id: link.scene.id,
              title: link.scene.title,
              novelId: link.scene.novelId,
              available: !link.scene.archivedAt,
            },
          ]
        : [],
    ),
    version: row.version,
  };
}

interface MapRow {
  id: string;
  assetId: string;
  workspaceId: string;
  novelId: string | null;
  seriesId: string | null;
  title: string;
  altText: string;
  isMap: boolean;
  version: number;
  archivedAt: Date | null;
  deletedAt: Date | null;
  asset: { width: number | null; height: number | null };
  novel: { title: string; deletedAt: Date | null } | null;
  series: { title: string; deletedAt: Date | null } | null;
}

function scopeOf(row: MapRow): MapScopeDto {
  return row.novelId
    ? { level: "novel", id: row.novelId, title: row.novel?.title ?? "" }
    : row.seriesId
      ? { level: "series", id: row.seriesId, title: row.series?.title ?? "" }
      : { level: "account", id: null, title: "All novels" };
}

function summaryDto(row: MapRow, layerCount: number, featureCount: number): MapSummaryDto {
  return {
    id: row.id,
    assetId: row.assetId,
    title: row.title,
    altText: row.altText,
    scope: scopeOf(row),
    width: row.asset.width,
    height: row.asset.height,
    archived: row.archivedAt !== null,
    trashed: row.deletedAt !== null,
    layerCount,
    featureCount,
    version: row.version,
  };
}

const ownerOf = (row: MapRow): Owner => ({
  workspaceId: row.workspaceId,
  novelId: row.novelId,
  seriesId: row.seriesId,
});

function invalidPoints(message: string): ApiError {
  return new ApiError("invalid_request", message, {
    details: { issues: [{ path: "points", message }] },
  });
}

// ----- Access ---------------------------------------------------------------------------------

/** A library image the actor may read, which must be a map. */
async function readableMap(client: Db | Tx, actor: Actor, mapId: string): Promise<MapRow> {
  const row = await loadRow(client, actor, mapId, "library.read");
  if (!row.isMap)
    throw conflict("This image isn't marked as a map. Tick Map in its details.", "not_a_map");
  return row;
}

/**
 * Locks the map (shared for feature changes, exclusive for layer structure), then checks the
 * actor may change it and that it is a live map.
 */
async function writableMap(
  tx: Tx,
  actor: Actor,
  mapId: string,
  lock: "share" | "exclusive",
): Promise<MapRow> {
  if (lock === "share")
    await tx.$queryRaw`SELECT 1 FROM "LibraryAsset" WHERE id = ${mapId}::uuid FOR SHARE`;
  else await tx.$queryRaw`SELECT 1 FROM "LibraryAsset" WHERE id = ${mapId}::uuid FOR NO KEY UPDATE`;
  const row = await loadRow(tx, actor, mapId, "library.write");
  if (!row.isMap)
    throw conflict("This image isn't marked as a map. Tick Map in its details.", "not_a_map");
  if (row.deletedAt)
    throw conflict("Restore the map from the trash before changing it.", "in_trash");
  if (row.archivedAt)
    throw conflict("Restore the map from the archive before changing it.", "not_active");
  return row;
}

/** The map a layer or feature is on (none: 404). */
async function mapIdOf(
  client: Db | Tx,
  table: "layer" | "feature",
  id: string,
  workspaceId: string,
): Promise<string> {
  const found =
    table === "layer"
      ? await client.mapLayer.findFirst({
          where: { id, workspaceId },
          select: { libraryAssetId: true },
        })
      : await client.mapFeature.findFirst({
          where: { id, workspaceId },
          select: { libraryAssetId: true },
        });
  if (!found) throw notFound();
  return found.libraryAssetId;
}

function workspaceOf(actor: Actor): string {
  if (!actor.workspace) throw notFound();
  return actor.workspace.id;
}

/** A layer of this map, for a feature to go on (or null: no layer). */
async function layerOnMap(tx: Tx, mapId: string, layerId: string | null): Promise<string | null> {
  if (layerId === null) return null;
  const layer = await tx.mapLayer.findFirst({
    where: { id: layerId, libraryAssetId: mapId },
    select: { id: true },
  });
  if (!layer) throw conflict("That layer isn't on this map.", "layer_not_on_map");
  return layer.id;
}

/**
 * Makes the feature's links exactly these entries and scenes, under the asset link rules (the
 * entry or scene must see the map). Links it already has are kept; only new ones are checked.
 */
async function setLinks(
  tx: Tx,
  actor: Actor,
  map: MapRow,
  featureId: string,
  entryIds: string[] | undefined,
  sceneIds: string[] | undefined,
): Promise<boolean> {
  const existing = await tx.mapFeatureLink.findMany({ where: { featureId } });
  let changed = false;
  const sync = async (kind: "entryId" | "sceneId", wanted: string[]) => {
    const have = existing.filter((link) => link[kind] !== null);
    const remove = have.filter((link) => !wanted.includes(link[kind] ?? ""));
    if (remove.length > 0) {
      await tx.mapFeatureLink.deleteMany({ where: { id: { in: remove.map((l) => l.id) } } });
      changed = true;
    }
    for (const id of wanted) {
      if (have.some((link) => link[kind] === id)) continue;
      const target = await linkTarget(
        tx,
        actor,
        ownerOf(map),
        kind === "entryId" ? { entryId: id } : { sceneId: id },
        "map",
      );
      await tx.mapFeatureLink.create({
        data: { id: newId(), workspaceId: map.workspaceId, featureId, ...target },
      });
      changed = true;
    }
  };
  if (entryIds) await sync("entryId", entryIds);
  if (sceneIds) await sync("sceneId", sceneIds);
  return changed;
}

// ----- Reading --------------------------------------------------------------------------------

async function mapDto(client: Db | Tx, row: MapRow): Promise<MapDto> {
  const [layers, features] = await Promise.all([
    client.mapLayer.findMany({
      where: { libraryAssetId: row.id },
      orderBy: [{ position: "asc" }, { id: "asc" }],
      include: { _count: { select: { features: true } } },
    }),
    client.mapFeature.findMany({
      where: { libraryAssetId: row.id },
      include: FEATURE_INCLUDE,
      orderBy: FEATURE_ORDER,
    }),
  ]);
  return {
    ...summaryDto(row, layers.length, features.length),
    layers: layers.map((layer): MapLayerDto => ({
      id: layer.id,
      name: layer.name,
      position: layer.position,
      shownByDefault: layer.shownByDefault,
      featureCount: layer._count.features,
      version: layer.version,
    })),
    features: features.map(featureDto),
  };
}

export async function getMap(client: Db, actor: Actor, mapId: string): Promise<MapDto> {
  return mapDto(client, await readableMap(client, actor, mapId));
}

/** The maps a novel can see (its own, its series', the whole library's), by title. */
export async function listMaps(
  client: Db,
  actor: Actor,
  novelId: string,
  query: MapListQuery,
): Promise<MapSummaryDto[]> {
  const workspaceId = workspaceOf(actor);
  const novel = await client.novel.findFirst({
    where: { id: novelId, workspaceId, deletedAt: null },
    select: { id: true, seriesId: true },
  });
  if (!novel) throw notFound();
  assertCan(actor, "library.read", { type: "novel", id: novel.id, workspaceId });
  const rows = await client.libraryAsset.findMany({
    where: {
      workspaceId,
      isMap: true,
      deletedAt: null,
      archivedAt: query.show === "archived" ? { not: null } : null,
      OR: [
        { novelId: novel.id },
        ...(novel.seriesId ? [{ seriesId: novel.seriesId }] : []),
        { novelId: null, seriesId: null },
      ],
    },
    include: {
      asset: { select: { width: true, height: true } },
      novel: { select: { title: true, deletedAt: true } },
      series: { select: { title: true, deletedAt: true } },
      _count: { select: { mapLayers: true, mapFeatures: true } },
    },
    orderBy: [{ title: "asc" }, { id: "asc" }],
  });
  return rows
    .filter((row) => rowAllowed(actor, row, "library.read"))
    .map((row) => summaryDto(row, row._count.mapLayers, row._count.mapFeatures));
}

/** Features linked to an entry or a scene, on live maps the novel can see. */
export async function listFeatures(
  client: Db,
  actor: Actor,
  novelId: string,
  query: FeatureListQuery,
): Promise<MapFeatureDto[]> {
  const workspaceId = workspaceOf(actor);
  const novel = await client.novel.findFirst({
    where: { id: novelId, workspaceId, deletedAt: null },
    select: { id: true, seriesId: true },
  });
  if (!novel) throw notFound();
  assertCan(actor, "library.read", { type: "novel", id: novel.id, workspaceId });
  const target = query.entryId
    ? { entryId: query.entryId }
    : query.sceneId
      ? { sceneId: query.sceneId }
      : null;
  if (!target)
    throw new ApiError("invalid_request", "Give an entry or a scene.", {
      details: { issues: [{ path: "entryId", message: "Give an entry or a scene." }] },
    });
  const rows = await client.mapFeature.findMany({
    where: {
      workspaceId,
      links: { some: target },
      map: {
        isMap: true,
        deletedAt: null,
        archivedAt: null,
        OR: [
          { novelId: novel.id },
          ...(novel.seriesId ? [{ seriesId: novel.seriesId }] : []),
          { novelId: null, seriesId: null },
        ],
      },
    },
    include: {
      ...FEATURE_INCLUDE,
      map: {
        select: {
          title: true,
          workspaceId: true,
          novelId: true,
          seriesId: true,
          novel: { select: { title: true, deletedAt: true } },
          series: { select: { title: true, deletedAt: true } },
        },
      },
    },
    orderBy: [{ map: { title: "asc" } }, { label: "asc" }, { id: "asc" }],
  });
  return rows.filter((row) => rowAllowed(actor, row.map, "library.read")).map(featureDto);
}

// ----- Layers ---------------------------------------------------------------------------------

export async function createLayer(
  client: Db,
  actor: Actor,
  mapId: string,
  input: LayerCreate,
  context: ServiceContext = {},
): Promise<MapDto> {
  return client.$transaction(async (tx) => {
    const map = await writableMap(tx, actor, mapId, "exclusive");
    const count = await tx.mapLayer.count({ where: { libraryAssetId: map.id } });
    if (count >= MAX_LAYERS)
      throw conflict(`A map can have at most ${String(MAX_LAYERS)} layers.`, "too_many_layers");
    const id = newId();
    await tx.mapLayer.create({
      data: {
        id,
        workspaceId: map.workspaceId,
        libraryAssetId: map.id,
        name: input.name,
        position: count,
        shownByDefault: input.shownByDefault,
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "atlas.layer_create",
      objectType: "map_layer",
      objectId: id,
      requestId: context.requestId,
      metadata: { mapId: map.id },
    });
    return mapDto(tx, map);
  });
}

/** Locks the layer's map exclusively, then the layer; checks the version. */
async function lockedLayer(tx: Tx, actor: Actor, layerId: string, expectedVersion: number) {
  const mapId = await mapIdOf(tx, "layer", layerId, workspaceOf(actor));
  const map = await writableMap(tx, actor, mapId, "exclusive");
  await tx.$queryRaw`SELECT 1 FROM "MapLayer" WHERE id = ${layerId}::uuid FOR UPDATE`;
  const layer = await tx.mapLayer.findFirst({ where: { id: layerId, libraryAssetId: map.id } });
  if (!layer) throw notFound();
  if (layer.version !== expectedVersion) throw versionConflict(layer.version);
  return { map, layer };
}

export async function updateLayer(
  client: Db,
  actor: Actor,
  layerId: string,
  input: LayerUpdate,
  context: ServiceContext = {},
): Promise<MapDto> {
  return client.$transaction(async (tx) => {
    const { map, layer } = await lockedLayer(tx, actor, layerId, input.expectedVersion);
    await tx.mapLayer.update({
      where: { id: layer.id },
      data: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.shownByDefault === undefined ? {} : { shownByDefault: input.shownByDefault }),
        version: { increment: 1 },
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "atlas.layer_update",
      objectType: "map_layer",
      objectId: layer.id,
      requestId: context.requestId,
      metadata: {
        fields: [
          input.name === undefined ? "" : "name",
          input.shownByDefault === undefined ? "" : "shown",
        ]
          .filter(Boolean)
          .join(","),
      },
    });
    return mapDto(tx, map);
  });
}

/** Deletes a layer; its features stay on the map with no layer. */
export async function deleteLayer(
  client: Db,
  actor: Actor,
  layerId: string,
  expectedVersion: number,
  context: ServiceContext = {},
): Promise<MapDto> {
  return client.$transaction(async (tx) => {
    const { map, layer } = await lockedLayer(tx, actor, layerId, expectedVersion);
    const moved = await tx.mapFeature.updateMany({
      where: { layerId: layer.id },
      data: { layerId: null, version: { increment: 1 } },
    });
    await tx.mapLayer.delete({ where: { id: layer.id } });
    // Close the gap; moved layers get a new version, so a stale reorder is refused.
    await tx.mapLayer.updateMany({
      where: { libraryAssetId: map.id, position: { gt: layer.position } },
      data: { position: { decrement: 1 }, version: { increment: 1 } },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "atlas.layer_delete",
      objectType: "map_layer",
      objectId: layer.id,
      requestId: context.requestId,
      metadata: { mapId: map.id, features: moved.count },
    });
    return mapDto(tx, map);
  });
}

export async function reorderLayers(
  client: Db,
  actor: Actor,
  mapId: string,
  input: LayerOrder,
  context: ServiceContext = {},
): Promise<MapDto> {
  return client.$transaction(async (tx) => {
    const map = await writableMap(tx, actor, mapId, "exclusive");
    const layers = await tx.mapLayer.findMany({ where: { libraryAssetId: map.id } });
    const byId = new Map(layers.map((layer) => [layer.id, layer]));
    const stale =
      layers.length !== input.layers.length ||
      input.layers.some((given) => byId.get(given.id)?.version !== given.expectedVersion);
    if (stale)
      throw conflict(
        "The layers were changed somewhere else. Nothing was moved; the latest order is shown.",
        "layers_changed",
      );
    let moved = 0;
    for (const [position, given] of input.layers.entries()) {
      if (byId.get(given.id)?.position === position) continue;
      await tx.mapLayer.update({
        where: { id: given.id },
        data: { position, version: { increment: 1 } },
      });
      moved += 1;
    }
    if (moved > 0)
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "atlas.layer_order",
        objectType: "library_asset",
        objectId: map.id,
        requestId: context.requestId,
        metadata: { moved },
      });
    return mapDto(tx, map);
  });
}

// ----- Features -------------------------------------------------------------------------------

export async function createFeature(
  client: Db,
  actor: Actor,
  mapId: string,
  input: FeatureCreate,
  context: ServiceContext = {},
): Promise<MapFeatureDto> {
  return client.$transaction(async (tx) => {
    const map = await writableMap(tx, actor, mapId, "share");
    const count = await tx.mapFeature.count({ where: { libraryAssetId: map.id } });
    if (count >= MAX_FEATURES)
      throw conflict(
        `A map can have at most ${String(MAX_FEATURES)} markers and regions.`,
        "too_many_features",
      );
    const layerId = await layerOnMap(tx, map.id, input.layerId);
    const id = newId();
    await tx.mapFeature.create({
      data: {
        id,
        workspaceId: map.workspaceId,
        libraryAssetId: map.id,
        layerId,
        kind: input.kind,
        label: input.label,
        notes: input.notes,
        color: input.color,
        xs: input.points.map((p) => p.x),
        ys: input.points.map((p) => p.y),
        createdById: actor.userId,
      },
    });
    await setLinks(tx, actor, map, id, input.entryIds, input.sceneIds);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "atlas.feature_create",
      objectType: "map_feature",
      objectId: id,
      requestId: context.requestId,
      metadata: {
        mapId: map.id,
        kind: input.kind,
        points: input.points.length,
        layer: layerId !== null,
        entries: input.entryIds.length,
        scenes: input.sceneIds.length,
      },
    });
    return featureDto(
      await tx.mapFeature.findUniqueOrThrow({ where: { id }, include: FEATURE_INCLUDE }),
    );
  });
}

/** Holds the feature's map (shared), then locks the feature; checks the version. */
async function lockedFeature(tx: Tx, actor: Actor, featureId: string, expectedVersion: number) {
  const mapId = await mapIdOf(tx, "feature", featureId, workspaceOf(actor));
  const map = await writableMap(tx, actor, mapId, "share");
  await tx.$queryRaw`SELECT 1 FROM "MapFeature" WHERE id = ${featureId}::uuid FOR UPDATE`;
  const feature = await tx.mapFeature.findFirst({
    where: { id: featureId, libraryAssetId: map.id },
  });
  if (!feature) throw notFound();
  if (feature.version !== expectedVersion) throw versionConflict(feature.version);
  return { map, feature };
}

export async function getFeature(client: Db, actor: Actor, featureId: string) {
  const mapId = await mapIdOf(client, "feature", featureId, workspaceOf(actor));
  await readableMap(client, actor, mapId);
  return featureDto(
    await client.mapFeature.findUniqueOrThrow({
      where: { id: featureId },
      include: FEATURE_INCLUDE,
    }),
  );
}

export async function updateFeature(
  client: Db,
  actor: Actor,
  featureId: string,
  input: FeatureUpdate,
  context: ServiceContext = {},
): Promise<MapFeatureDto> {
  return client.$transaction(async (tx) => {
    const { map, feature } = await lockedFeature(tx, actor, featureId, input.expectedVersion);
    if (input.points) {
      const problem = pointsProblem(feature.kind, input.points);
      if (problem) throw invalidPoints(problem);
    }
    const layerId =
      input.layerId === undefined ? feature.layerId : await layerOnMap(tx, map.id, input.layerId);
    const linksChanged = await setLinks(tx, actor, map, feature.id, input.entryIds, input.sceneIds);
    await tx.mapFeature.update({
      where: { id: feature.id },
      data: {
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.notes === undefined ? {} : { notes: input.notes }),
        ...(input.color === undefined ? {} : { color: input.color }),
        ...(input.points === undefined
          ? {}
          : { xs: input.points.map((p) => p.x), ys: input.points.map((p) => p.y) }),
        layerId,
        version: { increment: 1 },
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "atlas.feature_update",
      objectType: "map_feature",
      objectId: feature.id,
      requestId: context.requestId,
      metadata: {
        moved: input.points !== undefined,
        layer: input.layerId !== undefined,
        links: linksChanged,
      },
    });
    return featureDto(
      await tx.mapFeature.findUniqueOrThrow({
        where: { id: feature.id },
        include: FEATURE_INCLUDE,
      }),
    );
  });
}

export async function deleteFeature(
  client: Db,
  actor: Actor,
  featureId: string,
  expectedVersion: number,
  context: ServiceContext = {},
): Promise<void> {
  await client.$transaction(async (tx) => {
    const { map, feature } = await lockedFeature(tx, actor, featureId, expectedVersion);
    // Its links cascade.
    await tx.mapFeature.delete({ where: { id: feature.id } });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "atlas.feature_delete",
      objectType: "map_feature",
      objectId: feature.id,
      requestId: context.requestId,
      metadata: { mapId: map.id, kind: feature.kind },
    });
  });
}
