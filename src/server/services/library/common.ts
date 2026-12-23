import "server-only";
import type { Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import type { CoverDto, Crop } from "@/shared/schemas/library.ts";

// Helpers shared by the novel and series services.

/** The workspace the actor works in; without one there is nothing to show (404). */
export function workspaceOf(actor: Actor): string {
  if (!actor.workspace) throw notFound();
  return actor.workspace.id;
}

/**
 * Serialises structural changes (ranks, membership) within one workspace's library, so
 * two concurrent creates or moves cannot compute the same rank. Held until commit.
 */
export async function lockLibrary(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.library:${workspaceId}`}))`;
}

/** Turns "0 rows updated by UPDATE … WHERE version = expected" into 404 or 409. */
export function assertUpdated(
  count: number,
  current: { version: number } | null,
): asserts current is { version: number } {
  if (count === 1) return;
  if (!current) throw notFound();
  throw versionConflict(current.version);
}

export function conflict(message: string, reason: string, extra: Record<string, unknown> = {}) {
  return new ApiError("conflict", message, { details: { reason, ...extra } });
}

export interface CoverRow {
  id: string;
  altText: string;
  width: number;
  height: number;
  crop: unknown;
  status: string;
}

export const COVER_SELECT = {
  id: true,
  altText: true,
  width: true,
  height: true,
  crop: true,
  status: true,
} as const;

export function assetUrl(assetId: string, variant: "cover" | "thumb" | "original"): string {
  return `/api/v1/assets/${assetId}/${variant}`;
}

export function coverDto(asset: CoverRow | null): CoverDto | null {
  if (!asset || asset.status !== "ready") return null;
  return {
    assetId: asset.id,
    altText: asset.altText,
    coverUrl: assetUrl(asset.id, "cover"),
    thumbUrl: assetUrl(asset.id, "thumb"),
    width: asset.width,
    height: asset.height,
    crop: (asset.crop as Crop | null) ?? null,
  };
}

export const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);
