import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import {
  processCoverUpload,
  recropOriginal,
  storedBytesOf,
  type ProcessedCover,
} from "@/server/services/assets/images.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import { readVariant, writeVariants, type Variant } from "@/server/services/assets/storage.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { Crop } from "@/shared/schemas/library.ts";

// Covers for novels and series (LIB-002). Files cannot be written atomically with SQL,
// so a cover change runs in three steps (MP§5):
//   1. create the Asset row as `staged`;
//   2. write its files;
//   3. in one transaction: re-check the target's version, point it at the new asset,
//      mark the asset `ready` and orphan the previous cover.
// If step 3 fails, the new asset is orphaned; if the process dies after step 1, the
// maintenance sweep orphans staged assets older than an hour. Orphaned files are removed
// by the job worker after a grace period. Assets are immutable: a re-crop makes a new one.

export type CoverTarget = { type: "novel" | "series"; id: string };

interface TargetRow {
  id: string;
  workspaceId: string;
  version: number;
  coverAssetId: string | null;
  deletedAt: Date | null;
}

async function loadTarget(client: Db | Tx, actor: Actor, target: CoverTarget): Promise<TargetRow> {
  const select = {
    id: true,
    workspaceId: true,
    version: true,
    coverAssetId: true,
    deletedAt: true,
  };
  const row =
    target.type === "novel"
      ? await client.novel.findUnique({ where: { id: target.id }, select })
      : await client.series.findUnique({ where: { id: target.id }, select });
  if (!row) throw notFound();
  assertCan(actor, "library.write", {
    type: target.type,
    id: row.id,
    workspaceId: row.workspaceId,
  });
  if (row.deletedAt) {
    throw conflict(
      `This ${target.type} is in the trash. Restore it before changing its cover.`,
      "in_trash",
    );
  }
  return row;
}

async function setTargetCover(
  tx: Tx,
  target: CoverTarget,
  expectedVersion: number,
  assetId: string | null,
): Promise<number> {
  const where = { id: target.id, version: expectedVersion };
  const data = { coverAssetId: assetId, version: { increment: 1 } };
  const result =
    target.type === "novel"
      ? await tx.novel.updateMany({ where, data })
      : await tx.series.updateMany({ where, data });
  return result.count;
}

async function currentVersion(tx: Tx, target: CoverTarget): Promise<number | null> {
  const row =
    target.type === "novel"
      ? await tx.novel.findUnique({ where: { id: target.id }, select: { version: true } })
      : await tx.series.findUnique({ where: { id: target.id }, select: { version: true } });
  return row?.version ?? null;
}

async function storeAndAttach(
  client: Db,
  actor: Actor,
  target: CoverTarget,
  row: TargetRow,
  processed: ProcessedCover,
  meta: {
    originalName: string;
    altText: string;
    expectedVersion: number;
    requestId?: string | undefined;
  },
): Promise<void> {
  const assetId = newId();
  const storageKey = newId();
  await client.asset.create({
    data: {
      id: assetId,
      workspaceId: row.workspaceId,
      kind: "cover",
      status: "staged",
      storageKey,
      originalName: meta.originalName.slice(0, 255),
      mime: "image/webp",
      bytes: processed.bytes,
      sha256: processed.sha256,
      width: processed.width,
      height: processed.height,
      altText: meta.altText.slice(0, 500),
      crop: processed.crop,
      variants: processed.variants,
      storedBytes: storedBytesOf(processed),
      createdById: actor.userId,
    },
  });

  try {
    await writeVariants(row.workspaceId, storageKey, {
      original: processed.original,
      cover: processed.cover,
      thumb: processed.thumb,
    });
    await client.$transaction(async (tx) => {
      const count = await setTargetCover(tx, target, meta.expectedVersion, assetId);
      if (count !== 1) {
        const version = await currentVersion(tx, target);
        if (version === null) throw notFound();
        throw versionConflict(version);
      }
      await tx.asset.update({ where: { id: assetId }, data: { status: "ready" } });
      if (row.coverAssetId) await orphanAsset(tx, row.coverAssetId);
      await recordAudit(tx, {
        actorId: actor.userId,
        action: `${target.type}.cover_set`,
        objectType: target.type,
        objectId: target.id,
        requestId: meta.requestId,
        metadata: { assetId, replacedAssetId: row.coverAssetId },
      });
    });
  } catch (error) {
    // The new files are not referenced by anything: schedule their removal.
    await client.$transaction((tx) => orphanAsset(tx, assetId)).catch(() => undefined);
    throw error;
  }
}

export interface CoverUpload {
  file: Buffer;
  originalName: string;
  altText?: string;
  crop?: Crop;
  expectedVersion: number;
}

export async function uploadCover(
  client: Db,
  actor: Actor,
  target: CoverTarget,
  upload: CoverUpload,
  context: { requestId?: string | undefined } = {},
): Promise<void> {
  const row = await loadTarget(client, actor, target);
  // Fail fast before the expensive image work; the attach step re-checks.
  if (row.version !== upload.expectedVersion) throw versionConflict(row.version);
  const processed = await processCoverUpload(upload.file, upload.crop);
  await storeAndAttach(client, actor, target, row, processed, {
    originalName: upload.originalName,
    altText: upload.altText ?? "",
    expectedVersion: upload.expectedVersion,
    requestId: context.requestId,
  });
}

/** New crop (and/or alt text) for the current cover, from its stored original. */
export async function recropCover(
  client: Db,
  actor: Actor,
  target: CoverTarget,
  input: { crop: Crop; altText?: string; expectedVersion: number },
  context: { requestId?: string | undefined } = {},
): Promise<void> {
  const row = await loadTarget(client, actor, target);
  if (row.version !== input.expectedVersion) throw versionConflict(row.version);
  if (!row.coverAssetId) throw conflict("There is no cover to crop. Upload one first.", "no_cover");
  const current = await client.asset.findUnique({ where: { id: row.coverAssetId } });
  if (!current || current.status !== "ready") throw notFound();
  const original = await readVariant(current.workspaceId, current.storageKey, "original");
  if (!original) {
    throw new ApiError(
      "conflict",
      "The original image is missing on the server. Upload the cover again.",
      {
        details: { reason: "original_missing" },
      },
    );
  }
  const processed = await recropOriginal(original, input.crop);
  await storeAndAttach(client, actor, target, row, processed, {
    originalName: current.originalName,
    altText: input.altText ?? current.altText,
    expectedVersion: input.expectedVersion,
    requestId: context.requestId,
  });
}

export async function removeCover(
  client: Db,
  actor: Actor,
  target: CoverTarget,
  input: { expectedVersion: number },
  context: { requestId?: string | undefined } = {},
): Promise<void> {
  await client.$transaction(async (tx) => {
    const row = await loadTarget(tx, actor, target);
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    if (!row.coverAssetId) return;
    const count = await setTargetCover(tx, target, input.expectedVersion, null);
    if (count !== 1) throw versionConflict((await currentVersion(tx, target)) ?? row.version);
    await orphanAsset(tx, row.coverAssetId);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: `${target.type}.cover_removed`,
      objectType: target.type,
      objectId: target.id,
      requestId: context.requestId,
      metadata: { assetId: row.coverAssetId },
    });
  });
}

/** An asset file the actor may read, for the download route. Orphaned assets are gone. */
export async function readAssetVariant(
  client: Db,
  actor: Actor,
  assetId: string,
  variant: Variant,
): Promise<{ data: Buffer; sha256: string }> {
  const asset = await client.asset.findUnique({ where: { id: assetId } });
  if (!asset || asset.status !== "ready") throw notFound();
  assertCan(actor, "asset.read", { type: "asset", id: asset.id, workspaceId: asset.workspaceId });
  const data = await readVariant(asset.workspaceId, asset.storageKey, variant);
  if (!data) throw notFound();
  return { data, sha256: asset.sha256 };
}
