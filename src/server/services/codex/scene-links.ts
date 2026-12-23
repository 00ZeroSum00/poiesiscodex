import "server-only";
import type { Tx } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";

// Links from scenes to entries: manual references and the POV character (CDX-012,
// ADR-062). An entry must be visible from the scene's novel (its own or its series') and
// not in the trash; a POV must be a character.

function invalid(path: string, message: string): ApiError {
  return new ApiError("invalid_request", message, { details: { issues: [{ path, message }] } });
}

export async function assertSceneEntries(
  tx: Tx,
  novelId: string,
  referenceIds: string[],
  povEntryId: string | null,
): Promise<void> {
  const ids = [...new Set([...referenceIds, ...(povEntryId ? [povEntryId] : [])])];
  if (ids.length === 0) return;
  const novel = await tx.novel.findUnique({
    where: { id: novelId },
    select: { seriesId: true, series: { select: { deletedAt: true } } },
  });
  const seriesId = novel?.seriesId && !novel.series?.deletedAt ? novel.seriesId : null;
  const entries = await tx.codexEntry.findMany({
    where: {
      id: { in: ids },
      deletedAt: null,
      OR: [{ novelId }, ...(seriesId ? [{ seriesId }] : [])],
    },
    select: { id: true, type: true },
  });
  const found = new Map(entries.map((entry) => [entry.id, entry]));
  for (const id of referenceIds) {
    if (!found.has(id))
      throw invalid("referenceIds", "A Codex entry isn't available in this novel.");
  }
  if (povEntryId) {
    const pov = found.get(povEntryId);
    if (!pov) throw invalid("povEntryId", "That character isn't available in this novel.");
    if (pov.type !== "character")
      throw invalid("povEntryId", "The point of view must be a character.");
  }
}
