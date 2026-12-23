import "server-only";
import type { Db } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { novelContext, visibleFrom } from "@/server/services/codex/common.ts";
import { loadStory, type Story } from "@/server/services/codex/story.ts";
import type { GraphTogetherDto, TogetherScenesDto } from "@/shared/graph/graph.ts";

// “Appear together in scenes” (P17-05, ADR-139, EXN-015): for the entries a novel's graph
// shows, the scenes of that novel where two entries both appear: detected in the scene's
// text, referenced on the scene by hand, or its point of view. Archived scenes are left out,
// and so are summaries, musings and Codex text. Computed from the mention index on request:
// never stored, never turned into relations, never AI context (ADR-131, ADR-139).

/** Per scene: the entries present, and how (a set of "mention" | "reference" | "pov"). */
type Presence = Map<string, Map<string, Set<How>>>;
type How = "mention" | "reference" | "pov";

async function presence(
  client: Db,
  novelId: string,
  story: Story,
  entryIds: string[],
): Promise<Presence> {
  const out: Presence = new Map();
  if (entryIds.length === 0) return out;
  const add = (sceneId: string, entryId: string, how: How) => {
    const scene = story.byId.get(sceneId);
    if (!scene || scene.archived) return;
    let entries = out.get(sceneId);
    if (!entries) {
      entries = new Map<string, Set<How>>();
      out.set(sceneId, entries);
    }
    let hows = entries.get(entryId);
    if (!hows) {
      hows = new Set<How>();
      entries.set(entryId, hows);
    }
    hows.add(how);
  };
  const [mentions, references, povs] = await Promise.all([
    client.$queryRaw<{ sceneId: string; entryId: string }[]>`
      SELECT DISTINCT "sceneId", "entryId" FROM "Mention"
      WHERE "novelId" = ${novelId}::uuid AND "sourceType" = 'scene'
        AND "sceneId" IS NOT NULL AND "entryId" = ANY(${entryIds}::uuid[])`,
    client.sceneReference.findMany({
      where: { novelId, entryId: { in: entryIds } },
      select: { sceneId: true, entryId: true },
    }),
    client.scene.findMany({
      where: { novelId, povEntryId: { in: entryIds } },
      select: { id: true, povEntryId: true },
    }),
  ]);
  for (const m of mentions) add(m.sceneId, m.entryId, "mention");
  for (const r of references) add(r.sceneId, r.entryId, "reference");
  for (const p of povs) if (p.povEntryId) add(p.id, p.povEntryId, "pov");
  return out;
}

/** Every pair of the given entries that share at least one scene, with the count. */
export async function togetherPairs(
  client: Db,
  novelId: string,
  entryIds: string[],
): Promise<GraphTogetherDto[]> {
  const story = await loadStory(client, { novelId, seriesId: null });
  const scenes = await presence(client, novelId, story, entryIds);
  const counts = new Map<string, number>();
  for (const entries of scenes.values()) {
    const ids = [...entries.keys()].sort();
    for (let i = 0; i < ids.length; i += 1)
      for (let j = i + 1; j < ids.length; j += 1) {
        const key = `${ids[i] ?? ""}:${ids[j] ?? ""}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
  }
  return [...counts]
    .map(([key, n]) => {
      const [sourceId = "", targetId = ""] = key.split(":");
      return { sourceId, targetId, scenes: n };
    })
    .sort(
      (a, b) =>
        b.scenes - a.scenes ||
        (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0) ||
        (a.targetId < b.targetId ? -1 : 1),
    );
}

const EXCERPTS_PER_ENTRY = 3;

/** The scenes two entries share in a novel, in story order, with excerpts of each. */
export async function togetherScenes(
  client: Db,
  actor: Actor,
  novelId: string,
  /** The two entries, read only once the novel is known to be readable. */
  pair: () => { a: string; b: string },
): Promise<TogetherScenesDto> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const { a: aId, b: bId } = pair();
  if (aId === bId) throw notFound();
  // Both must be entries the graph shows (visible from the novel, not archived or trashed).
  const entries = await client.codexEntry.findMany({
    where: { ...visibleFrom(novel), id: { in: [aId, bId] }, deletedAt: null, archivedAt: null },
    select: { id: true, name: true },
  });
  const a = entries.find((e) => e.id === aId);
  const b = entries.find((e) => e.id === bId);
  if (!a || !b) throw notFound();
  const story = await loadStory(client, { novelId, seriesId: null });
  const scenes = await presence(client, novelId, story, [aId, bId]);
  const shared = [...scenes]
    .filter(([, present]) => present.has(aId) && present.has(bId))
    .map(([sceneId]) => sceneId);
  const excerpts = await client.mention.findMany({
    where: {
      novelId,
      sourceType: "scene",
      sceneId: { in: shared },
      entryId: { in: [aId, bId] },
    },
    orderBy: [{ start: "asc" }],
    select: { sceneId: true, entryId: true, excerpt: true },
  });
  const byScene = new Map<string, { entryId: string; excerpt: string }[]>();
  for (const row of excerpts) {
    if (!row.sceneId || !row.entryId) continue;
    const list = byScene.get(row.sceneId) ?? [];
    if (list.filter((e) => e.entryId === row.entryId).length < EXCERPTS_PER_ENTRY)
      list.push({ entryId: row.entryId, excerpt: row.excerpt });
    byScene.set(row.sceneId, list);
  }
  const how = (sceneId: string, id: string) => [...(scenes.get(sceneId)?.get(id) ?? [])].sort();
  return {
    a: { id: a.id, name: a.name },
    b: { id: b.id, name: b.name },
    scenes: shared
      .map((sceneId) => story.byId.get(sceneId))
      .filter((scene) => scene !== undefined)
      .sort((x, y) => x.place.order - y.place.order)
      .map((scene) => ({
        sceneId: scene.sceneId,
        place: scene.place,
        label: scene.label.label,
        how: { a: how(scene.sceneId, aId), b: how(scene.sceneId, bId) },
        excerpts: byScene.get(scene.sceneId) ?? [],
      })),
  };
}
