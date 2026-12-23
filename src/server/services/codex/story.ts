import "server-only";
import type { Db, Tx } from "@/server/db/client.ts";
import type { OwnerScope } from "@/server/services/codex/common.ts";
import { compareStory, type AnchorState, type StoryPosition } from "@/shared/codex/story-state.ts";
import type { SceneLabelDto, ScenePlaceDto } from "@/shared/schemas/codex.ts";
import { bookLabel } from "@/shared/schemas/library.ts";

// Story order across the books an entry can see (ADR-063, LIB-011): a novel entry sees
// its novel; a series entry sees the series' books in reading order.

export interface StoryScene {
  sceneId: string;
  novelId: string;
  position: StoryPosition;
  label: SceneLabelDto;
  /** Book, act, chapter and scene as the author sees them (P17-05). */
  place: ScenePlaceDto;
  /** The scene, its chapter, act or novel is archived. */
  archived: boolean;
}

export interface Story {
  novelIds: string[];
  /** All scenes of those books in story order, archived ones included. */
  scenes: StoryScene[];
  byId: Map<string, StoryScene>;
}

interface Row {
  sceneId: string;
  sceneTitle: string;
  sceneRank: string;
  sceneArchived: boolean;
  chapterId: string;
  chapterTitle: string;
  chapterRank: string;
  chapterArchived: boolean;
  actId: string;
  actTitle: string;
  actRank: string;
  actArchived: boolean;
  novelId: string;
  novelTitle: string;
  seriesRank: string | null;
  novelArchived: boolean;
}

/** The books in a scope, in reading order (trashed books are left out). */
export async function scopeNovels(
  client: Db | Tx,
  owner: OwnerScope,
): Promise<{ id: string; title: string; seriesRank: string | null; seriesNumber: unknown }[]> {
  if (owner.novelId) {
    const novel = await client.novel.findUnique({
      where: { id: owner.novelId },
      select: { id: true, title: true, seriesRank: true, seriesNumber: true, deletedAt: true },
    });
    return novel && !novel.deletedAt ? [novel] : [];
  }
  if (!owner.seriesId) return [];
  return client.novel.findMany({
    where: { seriesId: owner.seriesId, deletedAt: null },
    select: { id: true, title: true, seriesRank: true, seriesNumber: true },
    orderBy: { seriesRank: "asc" },
  });
}

export async function loadStory(client: Db | Tx, owner: OwnerScope): Promise<Story> {
  const novels = await scopeNovels(client, owner);
  const novelIds = novels.map((novel) => novel.id);
  if (novelIds.length === 0) return { novelIds, scenes: [], byId: new Map() };
  const rows = await client.$queryRaw<Row[]>`
    SELECT s.id AS "sceneId", s.title AS "sceneTitle", s.rank AS "sceneRank",
           s."archivedAt" IS NOT NULL AS "sceneArchived",
           c.id AS "chapterId", c.title AS "chapterTitle", c.rank AS "chapterRank",
           c."archivedAt" IS NOT NULL AS "chapterArchived",
           a.id AS "actId", a.title AS "actTitle", a.rank AS "actRank",
           a."archivedAt" IS NOT NULL AS "actArchived",
           n.id AS "novelId", n.title AS "novelTitle", n."seriesRank" AS "seriesRank",
           n."archivedAt" IS NOT NULL AS "novelArchived"
    FROM "Scene" s
    JOIN "Chapter" c ON c.id = s."chapterId"
    JOIN "Act" a ON a.id = c."actId"
    JOIN "Novel" n ON n.id = s."novelId"
    WHERE s."novelId" = ANY(${novelIds}::uuid[])`;
  const multiBook = novelIds.length > 1;
  // Numbers as the author sees them: chapters and scenes counted in order per book.
  const scenes = rows
    .map((row) => ({
      row,
      position: {
        book: owner.seriesId ? (row.seriesRank ?? "") : "",
        act: row.actRank,
        chapter: row.chapterRank,
        scene: row.sceneRank,
      },
    }))
    .sort((a, b) => compareStory(a.position, b.position));
  const chapterNumbers = new Map<string, number>();
  const sceneNumbers = new Map<string, number>();
  const perBookChapters = new Map<string, number>();
  const actNumbers = new Map<string, number>();
  const perBookActs = new Map<string, number>();
  for (const { row } of scenes) {
    if (!chapterNumbers.has(row.chapterId)) {
      const next = (perBookChapters.get(row.novelId) ?? 0) + 1;
      perBookChapters.set(row.novelId, next);
      chapterNumbers.set(row.chapterId, next);
    }
    if (!actNumbers.has(row.actId)) {
      const next = (perBookActs.get(row.novelId) ?? 0) + 1;
      perBookActs.set(row.novelId, next);
      actNumbers.set(row.actId, next);
    }
  }
  // “Book 2 · Kindling” (or the author's own number, ADR-137), only when there are several.
  const bookLabels = new Map(
    novels.map((novel, i) => [
      novel.id,
      `${bookLabel({
        number: novel.seriesNumber === null ? null : Number(novel.seriesNumber),
        position: i + 1,
        total: novels.length,
      }).replace(/ of \d+$/, "")} · ${novel.title}`,
    ]),
  );
  const result: StoryScene[] = scenes.map(({ row, position }, order) => {
    const n = (sceneNumbers.get(row.chapterId) ?? 0) + 1;
    sceneNumbers.set(row.chapterId, n);
    const chapter = row.chapterTitle || `Chapter ${String(chapterNumbers.get(row.chapterId) ?? 0)}`;
    const scene = row.sceneTitle || `Scene ${String(n)}`;
    const archived =
      row.sceneArchived || row.chapterArchived || row.actArchived || row.novelArchived;
    return {
      sceneId: row.sceneId,
      novelId: row.novelId,
      position,
      archived,
      place: {
        book: multiBook ? { id: row.novelId, label: bookLabels.get(row.novelId) ?? "" } : null,
        act: {
          id: row.actId,
          label: row.actTitle || `Act ${String(actNumbers.get(row.actId) ?? 0)}`,
        },
        chapter: { id: row.chapterId, label: chapter },
        scene: { id: row.sceneId, label: scene },
        order,
        archived,
      },
      label: {
        sceneId: row.sceneId,
        novelId: row.novelId,
        label: [multiBook ? row.novelTitle : null, chapter, scene].filter(Boolean).join(" · "),
        archived,
      },
    };
  });
  return { novelIds, scenes: result, byId: new Map(result.map((s) => [s.sceneId, s])) };
}

/** How each anchor scene stands from the entry's scope (ADR-063). */
export async function anchorStates(
  client: Db | Tx,
  story: Story,
  sceneIds: string[],
): Promise<Map<string, AnchorState>> {
  const states = new Map<string, AnchorState>();
  const outside: string[] = [];
  for (const id of new Set(sceneIds)) {
    const scene = story.byId.get(id);
    if (!scene) outside.push(id);
    else if (scene.archived) states.set(id, { ok: false, reason: "anchor_archived" });
    else states.set(id, { ok: true, position: scene.position });
  }
  if (outside.length > 0) {
    const existing = await client.scene.findMany({
      where: { id: { in: outside } },
      select: { id: true },
    });
    const found = new Set(existing.map((scene) => scene.id));
    for (const id of outside) {
      states.set(id, {
        ok: false,
        reason: found.has(id) ? "anchor_out_of_scope" : "anchor_missing",
      });
    }
  }
  return states;
}

/** Labels for scenes that may be outside the story (e.g. after a scope change). */
export async function labelsFor(
  client: Db | Tx,
  story: Story,
  sceneIds: string[],
): Promise<Map<string, SceneLabelDto>> {
  const labels = new Map<string, SceneLabelDto>();
  const missing: string[] = [];
  for (const id of new Set(sceneIds)) {
    const scene = story.byId.get(id);
    if (scene) labels.set(id, scene.label);
    else missing.push(id);
  }
  if (missing.length > 0) {
    const rows = await client.scene.findMany({
      where: { id: { in: missing } },
      select: { id: true, title: true, novelId: true, novel: { select: { title: true } } },
    });
    for (const row of rows) {
      labels.set(row.id, {
        sceneId: row.id,
        novelId: row.novelId,
        label: `${row.novel.title} · ${row.title || "Untitled scene"}`,
        archived: false,
      });
    }
  }
  return labels;
}
