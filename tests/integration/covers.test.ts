import { rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET as assetGet } from "@/app/api/v1/assets/[assetId]/[variant]/route.ts";
import * as cover from "@/app/api/v1/novels/[novelId]/cover/route.ts";
import { GET as exportGet } from "@/app/api/v1/novels/[novelId]/export/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import { db } from "@/server/db/client.ts";
import { runOnce } from "@/server/jobs/worker.ts";
import { ORPHAN_GRACE_MS } from "@/server/services/assets/lifecycle.ts";
import { assetDir, readVariant } from "@/server/services/assets/storage.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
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
import { checkEpub } from "../support/epub-check.ts";

// Cover uploads (LIB-002, FND-021) against real files under the test ASSET_ROOT.
// Images are generated here: synthetic colour blocks, never real artwork or photos.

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

async function image(
  width: number,
  height: number,
  format: "png" | "jpeg" | "webp" = "png",
): Promise<Buffer> {
  const base = sharp({
    create: { width, height, channels: 3, background: { r: 47, g: 111, b: 104 } },
  });
  return format === "png"
    ? base.png().toBuffer()
    : format === "jpeg"
      ? base.jpeg().toBuffer()
      : base.webp().toBuffer();
}

async function newNovel(): Promise<NovelDto> {
  const response = await call(
    novels.POST,
    makeRequest("/api/v1/novels", { body: { title: "Cover Test" }, cookie }),
  );
  return (await response.json()) as NovelDto;
}

function upload(
  novelId: string,
  file: Buffer | string,
  fields: Record<string, string>,
  options: { as?: string; name?: string; type?: string } = {},
) {
  const form = new FormData();
  form.set(
    "file",
    new Blob([typeof file === "string" ? file : new Uint8Array(file)], {
      type: options.type ?? "image/png",
    }),
    options.name ?? "cover.png",
  );
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const req = new Request(`${ORIGIN}/api/v1/novels/${novelId}/cover`, {
    method: "PUT",
    headers: { cookie: options.as ?? cookie, origin: ORIGIN },
    body: form,
  });
  return call(cover.PUT, req, { novelId });
}

function download(assetId: string, variant: string, as = cookie) {
  return call(assetGet, makeRequest(`/api/v1/assets/${assetId}/${variant}`, { cookie: as }), {
    assetId,
    variant,
  });
}

describe("cover upload (LIB-002)", () => {
  it("stores a 2:3 cover and thumbnail and serves them to the owner only", async () => {
    const novel = await newNovel();
    const response = await upload(novel.id, await image(1200, 1200), {
      expectedVersion: "1",
      altText: "Green block",
    });
    expect(response.status).toBe(200);
    const updated = (await response.json()) as NovelDto;
    expect(updated.version).toBe(2);
    expect(updated.cover).toMatchObject({ altText: "Green block", width: 1200, height: 1200 });
    // Default crop: the largest centred 2:3 rectangle.
    expect(updated.cover?.crop).toEqual({ x: 200, y: 0, width: 800, height: 1200 });

    const assetId = updated.cover?.assetId ?? "";
    const thumb = await download(assetId, "thumb");
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get("content-type")).toBe("image/webp");
    expect(thumb.headers.get("cache-control")).toContain("immutable");
    expect(thumb.headers.get("x-content-type-options")).toBe("nosniff");
    const meta = await sharp(Buffer.from(await thumb.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([240, 360]);

    const coverMeta = await sharp(
      Buffer.from(await (await download(assetId, "cover")).arrayBuffer()),
    ).metadata();
    expect([coverMeta.width, coverMeta.height]).toEqual([600, 900]);

    // Revalidation with the ETag.
    const etag = thumb.headers.get("etag") ?? "";
    const again = await call(
      assetGet,
      makeRequest(`/api/v1/assets/${assetId}/thumb`, {
        cookie,
        headers: { "if-none-match": etag },
      }),
      { assetId, variant: "thumb" },
    );
    expect(again.status).toBe(304);

    // Nobody else, and nobody signed out.
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect((await download(assetId, "thumb", other)).status).toBe(404);
    expect((await download(assetId, "thumb", "")).status).toBe(401);
    expect((await download(assetId, "../../etc", cookie)).status).toBe(404);
  });

  it("strips metadata (e.g. EXIF) from what it stores", async () => {
    const novel = await newNovel();
    const withExif = await sharp(await image(600, 900, "jpeg"))
      .withExif({ IFD0: { Copyright: "synthetic-private-note", Artist: "synthetic-person" } })
      .jpeg()
      .toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    const response = await upload(
      novel.id,
      withExif,
      { expectedVersion: "1" },
      { name: "photo.jpg", type: "image/jpeg" },
    );
    expect(response.status).toBe(200);
    const asset = await db.asset.findFirstOrThrow();
    const stored = await readVariant(asset.workspaceId, asset.storageKey, "original");
    expect(stored).not.toBeNull();
    const meta = await sharp(stored ?? Buffer.alloc(0)).metadata();
    expect(meta.exif).toBeUndefined();
    expect(stored?.includes(Buffer.from("synthetic-private-note"))).toBe(false);
  });

  it("refuses non-images (by signature, whatever the name says), tiny images and huge files", async () => {
    const novel = await newNovel();
    const fake = await upload(
      novel.id,
      "<svg onload=alert(1)>",
      { expectedVersion: "1" },
      { name: "cover.png" },
    );
    expect(fake.status).toBe(400);
    const svg = await upload(
      novel.id,
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"></svg>',
      { expectedVersion: "1" },
      { name: "cover.svg", type: "image/svg+xml" },
    );
    expect(svg.status).toBe(400);
    expect((await upload(novel.id, await image(30, 45), { expectedVersion: "1" })).status).toBe(
      400,
    );
    const huge = await upload(novel.id, Buffer.alloc(11 * 1024 * 1024, 1), {
      expectedVersion: "1",
    });
    expect(huge.status).toBe(413);
    expect(await db.asset.count()).toBe(0);
  });

  it("validates the crop and the version", async () => {
    const novel = await newNovel();
    const badShape = await upload(novel.id, await image(1000, 1000), {
      expectedVersion: "1",
      crop: JSON.stringify({ x: 0, y: 0, width: 500, height: 500 }),
    });
    expect(badShape.status).toBe(400);
    const outside = await upload(novel.id, await image(1000, 1000), {
      expectedVersion: "1",
      crop: JSON.stringify({ x: 800, y: 0, width: 400, height: 600 }),
    });
    expect(outside.status).toBe(400);
    const stale = await upload(novel.id, await image(600, 900), { expectedVersion: "7" });
    expect(stale.status).toBe(409);
    expect(await db.asset.count()).toBe(0);
  });

  it("a cross-site upload is refused (origin check applies to multipart too)", async () => {
    const novel = await newNovel();
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(await image(600, 900))]), "c.png");
    form.set("expectedVersion", "1");
    const req = new Request(`${ORIGIN}/api/v1/novels/${novel.id}/cover`, {
      method: "PUT",
      headers: { cookie, origin: "https://evil.example" },
      body: form,
    });
    expect((await call(cover.PUT, req, { novelId: novel.id })).status).toBe(403);
  });
});

describe("replacing, re-cropping and removing covers; file cleanup (FND-018, FND-021)", () => {
  it("old covers are orphaned and their files removed by the worker after the grace period", async () => {
    const novel = await newNovel();
    const first = (await (
      await upload(novel.id, await image(900, 900), { expectedVersion: "1" })
    ).json()) as NovelDto;
    const firstAsset = await db.asset.findUniqueOrThrow({
      where: { id: first.cover?.assetId ?? "" },
    });

    // Re-crop: a new asset from the stored original.
    const recrop = await call(
      cover.PATCH,
      makeRequest(`/api/v1/novels/${novel.id}/cover`, {
        method: "PATCH",
        body: {
          expectedVersion: 2,
          crop: { x: 0, y: 0, width: 600, height: 900 },
          altText: "Left",
        },
        cookie,
      }),
      { novelId: novel.id },
    );
    expect(recrop.status).toBe(200);
    const second = (await recrop.json()) as NovelDto;
    expect(second.cover?.assetId).not.toBe(first.cover?.assetId);
    expect(second.cover?.crop).toEqual({ x: 0, y: 0, width: 600, height: 900 });
    expect((await db.asset.findUniqueOrThrow({ where: { id: firstAsset.id } })).status).toBe(
      "orphaned",
    );
    expect((await download(firstAsset.id, "thumb")).status).toBe(404);

    // Remove: the current cover is orphaned too.
    const removed = await call(
      cover.DELETE,
      makeRequest(`/api/v1/novels/${novel.id}/cover`, {
        method: "DELETE",
        body: { expectedVersion: 3 },
        cookie,
      }),
      { novelId: novel.id },
    );
    expect(((await removed.json()) as NovelDto).cover).toBeNull();

    // Before the grace period nothing runs; after it, files and rows go.
    expect(await runOnce(db)).toBeNull();
    const later = new Date(Date.now() + ORPHAN_GRACE_MS + 60_000);
    const results = [await runOnce(db, { now: later }), await runOnce(db, { now: later })];
    expect(results.map((r) => r?.state)).toEqual(["succeeded", "succeeded"]);
    expect(await db.asset.count()).toBe(0);
    expect(await readVariant(firstAsset.workspaceId, firstAsset.storageKey, "original")).toBeNull();
    expect(assetDir(firstAsset.workspaceId, firstAsset.storageKey)).toContain(
      path.resolve("./data/test-assets"),
    );
  });

  it("a failed attach leaves no live asset behind (stale version after processing)", async () => {
    const novel = await newNovel();
    // Change the novel between the upload's early version check and its attach step by
    // uploading twice concurrently with the same expected version: exactly one wins.
    const [a, b] = await Promise.all([
      upload(novel.id, await image(600, 900), { expectedVersion: "1" }),
      upload(novel.id, await image(600, 900), { expectedVersion: "1" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const assets = await db.asset.findMany({ select: { status: true } });
    expect(assets.filter((asset) => asset.status === "ready")).toHaveLength(1);
    expect(assets.filter((asset) => asset.status === "staged")).toHaveLength(0);
  });
});

describe("the cover in an e-book (IO-009, ADR-145)", () => {
  it("goes in as JPEG for the whole novel, and a lost file doesn't stop the export", async () => {
    const novel = await newNovel();
    expect(
      (await upload(novel.id, await image(800, 1200), { expectedVersion: String(novel.version) }))
        .status,
    ).toBeLessThan(300);
    const download = async () => {
      const response = await call(
        exportGet,
        makeRequest(`/api/v1/novels/${novel.id}/export?format=epub`, { cookie }),
        { novelId: novel.id },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/epub+zip");
      expect(response.headers.get("content-disposition")).toContain("Cover-Test.epub");
      return checkEpub(Buffer.from(await response.arrayBuffer()));
    };
    const book = await download();
    expect(book.problems).toEqual([]);
    const jpeg = book.parts.get("EPUB/cover.jpg");
    expect((await sharp(jpeg).metadata()).format).toBe("jpeg");
    await rm(path.resolve("./data/test-assets"), { recursive: true, force: true });
    const without = await download();
    expect(without.problems).toEqual([]);
    expect(without.parts.has("EPUB/cover.jpg")).toBe(false);
  });
});
