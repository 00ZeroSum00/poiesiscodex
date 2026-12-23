import "server-only";
import type { Tx } from "@/server/db/client.ts";
import { purgeLibraryAssetsOf } from "@/server/services/assets/library.ts";
import { purgeResearchOf } from "@/server/services/research/library.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import type { OwnerScope } from "@/server/services/codex/common.ts";

// Permanent deletion of a novel or series takes its Codex and snippets with it (the owner
// confirmed deleting the whole book or series). Runs inside the purge transaction.

/** Rows that point at a novel's scenes; run before the scenes are deleted. */
export async function purgeNovelLinks(tx: Tx, novelId: string): Promise<void> {
  // Progressions of any entry (the series' too) anchored in this book.
  await tx.codexProgression.deleteMany({ where: { anchorNovelId: novelId } });
  await tx.mention.deleteMany({ where: { novelId } });
  await tx.mentionSource.deleteMany({ where: { novelId } });
}

/** A novel's or series' own entries, fields, calendars and snippets (revisions cascade). */
export async function purgeCodex(tx: Tx, owner: OwnerScope, now?: Date): Promise<number> {
  const where = owner.novelId ? { novelId: owner.novelId } : { seriesId: owner.seriesId };
  await tx.mention.deleteMany({ where });
  await tx.mentionSource.deleteMany({ where });
  const thumbnails = await tx.codexEntry.findMany({
    where: { ...where, thumbnailAssetId: { not: null } },
    select: { thumbnailAssetId: true },
  });
  const entries = await tx.codexEntry.deleteMany({ where });
  await tx.codexFieldDefinition.deleteMany({ where });
  // Events first: they may use the calendars. Their links cascade.
  await tx.storyEvent.deleteMany({ where });
  await tx.storyCalendar.deleteMany({ where });
  await tx.snippet.deleteMany({ where });
  // Its own library images (ADR-124); the whole library's and the series' stay.
  await purgeLibraryAssetsOf(tx, owner, now);
  await purgeResearchOf(tx, owner, now);
  for (const { thumbnailAssetId } of thumbnails) {
    if (thumbnailAssetId) await orphanAsset(tx, thumbnailAssetId, now);
  }
  return entries.count;
}
