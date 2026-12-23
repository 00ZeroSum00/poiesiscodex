import "server-only";
import type { Db } from "@/server/db/client.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { novelContext, visibleFrom } from "@/server/services/codex/common.ts";
import { togetherPairs } from "@/server/services/codex/together.ts";
import type { GraphDto } from "@/shared/graph/graph.ts";

// Knowledge graph (P14-07, ADR-130/131, EXN-005): the relations already entered between the
// Codex entries visible from a novel (its own and its series'). Nothing is inferred. Archived
// and trashed entries are left out, and so is any relation whose other end this novel cannot
// see (a series entry's family link to another book's entry). Beside them, computed and
// never stored: the pairs of those entries that appear in the same scenes (P17-05, ADR-139).

const PENDING_MS = 10 * 60_000;

export async function novelGraph(client: Db, actor: Actor, novelId: string): Promise<GraphDto> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const entries = await client.codexEntry.findMany({
    where: { ...visibleFrom(novel), deletedAt: null, archivedAt: null },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      type: true,
      color: true,
      novelId: true,
      tags: { select: { tag: { select: { id: true, name: true } } } },
    },
  });
  const ids = entries.map((entry) => entry.id);
  const relations =
    ids.length === 0
      ? []
      : await client.codexRelation.findMany({
          where: { sourceId: { in: ids }, targetId: { in: ids } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            sourceId: true,
            targetId: true,
            kind: true,
            directional: true,
            family: true,
            sourceWord: true,
            targetWord: true,
          },
        });
  // Counted before the pairs are read: 0 then means the pairs are complete. A check stuck for
  // longer than this is no reason to keep readers waiting (Mentions reports it).
  const pendingScenes = await client.mentionSource.count({
    where: {
      novelId: novel.id,
      sourceType: "scene",
      state: "pending",
      updatedAt: { gt: new Date(Date.now() - PENDING_MS) },
    },
  });
  const together = await togetherPairs(client, novel.id, ids);
  const places = await client.graphPlace.findMany({
    where: { novelId: novel.id, entryId: { in: ids } },
    orderBy: { entryId: "asc" },
    select: { entryId: true, x: true, y: true, version: true },
  });
  const tags = new Map<string, string>();
  for (const entry of entries) for (const { tag } of entry.tags) tags.set(tag.id, tag.name);
  return {
    nodes: entries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      type: entry.type,
      color: entry.color,
      scope: entry.novelId ? "novel" : "series",
      tagIds: entry.tags.map(({ tag }) => tag.id).sort(),
    })),
    edges: relations,
    together,
    pendingScenes,
    places,
    tags: [...tags]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)),
  };
}
