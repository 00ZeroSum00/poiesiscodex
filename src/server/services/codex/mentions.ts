import "server-only";
import type { Db } from "@/server/db/client.ts";
import { enqueueJob } from "@/server/jobs/queue.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { novelContext } from "@/server/services/codex/common.ts";
import { loadEntry, ownerOf } from "@/server/services/codex/entries.ts";
import { matchRules } from "@/server/services/codex/mention-index.ts";
import { labelsFor, loadStory } from "@/server/services/codex/story.ts";
import type { MatchRule } from "@/shared/codex/mentions.ts";
import type {
  CodexType,
  EntryMentionsDto,
  MentionDto,
  MentionTimelineDto,
} from "@/shared/schemas/codex.ts";
import type { LabelColor } from "@/shared/schemas/structure.ts";

// Reading mentions (CDX-011): excerpts with a way back to the text, and the three counts
// kept apart — detected mentions, scenes where the entry appears, and manual references.

const MAX_LISTED = 500;
/** A source pending for longer than this is reported as stale (its job may have stalled). */
const STALE_MS = 5 * 60 * 1000;

export async function entryMentions(
  client: Db,
  actor: Actor,
  entryId: string,
  now = new Date(),
): Promise<EntryMentionsDto> {
  const { row: entry } = await loadEntry(client, actor, entryId, "library.read");
  const owner = ownerOf(entry);
  const story = await loadStory(client, owner);
  const inScope = owner.novelId
    ? { novelId: owner.novelId }
    : { OR: [{ seriesId: owner.seriesId }, { novelId: { in: story.novelIds } }] };

  const found = await client.mention.findMany({
    where: { AND: [inScope, { OR: [{ entryId }, { candidateEntryIds: { has: entryId } }] }] },
    orderBy: [{ sourceType: "asc" }, { sourceId: "asc" }, { start: "asc" }],
  });
  // Scene text and summaries in story order (P17-05, CDX-022), then musings and entries.
  const orderOf = (row: (typeof found)[number]) =>
    row.sceneId
      ? (story.byId.get(row.sceneId)?.place.order ?? Number.MAX_SAFE_INTEGER - 1)
      : Number.MAX_SAFE_INTEGER;
  const rows = found
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        orderOf(a.row) - orderOf(b.row) ||
        (a.row.sceneId && b.row.sceneId
          ? Number(a.row.sourceType === "summary") - Number(b.row.sourceType === "summary") ||
            a.row.start - b.row.start
          : 0) ||
        a.i - b.i,
    )
    .map(({ row }) => row);

  // Names for snippet and entry sources, and for candidate entries.
  const snippetIds = [
    ...new Set(rows.filter((r) => r.sourceType === "snippet").map((r) => r.sourceId)),
  ];
  const entryIds = new Set(rows.filter((r) => r.sourceType === "entry").map((r) => r.sourceId));
  for (const row of rows) for (const id of row.candidateEntryIds) entryIds.add(id);
  const [snippets, entries, sceneLabels] = await Promise.all([
    client.snippet.findMany({
      where: { id: { in: snippetIds } },
      select: { id: true, title: true },
    }),
    client.codexEntry.findMany({
      where: { id: { in: [...entryIds] } },
      select: { id: true, name: true },
    }),
    labelsFor(
      client,
      story,
      rows.flatMap((r) => (r.sceneId ? [r.sceneId] : [])),
    ),
  ]);
  const snippetTitle = new Map(snippets.map((s) => [s.id, s.title]));
  const entryName = new Map(entries.map((e) => [e.id, e.name]));

  const occurrence = new Map<string, number>();
  const mentions: MentionDto[] = [];
  let candidates = 0;
  const scenes = new Set<string>();
  const perScene = new Map<string, number>();
  for (const row of rows) {
    const candidate = row.entryId !== entryId;
    let label: string;
    if (row.sourceType === "scene" || row.sourceType === "summary") {
      const scene = sceneLabels.get(row.sceneId ?? "");
      label = `${scene?.label ?? "Scene"}${row.sourceType === "summary" ? " (summary)" : ""}`;
    } else if (row.sourceType === "snippet") {
      label = `Musing: ${snippetTitle.get(row.sourceId) ?? "Untitled"}`;
    } else {
      label = `Entry: ${entryName.get(row.sourceId) ?? "Untitled"}`;
    }
    const key = `${row.sourceType}:${row.sourceId}`;
    const n = occurrence.get(key) ?? 0;
    if (!candidate) occurrence.set(key, n + 1);
    if (candidate) candidates++;
    else if (row.sceneId) {
      scenes.add(row.sceneId);
      perScene.set(row.sceneId, (perScene.get(row.sceneId) ?? 0) + 1);
    }
    if (mentions.length < MAX_LISTED) {
      mentions.push({
        sourceType: row.sourceType,
        sourceId: row.sourceId,
        sceneId: row.sceneId,
        novelId: row.novelId,
        label,
        place: row.sceneId ? (story.byId.get(row.sceneId)?.place ?? null) : null,
        excerpt: row.excerpt,
        occurrence: n,
        candidate,
        candidates: candidate
          ? row.candidateEntryIds.map((id) => ({ id, name: entryName.get(id) ?? "Untitled" }))
          : [],
      });
    }
  }

  const references = await client.sceneReference.findMany({
    where: { entryId, novelId: { in: story.novelIds } },
    select: { sceneId: true },
  });
  const referenced = new Set(references.map((r) => r.sceneId));
  const timeline: MentionTimelineDto[] = story.scenes
    .filter((scene) => !scene.archived)
    .map((scene) => ({
      sceneId: scene.sceneId,
      label: scene.label.label,
      mentions: perScene.get(scene.sceneId) ?? 0,
      referenced: referenced.has(scene.sceneId),
    }));

  const sourceScope = owner.novelId
    ? { novelId: owner.novelId }
    : { OR: [{ seriesId: owner.seriesId }, { novelId: { in: story.novelIds } }] };
  const [pending, failed, stale] = await Promise.all([
    client.mentionSource.count({ where: { AND: [sourceScope, { state: "pending" }] } }),
    client.mentionSource.count({ where: { AND: [sourceScope, { state: "failed" }] } }),
    client.mentionSource.count({
      where: {
        AND: [
          sourceScope,
          { state: "pending", updatedAt: { lt: new Date(now.getTime() - STALE_MS) } },
        ],
      },
    }),
  ]);

  return {
    index: { pending, failed, stale },
    counts: {
      mentions: rows.length - candidates,
      scenes: scenes.size,
      references: referenced.size,
      candidates,
    },
    mentions,
    timeline,
  };
}

/** Re-runs mention indexing for a novel and its series (the Refresh action, CDX-010). */
export async function refreshMentions(
  client: Db,
  actor: Actor,
  novelId: string,
  now = new Date(),
): Promise<void> {
  const novel = await novelContext(client, actor, novelId, "library.write");
  const nonce = String(now.getTime());
  await enqueueJob(client, {
    type: "mentions.reindex_scope",
    workspaceId: novel.workspaceId,
    scope: { novelId: novel.id, nonce },
    idempotencyKey: `mentions.reindex:novel:${novel.id}:refresh:${nonce}`,
  });
  if (novel.seriesId) {
    await enqueueJob(client, {
      type: "mentions.reindex_scope",
      workspaceId: novel.workspaceId,
      scope: { seriesId: novel.seriesId, nonce },
      idempotencyKey: `mentions.reindex:series:${novel.seriesId}:refresh:${nonce}`,
    });
  }
}

export interface EditorRulesDto {
  rules: MatchRule[];
  entries: Record<string, { name: string; type: CodexType; color: LabelColor | null }>;
}

/** What the editor highlights in a novel's prose: the same rules the indexer uses. */
export async function editorMatchRules(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<EditorRulesDto> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const rules = await matchRules(client, { novelId: novel.id, seriesId: null }, "scene");
  const rows = await client.codexEntry.findMany({
    where: { id: { in: rules.map((r) => r.entryId) } },
    select: { id: true, name: true, type: true, color: true },
  });
  return {
    rules,
    entries: Object.fromEntries(
      rows.map((r) => [r.id, { name: r.name, type: r.type, color: r.color }]),
    ),
  };
}
