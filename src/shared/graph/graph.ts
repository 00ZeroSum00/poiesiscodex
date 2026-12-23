import {
  CODEX_TYPE_LABEL,
  familyLabelFrom,
  type CodexType,
  type FamilyRole,
  type FamilyWord,
  type ScenePlaceDto,
} from "@/shared/schemas/codex.ts";
import type { LabelColor } from "@/shared/schemas/structure.ts";

// Knowledge graph (P14-07, ADR-130/131, EXN-005): the relations already entered in the Codex,
// drawn as a graph and listed as an adjacency list. Both views are built from one filtered
// set (`filterGraph`), so they always agree. Relations are never inferred; “appear together in
// scenes” links (P17-06, ADR-139) are a second kind of line, always drawn and worded apart.
// The starting layout is in-house and deterministic: the same entries and relations always give the
// same picture, whatever order they arrive in, in every browser (only +, −, ×, ÷ and √, which
// IEEE 754 rounds the same everywhere; no trigonometry and no randomness).

export interface GraphNodeDto {
  id: string;
  name: string;
  type: CodexType;
  color: LabelColor | null;
  /** Where the entry lives: this novel, or its series. */
  scope: "novel" | "series";
  tagIds: string[];
}

export interface GraphEdgeDto {
  id: string;
  sourceId: string;
  targetId: string;
  kind: string;
  directional: boolean;
  family: FamilyRole;
  /** The words chosen for each side of a family link (ADR-138). */
  sourceWord: FamilyWord;
  targetWord: FamilyWord;
}

/**
 * Two entries that appear in the same scenes (P17-05, ADR-139): `sourceId` < `targetId`,
 * `scenes` the number of non-archived scenes of the novel where both are present. Never a
 * relation, never stored.
 */
export interface GraphTogetherDto {
  sourceId: string;
  targetId: string;
  scenes: number;
}

/** The furthest an entry can be placed from the middle, in layout units. */
export const MAX_PLACE = 10_000;

/** Where the author put an entry in this novel's graph (P18-03, ADR-143). */
export interface GraphPlaceDto {
  entryId: string;
  x: number;
  y: number;
  version: number;
}

/** The scenes two entries share, in story order, for the graph's appear-together line. */
export interface TogetherScenesDto {
  a: { id: string; name: string };
  b: { id: string; name: string };
  scenes: {
    sceneId: string;
    place: ScenePlaceDto;
    label: string;
    /** How each is present: detected in the text, referenced by hand, point of view. */
    how: { a: ("mention" | "reference" | "pov")[]; b: ("mention" | "reference" | "pov")[] };
    /** Up to three excerpts of each, from the scene's text (see `splitExcerpt`). */
    excerpts: { entryId: string; excerpt: string }[];
  }[];
}

export interface GraphDto {
  nodes: GraphNodeDto[];
  edges: GraphEdgeDto[];
  /** Pairs of shown entries that appear in the same scenes, most shared first. */
  together: GraphTogetherDto[];
  /** Scenes saved moments ago whose names are still being looked up; `together` may change. */
  pendingScenes: number;
  /** Entries placed by hand and kept between visits; the others find their own place. */
  places: GraphPlaceDto[];
  /** The tags used by the entries above. */
  tags: { id: string; name: string }[];
}

// ----- Filters ---------------------------------------------------------------------------

/** The relation-kind filter value for relations whose kind was left empty. */
export const NO_KIND = "\u0000none";

export type FamilyFilter = "all" | "family" | "other";

/** Which lines are drawn (ADR-139): the author's relations, appear-together links, or both. */
export type LinkMode = "both" | "relations" | "together";

/** The most appear-together links shown at once, strongest first; the view says when it cut. */
export const MAX_TOGETHER = 2000;
/** The starting minimum is raised until at most this many links are shown. */
const COMFORTABLE_TOGETHER = 300;

export interface GraphFilters {
  /** Entry type; "" for every type. */
  type: CodexType | "";
  /** Tag id; "" for any tag. */
  tagId: string;
  /** Relation kind (trimmed); "" for every kind; NO_KIND for relations without one. */
  kind: string;
  family: FamilyFilter;
  /** Also show entries that have no link shown. */
  unlinked: boolean;
  links: LinkMode;
  /** The fewest shared scenes an appear-together link needs to be shown. */
  minScenes: number;
}

export const NO_GRAPH_FILTERS: GraphFilters = {
  type: "",
  tagId: "",
  kind: "",
  family: "all",
  unlinked: false,
  links: "both",
  minScenes: 1,
};

export interface GraphView {
  /** Entries shown, by name. */
  nodes: GraphNodeDto[];
  /** Relations shown: both ends shown and every relation filter passed. */
  edges: GraphEdgeDto[];
  /** Appear-together links shown: both ends shown, enough shared scenes, strongest first. */
  together: GraphTogetherDto[];
  /** How many links matched before the cut at MAX_TOGETHER. */
  togetherMatched: number;
}

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const byName = (a: GraphNodeDto, b: GraphNodeDto) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
  (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The relation kinds present, for the kind filter (NO_KIND last when some have none). */
export function relationKinds(graph: GraphDto): string[] {
  const kinds = new Set<string>();
  let empty = false;
  for (const edge of graph.edges) {
    const kind = edge.kind.trim();
    if (kind) kinds.add(kind);
    else empty = true;
  }
  const sorted = [...kinds].sort(
    (a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0),
  );
  return empty ? [...sorted, NO_KIND] : sorted;
}

/** The most scenes any two entries share (the top of the minimum-shared-scenes slider). */
export function mostShared(graph: Pick<GraphDto, "together">): number {
  return graph.together.reduce((max, pair) => Math.max(max, pair.scenes), 0);
}

/** The minimum to start with: the lowest that keeps the first picture readable. */
export function startingMinimum(graph: Pick<GraphDto, "together">): number {
  const most = mostShared(graph);
  for (let min = 1; min < most; min++)
    if (graph.together.filter((pair) => pair.scenes >= min).length <= COMFORTABLE_TOGETHER)
      return min;
  return Math.max(1, most);
}

/**
 * Whether appear-together links are drawn: they have no kind and are not family, so choosing
 * a relation kind or a family filter leaves only the relations that match.
 */
export function showsTogether(filters: GraphFilters): boolean {
  if (filters.links === "relations") return false;
  return filters.links === "together" || (filters.kind === "" && filters.family === "all");
}

/** The one filtered set both the graph and the list are drawn from. */
export function filterGraph(graph: GraphDto, filters: GraphFilters): GraphView {
  const candidates = graph.nodes.filter(
    (node) =>
      (filters.type === "" || node.type === filters.type) &&
      (filters.tagId === "" || node.tagIds.includes(filters.tagId)),
  );
  const ids = new Set(candidates.map((node) => node.id));
  const edges = graph.edges
    .filter((edge) => {
      if (filters.links === "together") return false;
      if (!ids.has(edge.sourceId) || !ids.has(edge.targetId)) return false;
      const kind = edge.kind.trim();
      if (filters.kind === NO_KIND ? kind !== "" : filters.kind !== "" && kind !== filters.kind)
        return false;
      if (filters.family === "family" && edge.family === "none") return false;
      if (filters.family === "other" && edge.family !== "none") return false;
      return true;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const matched = showsTogether(filters)
    ? graph.together
        .filter(
          (pair) =>
            pair.scenes >= filters.minScenes && ids.has(pair.sourceId) && ids.has(pair.targetId),
        )
        .sort(
          (a, b) =>
            b.scenes - a.scenes ||
            compareIds(a.sourceId, b.sourceId) ||
            compareIds(a.targetId, b.targetId),
        )
    : [];
  const together = matched.slice(0, MAX_TOGETHER);
  const linked = new Set<string>();
  for (const edge of [...edges, ...together]) {
    linked.add(edge.sourceId);
    linked.add(edge.targetId);
  }
  const nodes = candidates.filter((node) => filters.unlinked || linked.has(node.id)).sort(byName);
  return { nodes, edges, together, togetherMatched: matched.length };
}

// ----- Wording -----------------------------------------------------------------------------

/** A relation as seen from `fromId`, worded as in the entry's Relations tab. */
export function relationLabel(edge: GraphEdgeDto, fromId: string): string {
  const kind = edge.kind.trim();
  if (edge.family !== "none")
    return [familyLabelFrom(edge, edge.sourceId === fromId), kind].filter(Boolean).join(" · ");
  const reverse = edge.directional && edge.targetId === fromId;
  return `${kind || "Related to"}${reverse ? " (from)" : ""}`;
}

/** A relation as written on its source, for the label drawn on the line. */
export function edgeLabel(edge: GraphEdgeDto): string {
  return relationLabel(edge, edge.sourceId);
}

export interface AdjacentDto {
  edge: GraphEdgeDto;
  other: GraphNodeDto;
  /** The relation worded from this entry's side. */
  label: string;
}

/** Each shown entry's shown relations, by the other entry's name, then wording. */
export function adjacency(view: GraphView): Map<string, AdjacentDto[]> {
  const byId = new Map(view.nodes.map((node) => [node.id, node]));
  const out = new Map<string, AdjacentDto[]>(view.nodes.map((node) => [node.id, []]));
  for (const edge of view.edges) {
    const source = byId.get(edge.sourceId);
    const target = byId.get(edge.targetId);
    if (!source || !target) continue;
    out.get(source.id)?.push({ edge, other: target, label: relationLabel(edge, source.id) });
    if (target.id !== source.id)
      out.get(target.id)?.push({ edge, other: source, label: relationLabel(edge, target.id) });
  }
  for (const list of out.values())
    list.sort(
      (a, b) =>
        byName(a.other, b.other) ||
        (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) ||
        (a.edge.id < b.edge.id ? -1 : a.edge.id > b.edge.id ? 1 : 0),
    );
  return out;
}

export interface CompanionDto {
  other: GraphNodeDto;
  scenes: number;
}

/** Each shown entry's appear-together links: most shared scenes first, then by name. */
export function companions(view: GraphView): Map<string, CompanionDto[]> {
  const byId = new Map(view.nodes.map((node) => [node.id, node]));
  const out = new Map<string, CompanionDto[]>(view.nodes.map((node) => [node.id, []]));
  for (const pair of view.together) {
    const a = byId.get(pair.sourceId);
    const b = byId.get(pair.targetId);
    if (!a || !b) continue;
    out.get(a.id)?.push({ other: b, scenes: pair.scenes });
    out.get(b.id)?.push({ other: a, scenes: pair.scenes });
  }
  for (const list of out.values())
    list.sort((x, y) => y.scenes - x.scenes || byName(x.other, y.other));
  return out;
}

export const sceneCount = (n: number) => `${String(n)} ${n === 1 ? "scene" : "scenes"}`;

export function nodeDescription(node: GraphNodeDto, count: number): string {
  return `${node.name}, ${CODEX_TYPE_LABEL[node.type]}, ${String(count)} ${
    count === 1 ? "relation" : "relations"
  } shown`;
}

// ----- Layout ------------------------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}

export interface GraphLayout {
  /** Centre of each node, in layout units (the ideal edge length is 1). */
  positions: Map<string, Point>;
  /** Size of the drawing in layout units, with half a unit of margin on every side. */
  width: number;
  height: number;
}

// The golden angle, as constants so no engine's cos/sin is involved.
const GOLDEN_COS = -0.7373688780783197;
const GOLDEN_SIN = 0.6754902942615238;
const MARGIN = 0.5;
const GAP = 1;

/** Force-directed placement of one connected group (Fruchterman–Reingold, fixed steps). */
function placeComponent(ids: string[], pairs: [number, number][]): Point[] {
  const n = ids.length;
  const pos: Point[] = [];
  // Start on a sunflower spiral in id order.
  let dx = 1;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const r = 0.6 * Math.sqrt(i + 0.5);
    pos.push({ x: r * dx, y: r * dy });
    const nx = dx * GOLDEN_COS - dy * GOLDEN_SIN;
    dy = dx * GOLDEN_SIN + dy * GOLDEN_COS;
    dx = nx;
  }
  if (n < 2) return pos.map(() => ({ x: 0, y: 0 }));
  // A large group gets a rough start only, within a fixed amount of work (a long pause would
  // freeze the page); the live simulation finishes it (P17-06).
  const steps = n <= 60 ? 400 : Math.max(12, Math.min(250, Math.floor(10_000_000 / (n * n))));
  const start = 0.1 * Math.sqrt(n) + 0.5;
  const disp = pos.map(() => ({ x: 0, y: 0 }));
  for (let step = 0; step < steps; step++) {
    const heat = start * (1 - step / steps) + 0.01;
    for (const d of disp) {
      d.x = 0;
      d.y = 0;
    }
    for (let i = 0; i < n; i++) {
      const a = pos[i] as Point;
      for (let j = i + 1; j < n; j++) {
        const b = pos[j] as Point;
        let vx = a.x - b.x;
        let vy = a.y - b.y;
        let d2 = vx * vx + vy * vy;
        if (d2 < 1e-12) {
          // Same spot: part them along a fixed direction.
          vx = 1e-3 * (j - i);
          vy = 1e-3;
          d2 = vx * vx + vy * vy;
        }
        // Repulsion k²/d along the unit vector: v · k²/d².
        const f = 1 / d2;
        (disp[i] as Point).x += vx * f;
        (disp[i] as Point).y += vy * f;
        (disp[j] as Point).x -= vx * f;
        (disp[j] as Point).y -= vy * f;
      }
    }
    for (const [i, j] of pairs) {
      const a = pos[i] as Point;
      const b = pos[j] as Point;
      const vx = a.x - b.x;
      const vy = a.y - b.y;
      // Attraction d²/k along the unit vector: v · d.
      const d = Math.sqrt(vx * vx + vy * vy);
      (disp[i] as Point).x -= vx * d;
      (disp[i] as Point).y -= vy * d;
      (disp[j] as Point).x += vx * d;
      (disp[j] as Point).y += vy * d;
    }
    for (let i = 0; i < n; i++) {
      const p = pos[i] as Point;
      const d = disp[i] as Point;
      // A light pull to the middle keeps loosely joined groups compact.
      d.x -= p.x * 0.05;
      d.y -= p.y * 0.05;
      const len = Math.sqrt(d.x * d.x + d.y * d.y);
      if (len > 0) {
        const move = Math.min(len, heat) / len;
        p.x += d.x * move;
        p.y += d.y * move;
      }
    }
  }
  return pos;
}

/**
 * Lays out the given nodes and edges. Connected groups are placed separately and packed in
 * rows, largest first; entries without relations come last. The result depends only on the
 * set of ids and pairs, not on their order.
 */
export function layoutGraph(
  nodeIds: readonly string[],
  edges: readonly { sourceId: string; targetId: string }[],
): GraphLayout {
  const ids = [...new Set(nodeIds)].sort(compareIds);
  const index = new Map(ids.map((id, i) => [id, i]));
  // Union–find for connected groups.
  const parent = ids.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] as number;
    while (parent[i] !== root) {
      const next = parent[i] as number;
      parent[i] = root;
      i = next;
    }
    return root;
  };
  const pairKeys = new Set<string>();
  const pairs: [number, number][] = [];
  for (const edge of edges) {
    const a = index.get(edge.sourceId);
    const b = index.get(edge.targetId);
    if (a === undefined || b === undefined || a === b) continue;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${String(lo)}:${String(hi)}`;
    if (pairKeys.has(key)) continue;
    pairKeys.add(key);
    pairs.push([lo, hi]);
    const ra = find(lo);
    const rb = find(hi);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ids.length; i++) {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(i);
    else groups.set(root, [i]);
  }
  const ordered = [...groups.values()].sort(
    (a, b) => b.length - a.length || (a[0] as number) - (b[0] as number),
  );

  // Place each group, then pack the groups in rows (shelves).
  const boxes = ordered.map((members) => {
    const local = new Map(members.map((m, i) => [m, i]));
    const localPairs: [number, number][] = [];
    for (const [a, b] of pairs) {
      const la = local.get(a);
      const lb = local.get(b);
      if (la !== undefined && lb !== undefined) localPairs.push([la, lb]);
    }
    const points = placeComponent(
      members.map((m) => ids[m] as string),
      localPairs,
    );
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return {
      members,
      points: points.map((p) => ({ x: p.x - minX, y: p.y - minY })),
      width: maxX - minX,
      height: maxY - minY,
    };
  });
  const area = boxes.reduce((sum, b) => sum + (b.width + GAP) * (b.height + GAP), 0);
  const widest = boxes.reduce((max, b) => Math.max(max, b.width), 0);
  const rowWidth = Math.max(widest, Math.sqrt(area) * 1.4);
  const positions = new Map<string, Point>();
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let width = 0;
  for (const box of boxes) {
    if (x > 0 && x + box.width > rowWidth) {
      x = 0;
      y += rowHeight + GAP;
      rowHeight = 0;
    }
    box.members.forEach((m, i) => {
      const p = box.points[i] as Point;
      positions.set(ids[m] as string, { x: MARGIN + x + p.x, y: MARGIN + y + p.y });
    });
    width = Math.max(width, x + box.width);
    rowHeight = Math.max(rowHeight, box.height);
    x += box.width + GAP;
  }
  return {
    positions,
    width: width + 2 * MARGIN,
    height: (boxes.length ? y + rowHeight : 0) + 2 * MARGIN,
  };
}

// ----- Keyboard ----------------------------------------------------------------------------

export type Direction = "left" | "right" | "up" | "down";

const VECTOR: Record<Direction, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
};

/**
 * The related entry to move to from `fromId` with an arrow key: among the entries joined to
 * it, the nearest one within 60° of that direction (closer to the direction wins ties).
 * Null when no relation goes that way.
 */
export function neighbourToward(
  fromId: string,
  neighbourIds: readonly string[],
  positions: ReadonlyMap<string, Point>,
  direction: Direction,
): string | null {
  const from = positions.get(fromId);
  if (!from) return null;
  const want = VECTOR[direction];
  let best: { id: string; score: number } | null = null;
  for (const id of [...new Set(neighbourIds)].sort(compareIds)) {
    if (id === fromId) continue;
    const p = positions.get(id);
    if (!p) continue;
    const vx = p.x - from.x;
    const vy = p.y - from.y;
    const d = Math.sqrt(vx * vx + vy * vy);
    if (d === 0) continue;
    const cos = (vx * want.x + vy * want.y) / d;
    if (cos < 0.5) continue;
    const score = d * (2 - cos);
    if (!best || score < best.score) best = { id, score };
  }
  return best?.id ?? null;
}
