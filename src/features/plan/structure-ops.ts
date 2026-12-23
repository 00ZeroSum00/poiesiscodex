import type {
  ActDto,
  ChapterDto,
  NodeKind,
  SceneDto,
  SceneStatus,
  StructureDto,
} from "@/shared/schemas/structure.ts";

// Pure helpers over the structure document, shared by Grid and Outline (PLN-019). They
// compute positions, numbering, keyboard move targets, filters and the optimistic result
// of a move; the server stays the authority and the client reloads on any conflict.

export type AnyNode = ActDto | ChapterDto | SceneDto;

export interface Located {
  kind: NodeKind;
  node: AnyNode;
  /** Novel id for acts, act id for chapters, chapter id for scenes. */
  parentId: string;
  index: number;
  siblings: readonly AnyNode[];
}

export function allChapters(s: StructureDto): ChapterDto[] {
  return s.acts.flatMap((act) => act.chapters);
}

export function allScenes(s: StructureDto): SceneDto[] {
  return s.acts.flatMap((act) => act.chapters.flatMap((chapter) => chapter.scenes));
}

export function locate(s: StructureDto, kind: NodeKind, id: string): Located | null {
  if (kind === "act") {
    const index = s.acts.findIndex((act) => act.id === id);
    const node = s.acts[index];
    return node ? { kind, node, parentId: s.novelId, index, siblings: s.acts } : null;
  }
  for (const act of s.acts) {
    if (kind === "chapter") {
      const index = act.chapters.findIndex((chapter) => chapter.id === id);
      const node = act.chapters[index];
      if (node) return { kind, node, parentId: act.id, index, siblings: act.chapters };
      continue;
    }
    for (const chapter of act.chapters) {
      const index = chapter.scenes.findIndex((scene) => scene.id === id);
      const node = chapter.scenes[index];
      if (node) return { kind, node, parentId: chapter.id, index, siblings: chapter.scenes };
    }
  }
  return null;
}

/** 1-based numbers in story order, used when an act or chapter has no title. */
export function numbering(s: StructureDto): {
  acts: Map<string, number>;
  chapters: Map<string, number>;
} {
  const acts = new Map<string, number>();
  const chapters = new Map<string, number>();
  let chapterNo = 0;
  s.acts.forEach((act, i) => {
    acts.set(act.id, i + 1);
    for (const chapter of act.chapters) chapters.set(chapter.id, ++chapterNo);
  });
  return { acts, chapters };
}

export function actName(act: Pick<ActDto, "id" | "title">, numbers: Map<string, number>): string {
  return act.title || `Act ${String(numbers.get(act.id) ?? "")}`.trim();
}

export function chapterName(
  chapter: Pick<ChapterDto, "id" | "title">,
  numbers: Map<string, number>,
): string {
  return chapter.title || `Chapter ${String(numbers.get(chapter.id) ?? "")}`.trim();
}

export function sceneName(scene: Pick<SceneDto, "title">): string {
  return scene.title || "Untitled scene";
}

export interface MoveTarget {
  parentId: string;
  afterId: string | null;
}

/**
 * Where "Move up" / "Move down" takes a node. Within its parent it swaps with the
 * neighbour; at the edge a chapter or scene crosses into the previous or next parent
 * (end of the previous one, start of the next one). Null when it cannot go further.
 */
export function stepTarget(
  s: StructureDto,
  kind: NodeKind,
  id: string,
  direction: -1 | 1,
): MoveTarget | null {
  const at = locate(s, kind, id);
  if (!at) return null;
  const others = at.siblings.filter((node) => node.id !== id);
  if (direction === -1 && at.index > 0) {
    // Swap with the previous sibling: go after the one before it (or first).
    return {
      parentId: at.parentId,
      afterId: at.index === 1 ? null : (others[at.index - 2]?.id ?? null),
    };
  }
  if (direction === 1 && at.index < at.siblings.length - 1) {
    // Swap with the next sibling: go after it.
    return { parentId: at.parentId, afterId: others[at.index]?.id ?? null };
  }
  if (kind === "act") return null;
  // Cross into the neighbouring parent.
  const parents: { id: string; children: readonly AnyNode[] }[] =
    kind === "chapter"
      ? s.acts.map((act) => ({ id: act.id, children: act.chapters }))
      : allChapters(s).map((chapter) => ({ id: chapter.id, children: chapter.scenes }));
  const parentIndex = parents.findIndex((parent) => parent.id === at.parentId);
  const neighbour = parents[parentIndex + direction];
  if (!neighbour) return null;
  if (direction === -1) {
    const last = neighbour.children[neighbour.children.length - 1];
    return { parentId: neighbour.id, afterId: last?.id ?? null };
  }
  return { parentId: neighbour.id, afterId: null };
}

function insertAfter<T extends { id: string }>(
  list: readonly T[],
  item: T,
  afterId: string | null,
): T[] {
  const without = list.filter((entry) => entry.id !== item.id);
  const index = afterId === null ? 0 : without.findIndex((entry) => entry.id === afterId) + 1;
  if (afterId !== null && index === 0) return [...without, item];
  return [...without.slice(0, index), item, ...without.slice(index)];
}

/** The structure after a move, as the server will order it (optimistic update). */
export function applyMove(
  s: StructureDto,
  kind: NodeKind,
  id: string,
  target: MoveTarget,
): StructureDto {
  const at = locate(s, kind, id);
  if (!at) return s;
  if (kind === "act") {
    return { ...s, acts: insertAfter(s.acts, at.node as ActDto, target.afterId) };
  }
  if (kind === "chapter") {
    const chapter = { ...(at.node as ChapterDto), actId: target.parentId };
    return {
      ...s,
      acts: s.acts.map((act) => {
        const chapters = act.chapters.filter((entry) => entry.id !== id);
        return act.id === target.parentId
          ? { ...act, chapters: insertAfter(chapters, chapter, target.afterId) }
          : { ...act, chapters };
      }),
    };
  }
  const scene = { ...(at.node as SceneDto), chapterId: target.parentId };
  return {
    ...s,
    acts: s.acts.map((act) => ({
      ...act,
      chapters: act.chapters.map((chapter) => {
        const scenes = chapter.scenes.filter((entry) => entry.id !== id);
        return chapter.id === target.parentId
          ? { ...chapter, scenes: insertAfter(scenes, scene, target.afterId) }
          : { ...chapter, scenes };
      }),
    })),
  };
}

/** Replaces one node's fields (after an edit or a move's new version). */
export function patchNode(
  s: StructureDto,
  kind: NodeKind,
  id: string,
  patch: Partial<AnyNode>,
): StructureDto {
  if (kind === "act") {
    return {
      ...s,
      acts: s.acts.map((act) => (act.id === id ? { ...act, ...patch } : act)),
    };
  }
  return {
    ...s,
    acts: s.acts.map((act) => ({
      ...act,
      chapters: act.chapters.map((chapter) => {
        if (kind === "chapter") return chapter.id === id ? { ...chapter, ...patch } : chapter;
        return {
          ...chapter,
          scenes: chapter.scenes.map((scene) => (scene.id === id ? { ...scene, ...patch } : scene)),
        };
      }),
    })),
  };
}

/** "Chapter 3, position 2 of 4" style description for screen-reader announcements. */
export function describePosition(s: StructureDto, kind: NodeKind, id: string): string {
  const at = locate(s, kind, id);
  if (!at) return "";
  const numbers = numbering(s);
  const place = `position ${String(at.index + 1)} of ${String(at.siblings.length)}`;
  if (kind === "act") return place;
  if (kind === "chapter") {
    const act = s.acts.find((entry) => entry.id === at.parentId);
    return act ? `${actName(act, numbers.acts)}, ${place}` : place;
  }
  const chapter = allChapters(s).find((entry) => entry.id === at.parentId);
  return chapter ? `${chapterName(chapter, numbers.chapters)}, ${place}` : place;
}

export interface PlanFilter {
  query: string;
  labelId: string | null;
  status: SceneStatus | null;
}

export const NO_FILTER: PlanFilter = { query: "", labelId: null, status: null };

export function isFiltering(filter: PlanFilter): boolean {
  return filter.query.trim() !== "" || filter.labelId !== null || filter.status !== null;
}

function matchesText(text: string, query: string): boolean {
  return text.toLocaleLowerCase().includes(query);
}

/**
 * Scenes that match the search (title, subtitle, summary, POV), label and status. Acts and
 * chapters stay when their own title or summary matches the search (with all their scenes)
 * or when they contain a matching scene.
 */
export function filterStructure(s: StructureDto, filter: PlanFilter): StructureDto {
  if (!isFiltering(filter)) return s;
  const query = filter.query.trim().toLocaleLowerCase();
  const sceneMatches = (scene: SceneDto) =>
    (filter.labelId === null || scene.labelIds.includes(filter.labelId)) &&
    (filter.status === null || scene.status === filter.status) &&
    (query === "" ||
      [scene.title, scene.subtitle, scene.summary, scene.povCharacter].some((text) =>
        matchesText(text, query),
      ));
  const containerMatches = (node: { title: string; summary: string }) =>
    query !== "" &&
    filter.labelId === null &&
    filter.status === null &&
    (matchesText(node.title, query) || matchesText(node.summary, query));
  const acts = s.acts.flatMap((act) => {
    if (containerMatches(act)) return [act];
    const chapters = act.chapters.flatMap((chapter) => {
      if (containerMatches(chapter)) return [chapter];
      const scenes = chapter.scenes.filter(sceneMatches);
      return scenes.length > 0 ? [{ ...chapter, scenes }] : [];
    });
    return chapters.length > 0 ? [{ ...act, chapters }] : [];
  });
  return { ...s, acts };
}

export function counts(s: StructureDto): { acts: number; chapters: number; scenes: number } {
  return { acts: s.acts.length, chapters: allChapters(s).length, scenes: allScenes(s).length };
}

export type DropEdge = "before" | "after";

/**
 * Where a dragged node lands when dropped on a sibling's edge. Returns null when dropped
 * onto itself or a different kind.
 */
export function dropOnNode(
  s: StructureDto,
  kind: NodeKind,
  sourceId: string,
  targetId: string,
  edge: DropEdge,
): MoveTarget | null {
  if (sourceId === targetId) return null;
  const target = locate(s, kind, targetId);
  if (!target) return null;
  const others = target.siblings.filter((node) => node.id !== sourceId);
  const index = others.findIndex((node) => node.id === targetId);
  if (edge === "after") return { parentId: target.parentId, afterId: targetId };
  return {
    parentId: target.parentId,
    afterId: index <= 0 ? null : (others[index - 1]?.id ?? null),
  };
}

/** Dropping a node onto a container (chapter for scenes, act for chapters): append. */
export function dropIntoParent(
  s: StructureDto,
  kind: "chapter" | "scene",
  sourceId: string,
  parentId: string,
): MoveTarget {
  const children: readonly AnyNode[] =
    kind === "scene"
      ? (allChapters(s).find((chapter) => chapter.id === parentId)?.scenes ?? [])
      : (s.acts.find((act) => act.id === parentId)?.chapters ?? []);
  const others = children.filter((node) => node.id !== sourceId);
  return { parentId, afterId: others[others.length - 1]?.id ?? null };
}
