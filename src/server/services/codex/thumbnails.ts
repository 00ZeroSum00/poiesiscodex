import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  processSquareUpload,
  recropOriginal,
  storedBytesOf,
  type ProcessedCover,
} from "@/server/services/assets/images.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import { readVariant, writeVariants } from "@/server/services/assets/storage.ts";
import { conflict } from "@/server/services/library/common.ts";
import { lockEntry } from "@/server/services/codex/common.ts";
import { ENTRY_INCLUDE, entryDto, loadEntry } from "@/server/services/codex/entries.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import type { EntryDto, ScopeDto } from "@/shared/schemas/codex.ts";
import type { Crop } from "@/shared/schemas/library.ts";

// Entry thumbnails (CDX-002): the cover pipeline with a square centre crop. The picture is
// staged, written, then attached in one transaction that checks the entry's version; a
// failed attach leaves the files to the orphan clean-up.

export async function uploadEntryThumbnail(
  client: Db,
  actor: Actor,
  entryId: string,
  upload: {
    file: Buffer;
    originalName: string;
    altText?: string;
    crop?: Crop;
    expectedVersion: number;
  },
  context: ServiceContext = {},
): Promise<EntryDto> {
  const { row, scope } = await loadEntry(client, actor, entryId, "library.write");
  if (row.version !== upload.expectedVersion) throw versionConflict(row.version);
  const processed = await processSquareUpload(upload.file, upload.crop);
  return attach(
    client,
    actor,
    entryId,
    row.workspaceId,
    scope,
    processed,
    {
      originalName: upload.originalName,
      altText: upload.altText ?? "",
      expectedVersion: upload.expectedVersion,
    },
    context,
  );
}

/** A new square crop (and/or alt text) of the entry's current picture, from its original. */
export async function recropEntryThumbnail(
  client: Db,
  actor: Actor,
  entryId: string,
  input: { crop: Crop; altText?: string; expectedVersion: number },
  context: ServiceContext = {},
): Promise<EntryDto> {
  const { row, scope } = await loadEntry(client, actor, entryId, "library.write");
  if (row.version !== input.expectedVersion) throw versionConflict(row.version);
  if (!row.thumbnailAssetId) {
    throw conflict("There is no picture to crop. Add one first.", "no_picture");
  }
  const current = await client.asset.findUnique({ where: { id: row.thumbnailAssetId } });
  if (!current || current.status !== "ready") throw notFound();
  const original = await readVariant(current.workspaceId, current.storageKey, "original");
  if (!original) {
    throw new ApiError(
      "conflict",
      "The original picture is missing on the server. Add the picture again.",
      { details: { reason: "original_missing" } },
    );
  }
  const processed = await recropOriginal(original, input.crop, "square");
  return attach(
    client,
    actor,
    entryId,
    row.workspaceId,
    scope,
    processed,
    {
      originalName: current.originalName,
      altText: input.altText ?? current.altText,
      expectedVersion: input.expectedVersion,
    },
    context,
  );
}

async function attach(
  client: Db,
  actor: Actor,
  entryId: string,
  workspaceId: string,
  scope: ScopeDto,
  processed: ProcessedCover,
  upload: { originalName: string; altText: string; expectedVersion: number },
  context: ServiceContext,
): Promise<EntryDto> {
  const row = { workspaceId };
  const assetId = newId();
  const storageKey = newId();
  await client.asset.create({
    data: {
      id: assetId,
      workspaceId: row.workspaceId,
      kind: "codex_thumbnail",
      status: "staged",
      storageKey,
      originalName: upload.originalName.slice(0, 255),
      mime: "image/webp",
      bytes: processed.bytes,
      sha256: processed.sha256,
      width: processed.width,
      height: processed.height,
      altText: upload.altText.slice(0, 500),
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
    return await client.$transaction(async (tx) => {
      await lockEntry(tx, entryId);
      const current = await tx.codexEntry.findUnique({ where: { id: entryId } });
      if (!current) throw notFound();
      if (current.version !== upload.expectedVersion) throw versionConflict(current.version);
      await tx.asset.update({ where: { id: assetId }, data: { status: "ready" } });
      const updated = await tx.codexEntry.update({
        where: { id: entryId },
        data: { thumbnailAssetId: assetId, version: { increment: 1 } },
        include: ENTRY_INCLUDE,
      });
      if (current.thumbnailAssetId) await orphanAsset(tx, current.thumbnailAssetId, context.now);
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "codex.thumbnail_set",
        objectType: "codex_entry",
        objectId: entryId,
        requestId: context.requestId,
        metadata: { assetId, replacedAssetId: current.thumbnailAssetId },
      });
      return entryDto(updated, scope);
    });
  } catch (error) {
    await client.$transaction((tx) => orphanAsset(tx, assetId)).catch(() => undefined);
    throw error;
  }
}
