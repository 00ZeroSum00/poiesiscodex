import { rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryLifecycle from "@/app/api/v1/codex/entries/[entryId]/lifecycle/route.ts";
import * as itemLifecycle from "@/app/api/v1/library-assets/[libraryAssetId]/lifecycle/route.ts";
import * as item from "@/app/api/v1/library-assets/[libraryAssetId]/route.ts";
import * as library from "@/app/api/v1/library-assets/route.ts";
import * as featureItem from "@/app/api/v1/map-features/[featureId]/route.ts";
import * as layerItem from "@/app/api/v1/map-layers/[layerId]/route.ts";
import * as mapFeatures from "@/app/api/v1/maps/[mapId]/features/route.ts";
import * as layerOrder from "@/app/api/v1/maps/[mapId]/layers/order/route.ts";
import * as mapLayers from "@/app/api/v1/maps/[mapId]/layers/route.ts";
import * as mapItem from "@/app/api/v1/maps/[mapId]/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelLifecycle from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as novelFeatures from "@/app/api/v1/novels/[novelId]/map-features/route.ts";
import * as novelMaps from "@/app/api/v1/novels/[novelId]/maps/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as purgePreview from "@/app/api/v1/purge/preview/route.ts";
import * as purge from "@/app/api/v1/purge/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import type { LibraryAssetDto } from "@/shared/schemas/assets.ts";
import type { MapDto, MapFeatureDto, MapSummaryDto } from "@/shared/schemas/atlas.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
import type { PurgePreviewDto } from "@/shared/schemas/purge.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
import {
  ORIGIN,
  OTHER,
  OWNER,
  call,
  createOtherWorkspace,
  createOwner,
  makeRequest,
  resetDb,
  signIn,
} from "./helpers.ts";

// Atlas service (P14-04, ADR-129, EXN-004): layers and features on library images marked
// Map; points as fractions of the image; links under the asset rules; permanent deletion of
// a map lists and removes them. Synthetic images and names only.

let cookie = "";

beforeEach(async () => {
  await resetDb();
  await rm(path.resolve("./data/test-assets"), { recursive: true, force: true });
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];
interface Envelope {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

function send(
  handler: Handler,
  urlPath: string,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
  as = cookie,
) {
  return call(
    handler,
    makeRequest(urlPath, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie: as,
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

async function fails(response: Promise<Response>, status: number, reason?: string) {
  const res = await response;
  const body = (await res.json()) as Envelope;
  expect(res.status, JSON.stringify(body)).toBe(status);
  if (reason) expect(body.error.details?.["reason"] ?? body.error.code).toBe(reason);
  return body;
}

let shade = 0;
async function png(width = 800, height = 500): Promise<Buffer> {
  shade = (shade + 41) % 255;
  return sharp({
    create: { width, height, channels: 3, background: { r: 30, g: shade, b: 120 } },
  })
    .png()
    .toBuffer();
}

async function uploadMap(title: string, scope: unknown = { level: "account" }, isMap = true) {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(await png())], { type: "image/png" }), "map.png");
  form.set("title", title);
  form.set("isMap", String(isMap));
  form.set("scope", JSON.stringify(scope));
  const req = new Request(`${ORIGIN}/api/v1/library-assets`, {
    method: "POST",
    headers: { cookie, origin: ORIGIN },
    body: form,
  });
  return ok<LibraryAssetDto>(call(library.POST, req, {}), 201);
}

const getMap = (mapId: string, as = cookie) =>
  send(mapItem.GET, `/api/v1/maps/${mapId}`, { mapId }, undefined, "GET", as);

const addLayer = (mapId: string, body: unknown, as = cookie) =>
  send(mapLayers.POST, `/api/v1/maps/${mapId}/layers`, { mapId }, body, "POST", as);

const addFeature = (mapId: string, body: unknown, as = cookie) =>
  send(mapFeatures.POST, `/api/v1/maps/${mapId}/features`, { mapId }, body, "POST", as);

const patchFeature = (featureId: string, body: unknown, as = cookie) =>
  send(featureItem.PATCH, `/api/v1/map-features/${featureId}`, { featureId }, body, "PATCH", as);

const deleteFeature = (featureId: string, expectedVersion: number) =>
  send(
    featureItem.DELETE,
    `/api/v1/map-features/${featureId}`,
    { featureId },
    { expectedVersion },
    "DELETE",
  );

const marker = (label: string, x = 0.25, y = 0.75, extra: Record<string, unknown> = {}) => ({
  kind: "marker",
  label,
  points: [{ x, y }],
  ...extra,
});

const triangle = [
  { x: 0.1, y: 0.1 },
  { x: 0.9, y: 0.2 },
  { x: 0.5, y: 0.8 },
];

async function newNovel(title: string, seriesId?: string) {
  return ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title, ...(seriesId ? { seriesId } : {}) }),
    201,
  );
}

async function newScene(novelId: string, title = "Quay") {
  const act = await ok<ActDto>(
    send(novelActs.POST, `/api/v1/novels/${novelId}/acts`, { novelId }, { title: "I" }),
    201,
  );
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, `/api/v1/acts/${act.id}/chapters`, { actId: act.id }, { title: "A" }),
    201,
  );
  return ok<SceneDto>(
    send(
      chapterScenes.POST,
      `/api/v1/chapters/${chapter.id}/scenes`,
      { chapterId: chapter.id },
      { title },
    ),
    201,
  );
}

async function newEntry(novelId: string, name: string, scope: "novel" | "series" = "novel") {
  return ok<{ id: string; version: number }>(
    send(
      novelCodex.POST,
      `/api/v1/novels/${novelId}/codex`,
      { novelId },
      { type: "location", name, scope },
    ),
    201,
  );
}

describe("map layers and features", () => {
  it("keeps markers and regions as fractions of the image, exactly", async () => {
    const map = await uploadMap("Lantern Coast");
    const plain = await uploadMap("Just a picture", { level: "account" }, false);
    let atlas = await ok<MapDto>(addLayer(map.id, { name: "Towns" }), 201);
    expect(atlas.layers).toMatchObject([
      { name: "Towns", position: 0, shownByDefault: true, featureCount: 0, version: 1 },
    ]);
    const towns = atlas.layers[0]?.id ?? "";
    const port = await ok<MapFeatureDto>(
      addFeature(
        map.id,
        marker("Port Ember", 0.123456789, 0.987654321, {
          layerId: towns,
          color: "ochre",
          notes: "Where the ferry docks.",
        }),
      ),
      201,
    );
    expect(port).toMatchObject({
      mapId: map.id,
      mapTitle: "Lantern Coast",
      layerId: towns,
      kind: "marker",
      label: "Port Ember",
      color: "ochre",
      points: [{ x: 0.123456789, y: 0.987654321 }],
      entries: [],
      scenes: [],
      version: 1,
    });
    await ok<MapFeatureDto>(
      addFeature(map.id, { kind: "region", label: "Saltmarsh", points: triangle }),
      201,
    );
    atlas = await ok<MapDto>(getMap(map.id));
    expect(atlas).toMatchObject({ title: "Lantern Coast", layerCount: 1, featureCount: 2 });
    expect(atlas.width).toBe(800);
    expect(atlas.height).toBe(500);
    expect(atlas.layers[0]?.featureCount).toBe(1);
    expect(atlas.features.map((f) => [f.label, f.points])).toEqual([
      ["Port Ember", [{ x: 0.123456789, y: 0.987654321 }]],
      ["Saltmarsh", triangle],
    ]);

    // Moving a marker changes only its point; resizing the map display never touches data.
    const moved = await ok<MapFeatureDto>(
      patchFeature(port.id, { expectedVersion: 1, points: [{ x: 0.5, y: 0.5 }] }),
    );
    expect(moved).toMatchObject({ points: [{ x: 0.5, y: 0.5 }], label: "Port Ember", version: 2 });

    // An image that isn't a map has no atlas.
    await fails(getMap(plain.id), 409, "not_a_map");
    await fails(addFeature(plain.id, marker("Nowhere")), 409, "not_a_map");
    await fails(addLayer(plain.id, { name: "Nope" }), 409, "not_a_map");
  });

  it("refuses points off the map and shapes that aren't markers or regions, storing nothing", async () => {
    const map = await uploadMap("Strict");
    const bad: [string, unknown][] = [
      ["off the map", marker("Far", 1.2, 0.5)],
      ["negative", marker("Far", 0.2, -0.01)],
      ["marker with two points", { kind: "marker", label: "Two", points: triangle.slice(0, 2) }],
      ["region with two points", { kind: "region", label: "Thin", points: triangle.slice(0, 2) }],
      [
        "region on one line",
        {
          kind: "region",
          label: "Line",
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.2, y: 0.2 },
            { x: 0.3, y: 0.3 },
          ],
        },
      ],
      [
        "region with 201 points",
        {
          kind: "region",
          label: "Huge",
          points: Array.from({ length: 201 }, (_, i) => ({
            x: 0.5 + 0.4 * Math.cos((i / 201) * 2 * Math.PI),
            y: 0.5 + 0.4 * Math.sin((i / 201) * 2 * Math.PI),
          })),
        },
      ],
      ["no label", marker("   ")],
      ["unknown field", { ...marker("Extra"), z: 3 }],
    ];
    for (const [why, body] of bad) {
      const res = await addFeature(map.id, body);
      expect(res.status, why).toBe(400);
    }
    // 200 points is allowed.
    await ok(
      addFeature(map.id, {
        kind: "region",
        label: "Big",
        points: Array.from({ length: 200 }, (_, i) => ({
          x: 0.5 + 0.4 * Math.cos((i / 200) * 2 * Math.PI),
          y: 0.5 + 0.4 * Math.sin((i / 200) * 2 * Math.PI),
        })),
      }),
      201,
    );
    expect(await db.mapFeature.count()).toBe(1);

    // Points are checked against the feature's kind on change too.
    const pin = await ok<MapFeatureDto>(addFeature(map.id, marker("Pin")), 201);
    await fails(patchFeature(pin.id, { expectedVersion: 1, points: triangle }), 400);
    await fails(patchFeature(pin.id, { expectedVersion: 1, kind: "region" }), 400);

    // The database refuses what the service refuses.
    const row = await db.mapFeature.findUniqueOrThrow({ where: { id: pin.id } });
    await expect(
      db.mapFeature.update({ where: { id: pin.id }, data: { xs: [1.5] } }),
    ).rejects.toThrow();
    await expect(
      db.mapFeature.update({ where: { id: pin.id }, data: { xs: [0.1, 0.2] } }),
    ).rejects.toThrow();
    await expect(
      db.mapFeature.update({ where: { id: pin.id }, data: { xs: [Number.NaN] } }),
    ).rejects.toThrow();
    expect(await db.mapFeature.findUniqueOrThrow({ where: { id: pin.id } })).toEqual(row);
  });

  it("deletes a layer keeping its features, reorders layers, refuses stale changes", async () => {
    const map = await uploadMap("Layered");
    const other = await uploadMap("Other map");
    await ok(addLayer(map.id, { name: "Roads" }), 201);
    await ok(addLayer(map.id, { name: "Rivers", shownByDefault: false }), 201);
    let atlas = await ok<MapDto>(addLayer(map.id, { name: "Ruins" }), 201);
    const [roads, rivers, ruins] = atlas.layers;
    if (!roads || !rivers || !ruins) throw new Error("layers");
    expect(atlas.layers.map((l) => [l.name, l.position, l.shownByDefault])).toEqual([
      ["Roads", 0, true],
      ["Rivers", 1, false],
      ["Ruins", 2, true],
    ]);
    const otherLayer = (await ok<MapDto>(addLayer(other.id, { name: "Elsewhere" }), 201)).layers[0];
    // A feature can only go on a layer of its own map.
    await fails(
      addFeature(map.id, marker("Ford", 0.3, 0.3, { layerId: otherLayer?.id })),
      409,
      "layer_not_on_map",
    );
    const ford = await ok<MapFeatureDto>(
      addFeature(map.id, marker("Ford", 0.3, 0.3, { layerId: rivers.id })),
      201,
    );

    // Reorder: every layer, each with the version last seen.
    atlas = await ok<MapDto>(
      send(
        layerOrder.PUT,
        `/api/v1/maps/${map.id}/layers/order`,
        { mapId: map.id },
        {
          layers: [ruins, roads, rivers].map((l) => ({ id: l.id, expectedVersion: l.version })),
        },
        "PUT",
      ),
    );
    expect(atlas.layers.map((l) => [l.name, l.position])).toEqual([
      ["Ruins", 0],
      ["Roads", 1],
      ["Rivers", 2],
    ]);
    // The same request again is stale (versions moved on); a partial list is refused.
    for (const layers of [
      [ruins, roads, rivers].map((l) => ({ id: l.id, expectedVersion: l.version })),
      atlas.layers.slice(0, 2).map((l) => ({ id: l.id, expectedVersion: l.version })),
    ])
      await fails(
        send(
          layerOrder.PUT,
          `/api/v1/maps/${map.id}/layers/order`,
          { mapId: map.id },
          { layers },
          "PUT",
        ),
        409,
        "layers_changed",
      );

    // Rename with a stale version: refused, nothing changed.
    await fails(
      send(
        layerItem.PATCH,
        `/api/v1/map-layers/${rivers.id}`,
        { layerId: rivers.id },
        { expectedVersion: rivers.version, name: "Streams" },
        "PATCH",
      ),
      409,
      "version_conflict",
    );
    const riversNow = atlas.layers.find((l) => l.id === rivers.id);
    atlas = await ok<MapDto>(
      send(
        layerItem.PATCH,
        `/api/v1/map-layers/${rivers.id}`,
        { layerId: rivers.id },
        { expectedVersion: riversNow?.version, name: "Streams", shownByDefault: true },
        "PATCH",
      ),
    );
    expect(atlas.layers.find((l) => l.id === rivers.id)).toMatchObject({
      name: "Streams",
      shownByDefault: true,
    });

    // Delete Roads (in the middle): Streams closes the gap; delete Streams: Ford stays.
    const roadsNow = atlas.layers.find((l) => l.id === roads.id);
    atlas = await ok<MapDto>(
      send(
        layerItem.DELETE,
        `/api/v1/map-layers/${roads.id}`,
        { layerId: roads.id },
        { expectedVersion: roadsNow?.version },
        "DELETE",
      ),
    );
    expect(atlas.layers.map((l) => [l.name, l.position])).toEqual([
      ["Ruins", 0],
      ["Streams", 1],
    ]);
    const streams = atlas.layers.find((l) => l.id === rivers.id);
    atlas = await ok<MapDto>(
      send(
        layerItem.DELETE,
        `/api/v1/map-layers/${rivers.id}`,
        { layerId: rivers.id },
        { expectedVersion: streams?.version },
        "DELETE",
      ),
    );
    expect(atlas.features).toMatchObject([{ id: ford.id, layerId: null, version: 2 }]);

    // A stale feature edit is refused and changes nothing.
    await fails(patchFeature(ford.id, { expectedVersion: 1, label: "Old ford" }), 409);
    expect((await db.mapFeature.findUniqueOrThrow({ where: { id: ford.id } })).label).toBe("Ford");
    await ok(deleteFeature(ford.id, 2), 204);
    expect(await db.mapFeature.count()).toBe(0);
  });
});

describe("map links and scope", () => {
  it("links entries and scenes that can see the map; lists features with them", async () => {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Coast books" }),
      201,
    );
    const one = await newNovel("Book one", series.id);
    const two = await newNovel("Book two", series.id);
    const alone = await newNovel("Standalone");
    const sceneOne = await newScene(one.id, "Harbour");
    const sceneAlone = await newScene(alone.id, "Elsewhere");
    const lighthouse = await newEntry(one.id, "Lighthouse");
    const coast = await newEntry(one.id, "The Coast", "series");
    const sketch = await uploadMap("Book one sketch", { level: "novel", novelId: one.id });
    const seriesMap = await uploadMap("Series map", { level: "series", seriesId: series.id });
    const world = await uploadMap("Whole world");

    const pin = await ok<MapFeatureDto>(
      addFeature(
        sketch.id,
        marker("Lamp", 0.4, 0.4, { entryIds: [lighthouse.id], sceneIds: [sceneOne.id] }),
      ),
      201,
    );
    expect(pin.entries.map((e) => e.name)).toEqual(["Lighthouse"]);
    expect(pin.scenes.map((s) => s.title)).toEqual(["Harbour"]);
    // A scene of a book that can't see the map: refused, nothing stored.
    await fails(
      addFeature(sketch.id, marker("Stray", 0.1, 0.1, { sceneIds: [sceneAlone.id] })),
      409,
      "out_of_scope",
    );
    expect(await db.mapFeature.count()).toBe(1);
    // The series map takes the series entry; the whole-world map takes anything.
    await ok(addFeature(seriesMap.id, marker("Shore", 0.2, 0.2, { entryIds: [coast.id] })), 201);
    await ok(
      addFeature(
        world.id,
        marker("Far", 0.9, 0.9, { sceneIds: [sceneAlone.id], entryIds: [coast.id] }),
      ),
      201,
    );

    // Maps each book can see.
    const mapsOf = async (novelId: string) =>
      (
        await ok<MapSummaryDto[]>(
          send(novelMaps.GET, `/api/v1/novels/${novelId}/maps`, { novelId }, undefined, "GET"),
        )
      ).map((m) => `${m.title}:${String(m.featureCount)}`);
    expect(await mapsOf(one.id)).toEqual(["Book one sketch:1", "Series map:1", "Whole world:1"]);
    expect(await mapsOf(two.id)).toEqual(["Series map:1", "Whole world:1"]);
    expect(await mapsOf(alone.id)).toEqual(["Whole world:1"]);

    // "On maps" for an entry and a scene, from each book.
    const featuresOf = async (novelId: string, query: string) =>
      (
        await ok<MapFeatureDto[]>(
          send(
            novelFeatures.GET,
            `/api/v1/novels/${novelId}/map-features?${query}`,
            { novelId },
            undefined,
            "GET",
          ),
        )
      ).map((f) => `${f.mapTitle}/${f.label}`);
    expect(await featuresOf(one.id, `entryId=${coast.id}`)).toEqual([
      "Series map/Shore",
      "Whole world/Far",
    ]);
    expect(await featuresOf(alone.id, `entryId=${coast.id}`)).toEqual(["Whole world/Far"]);
    expect(await featuresOf(one.id, `sceneId=${sceneOne.id}`)).toEqual(["Book one sketch/Lamp"]);
    await fails(
      send(novelFeatures.GET, `/api/v1/novels/${one.id}/map-features`, { novelId: one.id }),
      400,
    );

    // Replacing the links: the whole set is sent.
    const relinked = await ok<MapFeatureDto>(
      patchFeature(pin.id, { expectedVersion: pin.version, entryIds: [], sceneIds: [sceneOne.id] }),
    );
    expect(relinked.entries).toEqual([]);
    expect(relinked.scenes.map((s) => s.title)).toEqual(["Harbour"]);
  });

  it("changes nothing on an archived, trashed or unticked map; Map stays ticked while used", async () => {
    let map = await uploadMap("Moody");
    const pin = await ok<MapFeatureDto>(addFeature(map.id, marker("Pin")), 201);
    map = await ok<LibraryAssetDto>(
      send(
        itemLifecycle.POST,
        `/api/v1/library-assets/${map.id}/lifecycle`,
        { libraryAssetId: map.id },
        { action: "archive", expectedVersion: map.version },
        "POST",
      ),
    );
    await fails(addFeature(map.id, marker("Late")), 409, "not_active");
    await fails(patchFeature(pin.id, { expectedVersion: 1, label: "X" }), 409, "not_active");
    await ok(getMap(map.id)); // still readable
    for (const action of ["unarchive", "trash"]) {
      map = await ok<LibraryAssetDto>(
        send(
          itemLifecycle.POST,
          `/api/v1/library-assets/${map.id}/lifecycle`,
          { libraryAssetId: map.id },
          { action, expectedVersion: map.version },
          "POST",
        ),
      );
    }
    await fails(addLayer(map.id, { name: "Late" }), 409, "in_trash");
    await fails(deleteFeature(pin.id, 1), 409, "in_trash");
    map = await ok<LibraryAssetDto>(
      send(
        itemLifecycle.POST,
        `/api/v1/library-assets/${map.id}/lifecycle`,
        { libraryAssetId: map.id },
        { action: "restore", expectedVersion: map.version },
        "POST",
      ),
    );

    // Unticking Map is refused while it has features or layers, and changes nothing.
    const untick = (version: number) =>
      send(
        item.PATCH,
        `/api/v1/library-assets/${map.id}`,
        { libraryAssetId: map.id },
        { expectedVersion: version, isMap: false },
        "PATCH",
      );
    const body = await fails(untick(map.version), 409, "map_in_use");
    expect(body.error.details).toMatchObject({ layers: 0, features: 1 });
    expect((await db.libraryAsset.findUniqueOrThrow({ where: { id: map.id } })).isMap).toBe(true);
    await ok(deleteFeature(pin.id, 1), 204);
    const unticked = await ok<LibraryAssetDto>(untick(map.version));
    expect(unticked.isMap).toBe(false);
    await fails(getMap(map.id), 409, "not_a_map");
  });
});

describe("map deletion", () => {
  it("lists a map's layers and features before deleting it permanently, then removes them", async () => {
    const book = await newNovel("Book");
    const scene = await newScene(book.id);
    const entry = await newEntry(book.id, "Tower");
    let map = await uploadMap("Doomed");
    await ok(addLayer(map.id, { name: "Paths" }), 201);
    await ok(
      addFeature(map.id, marker("Gate", 0.1, 0.2, { sceneIds: [scene.id], entryIds: [entry.id] })),
      201,
    );
    await ok(addFeature(map.id, { kind: "region", label: "Moor", points: triangle }), 201);

    // Entry and scene previews list their links from map features.
    await ok(
      send(
        entryLifecycle.POST,
        `/api/v1/codex/entries/${entry.id}/lifecycle`,
        { entryId: entry.id },
        { action: "trash", expectedVersion: entry.version },
        "POST",
      ),
    );
    const entryPreview = await ok<PurgePreviewDto>(
      send(
        purgePreview.GET,
        `/api/v1/purge/preview?kind=entry&id=${entry.id}`,
        {},
        undefined,
        "GET",
      ),
    );
    expect(entryPreview.clears).toContainEqual({
      key: "mapFeatures",
      label: "Links from map markers and regions",
      count: 1,
    });

    map = await ok<LibraryAssetDto>(
      send(
        itemLifecycle.POST,
        `/api/v1/library-assets/${map.id}/lifecycle`,
        { libraryAssetId: map.id },
        { action: "trash", expectedVersion: map.version },
        "POST",
      ),
    );
    const preview = await ok<PurgePreviewDto>(
      send(
        purgePreview.GET,
        `/api/v1/purge/preview?kind=library_asset&id=${map.id}`,
        {},
        undefined,
        "GET",
      ),
    );
    expect(preview.goes.map((g) => [g.key, g.count])).toEqual([
      ["files", 1],
      ["mapLayers", 1],
      ["mapFeatures", 2],
    ]);
    await ok(
      send(
        purge.POST,
        "/api/v1/purge",
        {},
        { kind: "library_asset", id: map.id, expectedVersion: map.version, confirm: true },
        "POST",
      ),
    );
    expect(await db.mapLayer.count()).toBe(0);
    expect(await db.mapFeature.count()).toBe(0);
    expect(await db.mapFeatureLink.count()).toBe(0);
    // The entry and scene stay.
    expect(await db.scene.count({ where: { id: scene.id } })).toBe(1);
  });

  it("goes with its novel when the novel is deleted permanently", async () => {
    const book = await newNovel("Gone Tomorrow");
    const map = await uploadMap("Book map", { level: "novel", novelId: book.id });
    const world = await uploadMap("World map");
    const scene = await newScene(book.id);
    await ok(addLayer(map.id, { name: "Layer" }), 201);
    await ok(addFeature(map.id, marker("Pin")), 201);
    // A whole-library map keeps its feature; only the link to the book's scene goes.
    await ok(addFeature(world.id, marker("Kept", 0.6, 0.6, { sceneIds: [scene.id] })), 201);
    await ok(
      send(
        novelLifecycle.POST,
        `/api/v1/novels/${book.id}/lifecycle`,
        { novelId: book.id },
        { expectedVersion: 1, action: "trash" },
        "POST",
      ),
    );
    const trashed = await db.novel.findUniqueOrThrow({ where: { id: book.id } });
    await ok(
      send(
        novelItem.DELETE,
        `/api/v1/novels/${book.id}`,
        { novelId: book.id },
        { expectedVersion: trashed.version, confirmTitle: "Gone Tomorrow" },
        "DELETE",
      ),
      204,
    );
    expect(await db.mapLayer.count()).toBe(0);
    expect((await db.mapFeature.findMany()).map((f) => f.label)).toEqual(["Kept"]);
    expect(await db.mapFeatureLink.count()).toBe(0);
  });
});

describe("map safety", () => {
  it("is invisible to another workspace, and refuses its changes", async () => {
    const map = await uploadMap("Private");
    const atlas = await ok<MapDto>(addLayer(map.id, { name: "Secret layer" }), 201);
    const layer = atlas.layers[0];
    const pin = await ok<MapFeatureDto>(addFeature(map.id, marker("Secret pin")), 201);
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const before = await db.mapFeature.findMany();
    await fails(getMap(map.id, other), 404);
    await fails(addFeature(map.id, marker("Intruder"), other), 404);
    await fails(addLayer(map.id, { name: "Intruder" }, other), 404);
    await fails(patchFeature(pin.id, { expectedVersion: 1, label: "Mine" }, other), 404);
    await fails(
      send(
        featureItem.GET,
        `/api/v1/map-features/${pin.id}`,
        { featureId: pin.id },
        undefined,
        "GET",
        other,
      ),
      404,
    );
    await fails(
      send(
        layerItem.DELETE,
        `/api/v1/map-layers/${layer?.id ?? ""}`,
        { layerId: layer?.id ?? "" },
        { expectedVersion: 1 },
        "DELETE",
        other,
      ),
      404,
    );
    expect(await db.mapFeature.findMany()).toEqual(before);
    expect(await db.mapLayer.count()).toBe(1);
  });

  it("never leaves a feature on an image that stopped being a map, or on a deleted layer", async () => {
    for (let round = 0; round < 6; round += 1) {
      await resetDb();
      await createOwner();
      cookie = await signIn(OWNER.email, OWNER.password);
      const map = await uploadMap(`Race ${String(round)}`);
      const untick = send(
        item.PATCH,
        `/api/v1/library-assets/${map.id}`,
        { libraryAssetId: map.id },
        { expectedVersion: map.version, isMap: false },
        "PATCH",
      );
      const add = addFeature(map.id, marker("Racer"));
      const [u, a] = await Promise.all([untick, add]);
      // Exactly one wins: either Map was unticked with no features, or the feature was added
      // and the untick refused; never a 500, never a feature on a plain image.
      expect([u.status, a.status].sort()).toEqual(u.status === 200 ? [200, 409] : [201, 409]);
      const row = await db.libraryAsset.findUniqueOrThrow({ where: { id: map.id } });
      const features = await db.mapFeature.count({ where: { libraryAssetId: map.id } });
      expect(row.isMap || features === 0).toBe(true);

      // A layer deleted while a feature is being moved onto it.
      if (!row.isMap) continue;
      const atlas = await ok<MapDto>(addLayer(map.id, { name: "Shaky" }), 201);
      const layer = atlas.layers[0];
      const feature = (await ok<MapDto>(getMap(map.id))).features[0];
      if (!layer || !feature) throw new Error("setup");
      const [d, m] = await Promise.all([
        send(
          layerItem.DELETE,
          `/api/v1/map-layers/${layer.id}`,
          { layerId: layer.id },
          { expectedVersion: layer.version },
          "DELETE",
        ),
        patchFeature(feature.id, { expectedVersion: feature.version, layerId: layer.id }),
      ]);
      expect(d.status).toBe(200);
      expect([200, 409]).toContain(m.status);
      const after = await db.mapFeature.findUniqueOrThrow({ where: { id: feature.id } });
      expect(after.layerId).toBeNull();
      expect(await db.mapLayer.count()).toBe(0);
    }
  });
});
