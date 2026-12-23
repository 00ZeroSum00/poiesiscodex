import { rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import { GET as assetGet } from "@/app/api/v1/assets/[assetId]/[variant]/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as itemLifecycle from "@/app/api/v1/library-assets/[libraryAssetId]/lifecycle/route.ts";
import * as itemLinks from "@/app/api/v1/library-assets/[libraryAssetId]/links/route.ts";
import * as item from "@/app/api/v1/library-assets/[libraryAssetId]/route.ts";
import * as library from "@/app/api/v1/library-assets/route.ts";
import * as storage from "@/app/api/v1/library-assets/storage/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelLifecycle from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as purgePreview from "@/app/api/v1/purge/preview/route.ts";
import * as purge from "@/app/api/v1/purge/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import { readVariant } from "@/server/services/assets/storage.ts";
import type { LibraryAssetDto, StorageUsageDto } from "@/shared/schemas/assets.ts";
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

// Asset library (P13-03, ADR-122/124, EXN-001): uploads checked by signature and size,
// metadata stripped, duplicates offered instead of stored twice, the storage limit, scope,
// links to entries and scenes, archive/trash and permanent deletion. Synthetic images only.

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
/** A synthetic colour block; each call differs so it isn't a duplicate. */
async function png(width = 400, height = 300): Promise<Buffer> {
  shade = (shade + 37) % 255;
  return sharp({
    create: { width, height, channels: 3, background: { r: shade, g: 90, b: 140 } },
  })
    .png()
    .toBuffer();
}

function upload(
  file: Buffer | string,
  fields: Record<string, string> = {},
  options: { as?: string; name?: string } = {},
) {
  const form = new FormData();
  form.set(
    "file",
    new Blob([typeof file === "string" ? file : new Uint8Array(file)], { type: "image/png" }),
    options.name ?? "picture.png",
  );
  form.set("title", fields["title"] ?? "Harbour map");
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const req = new Request(`${ORIGIN}/api/v1/library-assets`, {
    method: "POST",
    headers: { cookie: options.as ?? cookie, origin: ORIGIN },
    body: form,
  });
  return call(library.POST, req, {});
}

const list = (query = "", as = cookie) =>
  ok<LibraryAssetDto[]>(
    send(library.GET, `/api/v1/library-assets${query}`, {}, undefined, "GET", as),
  );

const lifecycle = (id: string, action: string, expectedVersion: number, as = cookie) =>
  send(
    itemLifecycle.POST,
    `/api/v1/library-assets/${id}/lifecycle`,
    { libraryAssetId: id },
    { action, expectedVersion },
    "POST",
    as,
  );

const link = (id: string, target: Record<string, string>, linked = true, as = cookie) =>
  send(
    linked ? itemLinks.PUT : itemLinks.DELETE,
    `/api/v1/library-assets/${id}/links`,
    { libraryAssetId: id },
    target,
    linked ? "PUT" : "DELETE",
    as,
  );

async function newNovel(title: string, seriesId?: string) {
  return ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title, ...(seriesId ? { seriesId } : {}) }),
    201,
  );
}

async function newScene(novelId: string) {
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
      { title: "Quay" },
    ),
    201,
  );
}

async function newEntry(novelId: string, name: string, scope: "novel" | "series" = "novel") {
  return ok<{ id: string }>(
    send(
      novelCodex.POST,
      `/api/v1/novels/${novelId}/codex`,
      { novelId },
      { type: "location", name, scope },
    ),
    201,
  );
}

describe("asset library uploads", () => {
  it("stores a cleaned original, a preview and a thumbnail; reads them back", async () => {
    // A tall JPEG with EXIF orientation 6 and a comment that must not survive.
    const plain = await sharp({
      create: { width: 2400, height: 1200, channels: 3, background: { r: 10, g: 80, b: 60 } },
    })
      .jpeg()
      .toBuffer();
    const jpeg = await sharp(plain)
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Copyright: "EXIF-SECRET-GPS" } })
      .jpeg()
      .toBuffer();
    expect((await sharp(jpeg).metadata()).orientation).toBe(6);
    expect(jpeg.includes("EXIF-SECRET-GPS")).toBe(true);
    const created = await ok<LibraryAssetDto>(
      upload(jpeg, {
        title: "Lantern Coast map",
        caption: "Drawn by Nell.",
        altText: "A hand-drawn coastline.",
        folder: "Maps",
        tags: JSON.stringify(["coast", "coast", "harbour"]),
        isMap: "true",
      }),
      201,
    );
    expect(created).toMatchObject({
      title: "Lantern Coast map",
      folder: "Maps",
      tags: ["coast", "harbour"],
      isMap: true,
      width: 1200,
      height: 2400,
      scope: { level: "account", id: null, title: "All novels" },
      archived: false,
      trashed: false,
      links: [],
    });
    const asset = await db.asset.findUniqueOrThrow({ where: { id: created.assetId } });
    expect(asset.kind).toBe("library_image");
    expect(asset.status).toBe("ready");
    expect(asset.storedBytes).toBe(created.storedBytes);
    for (const variant of ["original", "preview", "thumb"] as const) {
      const data = await readVariant(asset.workspaceId, asset.storageKey, variant);
      expect(data, variant).not.toBeNull();
      expect(data?.includes("EXIF-SECRET-GPS")).toBe(false);
      const meta = await sharp(data as Buffer).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.exif).toBeUndefined();
      const side = Math.max(meta.width, meta.height);
      if (variant === "preview") expect(side).toBe(1600);
      if (variant === "thumb") expect(side).toBe(320);
      if (variant === "original") expect([meta.width, meta.height]).toEqual([1200, 2400]);
    }
    const served = await call(
      assetGet,
      makeRequest(`/api/v1/assets/${created.assetId}/preview`, { cookie }),
      { assetId: created.assetId, variant: "preview" },
    );
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("refuses SVG, unknown types, oversized sides and empty files; a GIF keeps its first frame", async () => {
    await fails(
      upload(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        {},
        {
          name: "map.svg",
        },
      ),
      400,
    );
    await fails(upload("just some text"), 400);
    await fails(upload(Buffer.alloc(0)), 400);
    await fails(upload(await png(12_001, 10)), 400);
    const gif = await sharp({
      create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 20, b: 20 } },
    })
      .gif()
      .toBuffer();
    const created = await ok<LibraryAssetDto>(
      upload(gif, { title: "Flag" }, { name: "flag.gif" }),
      201,
    );
    expect([created.width, created.height]).toEqual([40, 30]);
    expect(await db.libraryAsset.count()).toBe(1);
    // Refused uploads leave no stored file behind as ready.
    expect(await db.asset.count({ where: { status: "ready" } })).toBe(1);
  });

  it("offers the existing image instead of storing a duplicate", async () => {
    const file = await png();
    const first = await ok<LibraryAssetDto>(upload(file, { title: "Lighthouse" }), 201);
    const again = await fails(upload(file, { title: "Copy" }), 409, "duplicate");
    expect(again.error.details?.["libraryAssetId"]).toBe(first.id);
    expect(again.error.message).toContain("“Lighthouse”");
    await ok(lifecycle(first.id, "trash", first.version));
    const inTrash = await fails(upload(file), 409, "duplicate");
    expect(inTrash.error.message).toContain("in the trash");
    expect(await db.libraryAsset.count()).toBe(1);
  });

  it("keeps within the storage limit; the owner changes the limit", async () => {
    const usage = await ok<StorageUsageDto>(
      send(storage.GET, "/api/v1/library-assets/storage", {}, undefined, "GET"),
    );
    expect(usage).toMatchObject({ usedBytes: 0, quotaBytes: 10 * 1024 ** 3, byKind: [] });
    const created = await ok<LibraryAssetDto>(upload(await png()), 201);
    const after = await ok<StorageUsageDto>(
      send(storage.GET, "/api/v1/library-assets/storage", {}, undefined, "GET"),
    );
    expect(after.usedBytes).toBe(created.storedBytes);
    expect(after.byKind).toEqual([{ kind: "library_image", bytes: created.storedBytes }]);

    // Almost full: refused before anything is kept, with what is left in the message.
    const workspace = await db.workspace.findFirstOrThrow();
    await db.workspace.update({
      where: { id: workspace.id },
      data: { storageQuotaBytes: BigInt(created.storedBytes + 100) },
    });
    const full = await fails(upload(await png(800, 800), { title: "Big" }), 409, "storage_full");
    expect(full.error.message).toMatch(/100 bytes of the .* storage limit is left/);
    expect(await db.libraryAsset.count()).toBe(1);
    expect(await db.asset.count({ where: { status: { not: "orphaned" } } })).toBe(1);

    const raised = await ok<StorageUsageDto>(
      send(
        storage.PUT,
        "/api/v1/library-assets/storage",
        {},
        { quotaGb: 2, expectedVersion: after.version },
        "PUT",
      ),
    );
    expect(raised.quotaBytes).toBe(2 * 1024 ** 3);
    await fails(
      send(
        storage.PUT,
        "/api/v1/library-assets/storage",
        {},
        { quotaGb: 3, expectedVersion: after.version },
        "PUT",
      ),
      409,
    );
    await ok(upload(await png(800, 800), { title: "Big" }), 201);
  });
});

describe("asset library scope, changes and links", () => {
  it("scope decides which novels see an image; editors change, viewers of other workspaces don't", async () => {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Coast books" }),
      201,
    );
    const one = await newNovel("Book one", series.id);
    const two = await newNovel("Book two", series.id);
    const alone = await newNovel("Standalone");
    const mk = async (title: string, scope: unknown) =>
      ok<LibraryAssetDto>(upload(await png(), { title, scope: JSON.stringify(scope) }), 201);
    await mk("Everywhere", { level: "account" });
    await mk("Series map", { level: "series", seriesId: series.id });
    await mk("Book one sketch", { level: "novel", novelId: one.id });
    const names = async (novelId: string) =>
      (await list(`?novelId=${novelId}`)).map((a) => a.title).sort();
    expect(await names(one.id)).toEqual(["Book one sketch", "Everywhere", "Series map"]);
    expect(await names(two.id)).toEqual(["Everywhere", "Series map"]);
    expect(await names(alone.id)).toEqual(["Everywhere"]);
    expect((await list()).length).toBe(3);

    // Another workspace sees none of it and can't change it.
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect(await list("", other)).toEqual([]);
    const target = (await list())[0] as LibraryAssetDto;
    await fails(
      send(
        item.PATCH,
        `/api/v1/library-assets/${target.id}`,
        { libraryAssetId: target.id },
        { expectedVersion: target.version, title: "Stolen" },
        "PATCH",
        other,
      ),
      404,
    );
    await fails(
      upload(
        await png(),
        { scope: JSON.stringify({ level: "novel", novelId: one.id }) },
        { as: other },
      ),
      404,
    );
    await fails(
      send(library.GET, `/api/v1/library-assets?novelId=${one.id}`, {}, undefined, "GET", other),
      404,
    );
  });

  it("edits need the current version; archive, trash and restore change what is listed", async () => {
    const created = await ok<LibraryAssetDto>(upload(await png(), { title: "Pier" }), 201);
    const patch = (body: Record<string, unknown>) =>
      send(
        item.PATCH,
        `/api/v1/library-assets/${created.id}`,
        { libraryAssetId: created.id },
        body,
        "PATCH",
      );
    const edited = await ok<LibraryAssetDto>(
      patch({
        expectedVersion: created.version,
        caption: "At dusk",
        folder: "Places",
        tags: ["pier"],
      }),
    );
    expect(edited).toMatchObject({
      title: "Pier",
      caption: "At dusk",
      folder: "Places",
      tags: ["pier"],
    });
    expect(edited.version).toBe(created.version + 1);
    await fails(patch({ expectedVersion: created.version, title: "Old" }), 409);
    expect((await list("?folder=Places")).map((a) => a.title)).toEqual(["Pier"]);
    expect((await list("?tag=pier")).length).toBe(1);
    expect((await list("?q=dusk")).length).toBe(1);

    const archived = await ok<LibraryAssetDto>(lifecycle(created.id, "archive", edited.version));
    expect(await list()).toEqual([]);
    expect((await list("?view=archived")).map((a) => a.id)).toEqual([created.id]);
    const trashed = await ok<LibraryAssetDto>(lifecycle(created.id, "trash", archived.version));
    expect((await list("?view=trash")).map((a) => a.id)).toEqual([created.id]);
    const restored = await ok<LibraryAssetDto>(lifecycle(created.id, "restore", trashed.version));
    const back = await ok<LibraryAssetDto>(lifecycle(created.id, "unarchive", restored.version));
    expect(back).toMatchObject({ archived: false, trashed: false });
    expect((await list()).map((a) => a.id)).toEqual([created.id]);
  });

  it("is shown with entries and scenes that can see it, never across novels", async () => {
    const book = await newNovel("Book");
    const otherBook = await newNovel("Other book");
    const scene = await newScene(book.id);
    const otherScene = await newScene(otherBook.id);
    const entry = await newEntry(book.id, "Old harbour");
    const sketch = await ok<LibraryAssetDto>(
      upload(await png(), {
        title: "Book sketch",
        scope: JSON.stringify({ level: "novel", novelId: book.id }),
      }),
      201,
    );
    const shared = await ok<LibraryAssetDto>(upload(await png(), { title: "Shared" }), 201);

    const withEntry = await ok<LibraryAssetDto>(link(sketch.id, { entryId: entry.id }));
    expect(withEntry.links).toEqual([
      { kind: "entry", id: entry.id, title: "Old harbour", novelId: null },
    ]);
    const both = await ok<LibraryAssetDto>(link(sketch.id, { sceneId: scene.id }));
    expect(both.links.map((l) => l.kind)).toEqual(["entry", "scene"]);
    // Linking twice changes nothing.
    expect((await ok<LibraryAssetDto>(link(sketch.id, { sceneId: scene.id }))).links).toHaveLength(
      2,
    );
    expect((await list(`?entryId=${entry.id}`)).map((a) => a.title)).toEqual(["Book sketch"]);
    expect((await list(`?sceneId=${scene.id}`)).map((a) => a.title)).toEqual(["Book sketch"]);

    // A novel's image can't be shown in another novel; the whole library's can.
    await fails(link(sketch.id, { sceneId: otherScene.id }), 409, "out_of_scope");
    await ok(link(shared.id, { sceneId: otherScene.id }));
    await fails(link(sketch.id, { sceneId: crypto.randomUUID() }), 404);

    const removed = await ok<LibraryAssetDto>(link(sketch.id, { entryId: entry.id }, false));
    expect(removed.links.map((l) => l.kind)).toEqual(["scene"]);

    // A trashed image can't be shown with anything new.
    const fresh = await ok<LibraryAssetDto>(
      send(
        item.GET,
        `/api/v1/library-assets/${shared.id}`,
        { libraryAssetId: shared.id },
        undefined,
        "GET",
      ),
    );
    await ok(lifecycle(shared.id, "trash", fresh.version));
    await fails(link(shared.id, { entryId: entry.id }), 409, "not_active");
  });
});

describe("asset library deletion", () => {
  it("is permanent only from the trash, by the owner, after a preview listing its links", async () => {
    const book = await newNovel("Book");
    const scene = await newScene(book.id);
    const created = await ok<LibraryAssetDto>(upload(await png(), { title: "Doomed" }), 201);
    const linked = await ok<LibraryAssetDto>(link(created.id, { sceneId: scene.id }));
    const target = { kind: "library_asset", id: created.id };
    await fails(
      send(
        purgePreview.GET,
        `/api/v1/purge/preview?kind=library_asset&id=${created.id}`,
        {},
        undefined,
        "GET",
      ),
      409,
      "not_in_trash",
    );
    const trashed = await ok<LibraryAssetDto>(lifecycle(created.id, "trash", linked.version));
    const preview = await ok<PurgePreviewDto>(
      send(
        purgePreview.GET,
        `/api/v1/purge/preview?kind=library_asset&id=${created.id}`,
        {},
        undefined,
        "GET",
      ),
    );
    expect(preview).toMatchObject({ name: "Doomed", version: trashed.version, blocked: [] });
    expect(preview.goes.map((g) => g.key)).toEqual(["files"]);
    expect(preview.clears).toEqual([{ key: "scene_links", label: "Shown with scenes", count: 1 }]);

    // An editor may trash, never delete permanently.
    await createOtherWorkspace();
    const editorUser = await db.user.findFirstOrThrow({ where: { email: OTHER.email } });
    const workspace = await db.workspace.findFirstOrThrow({
      where: { owner: { email: OWNER.email } },
    });
    await db.membership.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId: workspace.id,
        userId: editorUser.id,
        role: "editor",
      },
    });
    const editor = await signIn(OTHER.email, OTHER.password);
    const request = { ...target, expectedVersion: trashed.version, confirm: true };
    expect(
      (await send(purge.POST, "/api/v1/purge", {}, request, "POST", editor)).status,
    ).toBeGreaterThanOrEqual(403);

    await ok(send(purge.POST, "/api/v1/purge", {}, request));
    expect(await db.libraryAsset.count()).toBe(0);
    expect(await db.assetLink.count()).toBe(0);
    const asset = await db.asset.findUniqueOrThrow({ where: { id: created.assetId } });
    expect(asset.status).toBe("orphaned");
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "part.purge" } });
    expect(audit.objectType).toBe("library_asset");
  });

  it("a novel deleted permanently takes its own images; the whole library's stay", async () => {
    const book = await newNovel("Short-lived");
    const scene = await newScene(book.id);
    const own = await ok<LibraryAssetDto>(
      upload(await png(), {
        title: "Own",
        scope: JSON.stringify({ level: "novel", novelId: book.id }),
      }),
      201,
    );
    const shared = await ok<LibraryAssetDto>(upload(await png(), { title: "Shared" }), 201);
    await ok(link(own.id, { sceneId: scene.id }));
    await ok(link(shared.id, { sceneId: scene.id }));
    const current = await ok<NovelDto>(
      send(novelItem.GET, `/api/v1/novels/${book.id}`, { novelId: book.id }, undefined, "GET"),
    );
    const trashed = await ok<NovelDto>(
      send(
        novelLifecycle.POST,
        `/api/v1/novels/${book.id}/lifecycle`,
        { novelId: book.id },
        {
          action: "trash",
          expectedVersion: current.version,
        },
      ),
    );
    // While the novel is in the trash, its images aren't found.
    await fails(
      send(
        item.GET,
        `/api/v1/library-assets/${own.id}`,
        { libraryAssetId: own.id },
        undefined,
        "GET",
      ),
      404,
    );
    await ok(
      send(
        novelItem.DELETE,
        `/api/v1/novels/${book.id}`,
        { novelId: book.id },
        { expectedVersion: trashed.version, confirmTitle: "Short-lived" },
        "DELETE",
      ),
      204,
    );
    expect((await db.libraryAsset.findMany()).map((a) => a.title)).toEqual(["Shared"]);
    expect(await db.assetLink.count()).toBe(0);
    expect((await db.asset.findUniqueOrThrow({ where: { id: own.assetId } })).status).toBe(
      "orphaned",
    );
    expect((await db.asset.findUniqueOrThrow({ where: { id: shared.assetId } })).status).toBe(
      "ready",
    );
  });
});
