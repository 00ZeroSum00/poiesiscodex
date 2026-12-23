import { describe, expect, it } from "vitest";
import {
  NO_GRAPH_FILTERS,
  NO_KIND,
  adjacency,
  filterGraph,
  layoutGraph,
  neighbourToward,
  relationKinds,
  relationLabel,
  type GraphDto,
  type GraphEdgeDto,
  type GraphNodeDto,
} from "@/shared/graph/graph.ts";

// Knowledge graph (P14-07, EXN-005): one filtered set feeds the graph and the list, and the
// layout is deterministic.

const node = (id: string, name: string, extra: Partial<GraphNodeDto> = {}): GraphNodeDto => ({
  id,
  name,
  type: "character",
  color: null,
  scope: "novel",
  tagIds: [],
  ...extra,
});

const edge = (
  id: string,
  sourceId: string,
  targetId: string,
  extra: Partial<GraphEdgeDto> = {},
): GraphEdgeDto => ({
  id,
  sourceId,
  targetId,
  kind: "",
  directional: true,
  family: "none",
  sourceWord: "neutral",
  targetWord: "neutral",
  ...extra,
});

const GRAPH: GraphDto = {
  pendingScenes: 0,
  places: [],
  together: [],
  nodes: [
    node("n1", "Ada", { tagIds: ["t1"] }),
    node("n2", "Ben"),
    node("n3", "Harbour", { type: "location", tagIds: ["t1"] }),
    node("n4", "Cal"),
    node("n5", "Lonely"),
  ],
  edges: [
    edge("e1", "n1", "n2", { family: "parent_biological" }),
    edge("e2", "n2", "n3", { kind: "lives in" }),
    edge("e3", "n1", "n4", { kind: " rival of ", directional: false }),
    edge("e4", "n4", "n3"),
  ],
  tags: [{ id: "t1", name: "Coast" }],
};

/** Every relation, as the list shows it, as "Entry | wording | Other". */
function listed(graph: GraphDto, filters = NO_GRAPH_FILTERS): string[] {
  const view = filterGraph(graph, filters);
  const lines: string[] = [];
  for (const [id, items] of adjacency(view)) {
    const name = view.nodes.find((n) => n.id === id)?.name ?? "?";
    for (const item of items) lines.push(`${name} | ${item.label} | ${item.other.name}`);
  }
  return lines;
}

describe("filters", () => {
  it("show every relation and hide entries without one by default", () => {
    const view = filterGraph(GRAPH, NO_GRAPH_FILTERS);
    expect(view.nodes.map((n) => n.name)).toEqual(["Ada", "Ben", "Cal", "Harbour"]);
    expect(view.edges.map((e) => e.id)).toEqual(["e1", "e2", "e3", "e4"]);
    expect(
      filterGraph(GRAPH, { ...NO_GRAPH_FILTERS, unlinked: true }).nodes.map((n) => n.name),
    ).toContain("Lonely");
  });

  it("by type and tag keep only relations whose two ends are shown", () => {
    const characters = filterGraph(GRAPH, { ...NO_GRAPH_FILTERS, type: "character" });
    expect(characters.edges.map((e) => e.id)).toEqual(["e1", "e3"]);
    const coast = filterGraph(GRAPH, { ...NO_GRAPH_FILTERS, tagId: "t1", unlinked: true });
    expect(coast.nodes.map((n) => n.name)).toEqual(["Ada", "Harbour"]);
    expect(coast.edges).toEqual([]);
  });

  it("by relation kind (trimmed, or none) and by family", () => {
    expect(relationKinds(GRAPH)).toEqual(["lives in", "rival of", NO_KIND]);
    const rival = filterGraph(GRAPH, { ...NO_GRAPH_FILTERS, kind: "rival of" });
    expect(rival.edges.map((e) => e.id)).toEqual(["e3"]);
    expect(rival.nodes.map((n) => n.name)).toEqual(["Ada", "Cal"]);
    const none = filterGraph(GRAPH, { ...NO_GRAPH_FILTERS, kind: NO_KIND });
    expect(none.edges.map((e) => e.id)).toEqual(["e1", "e4"]);
    const family = filterGraph(GRAPH, { ...NO_GRAPH_FILTERS, family: "family" });
    expect(family.edges.map((e) => e.id)).toEqual(["e1"]);
    const other = filterGraph(GRAPH, { ...NO_GRAPH_FILTERS, family: "other" });
    expect(other.edges.map((e) => e.id)).toEqual(["e2", "e3", "e4"]);
  });

  it("never invent a relation: edges come only from the data", () => {
    const view = filterGraph(GRAPH, NO_GRAPH_FILTERS);
    const known = new Set(GRAPH.edges.map((e) => e.id));
    for (const e of view.edges) expect(known.has(e.id)).toBe(true);
  });
});

describe("graph and list agree", () => {
  it("each shown relation is listed once from each end, worded from that end", () => {
    expect(listed(GRAPH)).toEqual([
      "Ada | Parent of | Ben",
      "Ada | rival of | Cal",
      "Ben | Child of | Ada",
      "Ben | lives in | Harbour",
      "Cal | rival of | Ada",
      "Cal | Related to | Harbour",
      "Harbour | lives in (from) | Ben",
      "Harbour | Related to (from) | Cal",
    ]);
  });

  it("for every combination of filters", () => {
    const types = ["", "character", "location"] as const;
    const tags = ["", "t1"];
    const kinds = ["", "lives in", NO_KIND];
    const families = ["all", "family", "other"] as const;
    for (const type of types)
      for (const tagId of tags)
        for (const kind of kinds)
          for (const family of families)
            for (const unlinked of [false, true]) {
              const view = filterGraph(GRAPH, {
                ...NO_GRAPH_FILTERS,
                type,
                tagId,
                kind,
                family,
                unlinked,
              });
              const list = adjacency(view);
              // The list has exactly the shown entries, and each edge twice (once per end).
              expect([...list.keys()].sort()).toEqual(view.nodes.map((n) => n.id).sort());
              const mentions = [...list.values()].flat().map((a) => a.edge.id);
              expect(mentions.sort()).toEqual(view.edges.flatMap((e) => [e.id, e.id]).sort());
              const shown = new Set(view.nodes.map((n) => n.id));
              for (const e of view.edges) {
                expect(shown.has(e.sourceId) && shown.has(e.targetId)).toBe(true);
              }
            }
  });

  it("words family links from each side", () => {
    const partner = edge("p", "n1", "n2", { family: "partner", directional: false, kind: "wed" });
    expect(relationLabel(partner, "n1")).toBe("Partner of · wed");
    expect(relationLabel(partner, "n2")).toBe("Partner of · wed");
    const adoptive = edge("a", "n1", "n2", { family: "parent_other" });
    expect(relationLabel(adoptive, "n2")).toBe("Child of (adoptive or other)");
  });
});

describe("layout", () => {
  const ids = GRAPH.nodes.map((n) => n.id);

  it("is the same whatever order the data arrives in", () => {
    const a = layoutGraph(ids, GRAPH.edges);
    const b = layoutGraph([...ids].reverse(), [...GRAPH.edges].reverse());
    expect([...b.positions.entries()].sort()).toEqual([...a.positions.entries()].sort());
    expect(b.width).toBe(a.width);
    expect(b.height).toBe(a.height);
  });

  it("is the same on every run (no randomness)", () => {
    const first = layoutGraph(ids, GRAPH.edges);
    for (let i = 0; i < 3; i++) expect(layoutGraph(ids, GRAPH.edges)).toEqual(first);
  });

  it("places every node inside the drawing, apart from the others", () => {
    const many = Array.from({ length: 60 }, (_, i) => `id${String(i).padStart(3, "0")}`);
    const links = many
      .slice(1)
      .map((id, i) => ({ sourceId: many[Math.floor(i / 3)] ?? "", targetId: id }));
    const { positions, width, height } = layoutGraph(many, links);
    expect(positions.size).toBe(60);
    const points = [...positions.values()];
    for (const p of points) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(0.5 - 1e-9);
      expect(p.y).toBeGreaterThanOrEqual(0.5 - 1e-9);
      expect(p.x).toBeLessThanOrEqual(width - 0.5 + 1e-9);
      expect(p.y).toBeLessThanOrEqual(height - 0.5 + 1e-9);
    }
    for (let i = 0; i < points.length; i++)
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i];
        const b = points[j];
        if (!a || !b) continue;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.3);
      }
  });

  it("keeps related entries near and separate groups apart", () => {
    const { positions } = layoutGraph(
      ["a", "b", "c", "d"],
      [
        { sourceId: "a", targetId: "b" },
        { sourceId: "c", targetId: "d" },
      ],
    );
    const p = (id: string) => positions.get(id) ?? { x: NaN, y: NaN };
    const ab = Math.hypot(p("a").x - p("b").x, p("a").y - p("b").y);
    expect(ab).toBeGreaterThan(0.5);
    expect(ab).toBeLessThan(2);
    // The second pair sits in its own box beside the first.
    expect(Math.min(p("c").x, p("d").x)).toBeGreaterThan(Math.max(p("a").x, p("b").x));
  });

  it("handles an empty graph and a lone entry", () => {
    expect(layoutGraph([], []).positions.size).toBe(0);
    const one = layoutGraph(["x"], []);
    expect(one.positions.get("x")).toEqual({ x: 0.5, y: 0.5 });
    expect(one.width).toBe(1);
  });
});

describe("keyboard moves along relations", () => {
  const positions = new Map([
    ["c", { x: 1, y: 1 }],
    ["e", { x: 2, y: 1.2 }],
    ["w", { x: 0, y: 1 }],
    ["s", { x: 1, y: 2 }],
    ["far", { x: 5, y: 1 }],
  ]);

  it("goes to the nearest related entry in that direction", () => {
    expect(neighbourToward("c", ["e", "w", "s", "far"], positions, "right")).toBe("e");
    expect(neighbourToward("c", ["e", "w", "s"], positions, "left")).toBe("w");
    expect(neighbourToward("c", ["e", "w", "s"], positions, "down")).toBe("s");
  });

  it("goes nowhere when no relation leads that way, and never to an unrelated entry", () => {
    expect(neighbourToward("c", ["e", "w", "s"], positions, "up")).toBeNull();
    expect(neighbourToward("c", ["w"], positions, "right")).toBeNull();
  });
});
