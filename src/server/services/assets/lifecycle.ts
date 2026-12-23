import "server-only";
import type { Tx } from "@/server/db/client.ts";
import { enqueueJob } from "@/server/jobs/queue.ts";

/** Files of an orphaned asset are kept this long before removal (in-flight downloads). */
export const ORPHAN_GRACE_MS = 60 * 60 * 1000;

/**
 * Marks an asset as no longer used and schedules removal of its files and row. Runs in
 * the caller's transaction, so the asset is orphaned exactly when the change that
 * dropped it commits (MP§5: staged uploads, status markers, safe reconciliation).
 */
export async function orphanAsset(tx: Tx, assetId: string, now = new Date()): Promise<void> {
  const asset = await tx.asset.update({
    where: { id: assetId },
    data: { status: "orphaned", orphanedAt: now },
    select: { workspaceId: true },
  });
  await enqueueJob(tx, {
    type: "asset.delete_files",
    scope: { assetId },
    workspaceId: asset.workspaceId,
    idempotencyKey: `asset.delete_files:${assetId}`,
    runAfter: new Date(now.getTime() + ORPHAN_GRACE_MS),
  });
}
