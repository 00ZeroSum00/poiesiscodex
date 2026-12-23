import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { togetherStyle } from "@/features/graph/graph-marks.tsx";
import {
  distanceToCurve,
  fitCamera,
  reveal,
  toScreen,
  toWorld,
  zoomAt,
  MAX_SCALE,
  MIN_SCALE,
} from "@/shared/graph/camera.ts";
import {
  MAX_TOGETHER,
  NO_GRAPH_FILTERS,
  companions,
  filterGraph,
  mostShared,
  showsTogether,
  startingMinimum,
  type GraphDto,
  type GraphFilters,
  type Point,
} from "@/shared/graph/graph.ts";
import { GraphSimulation, type SimulationLink } from "@/shared/graph/simulation.ts";
import { CODEX_TYPES } from "@/shared/schemas/codex.ts";
import { contrast, separation, type Vision } from "../support/colour-separation.ts";

// The interactive graph's logic (P17-06, EXN-014/015, ADR-139): two kinds of link, the motion,
// pan and zoom, and colours every reader can tell apart.

const at = (map: ReadonlyMap<string, Point>, id: string): Point => {
  const p = map.get(id);
  if (!p) throw new Error(`no position for ${id}`);
  return p;
};
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

const GRAPH: GraphDto = {
  pendingScenes: 0,
  places: [],
  nodes: ["ada", "ben", "cal", "dee"].map((id) => ({
    id,
    name: id,
    type: id === "dee" ? "location" : "character",
    color: null,
    scope: "novel",
    tagIds: [],
  })),
  edges: [
    {
      id: "e1",
      sourceId: "ada",
      targetId: "ben",
      kind: "rival of",
      directional: false,
      family: "none",
      sourceWord: "neutral",
      targetWord: "neutral",
    },
  ],
  together: [
    { sourceId: "ada", targetId: "dee", scenes: 3 },
    { sourceId: "ada", targetId: "cal", scenes: 1 },
  ],
  tags: [],
};
const view = (filters: Partial<GraphFilters> = {}) =>
  filterGraph(GRAPH, { ...NO_GRAPH_FILTERS, ...filters });
const names = (filters: Partial<GraphFilters>) => view(filters).nodes.map((n) => n.name);

describe("two kinds of link", () => {
  it("are switchable, and an entry is shown when a shown link reaches it", () => {
    expect(names({})).toEqual(["ada", "ben", "cal", "dee"]);
    expect(names({ links: "relations" })).toEqual(["ada", "ben"]);
    expect(names({ links: "together" })).toEqual(["ada", "cal", "dee"]);
    expect(view({ links: "together" }).edges).toEqual([]);
    expect(view({ links: "relations" }).together).toEqual([]);
  });

  it("need the minimum number of shared scenes and both ends shown", () => {
    expect(names({ links: "together", minScenes: 2 })).toEqual(["ada", "dee"]);
    expect(view({ type: "character" }).together.map((t) => t.targetId)).toEqual(["cal"]);
  });

  it("step aside when a relation kind or family is chosen", () => {
    expect(showsTogether({ ...NO_GRAPH_FILTERS, kind: "rival of" })).toBe(false);
    expect(names({ kind: "rival of" })).toEqual(["ada", "ben"]);
    expect(names({ family: "family" })).toEqual([]);
  });

  it("are listed from both ends, most shared first", () => {
    const list = companions(view());
    expect(list.get("ada")?.map((c) => [c.other.id, c.scenes])).toEqual([
      ["dee", 3],
      ["cal", 1],
    ]);
    expect(list.get("dee")?.map((c) => c.other.id)).toEqual(["ada"]);
    expect(list.get("ben")).toEqual([]);
  });

  it("start at a readable minimum and are cut, strongest first, with the count kept", () => {
    expect(startingMinimum(GRAPH)).toBe(1);
    expect(startingMinimum({ together: [] })).toBe(1);
    const nodes = Array.from({ length: 100 }, (_, i) => ({
      id: `n${String(i).padStart(3, "0")}`,
      name: `N${String(i)}`,
      type: "character" as const,
      color: null,
      scope: "novel" as const,
      tagIds: [],
    }));
    const together = nodes.flatMap((a, i) =>
      nodes
        .slice(i + 1)
        .map((b, j) => ({ sourceId: a.id, targetId: b.id, scenes: (i + j) % 40 === 0 ? 5 : 1 })),
    );
    const big: GraphDto = { nodes, edges: [], together, pendingScenes: 0, places: [], tags: [] };
    expect(mostShared(big)).toBe(5);
    expect(startingMinimum(big)).toBe(2);
    const all = filterGraph(big, NO_GRAPH_FILTERS);
    expect(all.togetherMatched).toBe(4950);
    expect(all.together).toHaveLength(MAX_TOGETHER);
    expect(all.together[0]?.scenes).toBe(5);
    const strong = together.filter((t) => t.scenes === 5).length;
    expect(all.together.filter((t) => t.scenes === 5)).toHaveLength(strong);
  });

  it("are drawn thicker with more shared scenes, always dashed", () => {
    const widths = [1, 2, 4, 1000].map((n) => togetherStyle(n).width);
    expect([...widths].sort((a, b) => a - b)).toEqual(widths);
    expect(new Set(widths).size).toBe(4);
    expect(Math.max(...widths)).toBeLessThanOrEqual(6);
    expect(togetherStyle(1).dash.length).toBeGreaterThan(0);
  });
});

function tree(n: number): { start: Map<string, Point>; links: SimulationLink[] } {
  const id = (i: number) => `n${String(i).padStart(4, "0")}`;
  return {
    start: new Map(
      Array.from({ length: n }, (_, i) => [id(i), { x: i % 9, y: Math.floor(i / 9) }] as const),
    ),
    links: Array.from({ length: n - 1 }, (_, i) => ({
      a: id(Math.floor(i / 3)),
      b: id(i + 1),
      weight: 1,
    })),
  };
}

describe("motion", () => {
  it("settles, the same way every time and whatever order the data comes in", () => {
    const { start, links } = tree(60);
    const run = (s: Map<string, Point>, l: SimulationLink[]) => {
      const sim = new GraphSimulation(s, l);
      sim.warm();
      let steps = 0;
      while (sim.moving) {
        sim.step();
        steps += 1;
      }
      // At 30 frames a second this is under five seconds.
      expect(steps).toBeLessThan(150);
      return sim.positions();
    };
    const first = run(start, links);
    expect(run(new Map([...start].reverse()), [...links].reverse())).toEqual(first);
    const points = [...first.values()];
    points.forEach((p, i) => {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      for (const q of points.slice(i + 1)) expect(apart(p, q)).toBeGreaterThan(0.3);
    });
  });

  it("parts entries that start on the same spot", () => {
    const sim = new GraphSimulation(
      new Map([
        ["a", { x: 0, y: 0 }],
        ["b", { x: 0, y: 0 }],
      ]),
      [],
    );
    sim.warm();
    sim.settle();
    expect(apart(at(sim.positions(), "a"), at(sim.positions(), "b"))).toBeGreaterThan(0.3);
  });

  it("keeps a placed entry where it was put until it is let go", () => {
    const { start, links } = tree(12);
    const sim = new GraphSimulation(start, links);
    sim.pin("n0000", { x: 30, y: 30 });
    sim.warm();
    sim.settle();
    expect(sim.isPinned("n0000")).toBe(true);
    expect(at(sim.positions(), "n0000")).toEqual({ x: 30, y: 30 });
    // Its neighbours came along.
    expect(apart(at(sim.positions(), "n0001"), { x: 30, y: 30 })).toBeLessThan(15);
    sim.release("n0000");
    sim.warm();
    sim.settle();
    expect(at(sim.positions(), "n0000")).not.toEqual({ x: 30, y: 30 });
  });

  it("keeps adjusting while an entry is held, and rests after", () => {
    const { start, links } = tree(5);
    const sim = new GraphSimulation(start, links);
    sim.hold("n0001");
    for (let i = 0; i < 500; i++) sim.step();
    expect(sim.moving).toBe(true);
    sim.hold(null);
    sim.settle();
    expect(sim.moving).toBe(false);
  });
});

describe("pan and zoom", () => {
  it("zooms around the pointer, within limits", () => {
    const camera = { x: 20, y: -10, scale: 1 };
    const pointer = { x: 200, y: 120 };
    const before = toWorld(camera, pointer);
    const next = zoomAt(camera, 2, pointer);
    expect(next.scale).toBe(2);
    expect(toScreen(next, before).x).toBeCloseTo(200);
    expect(toScreen(next, before).y).toBeCloseTo(120);
    expect(zoomAt(camera, 1000, pointer).scale).toBe(MAX_SCALE);
    expect(zoomAt(camera, 0.0001, pointer).scale).toBe(MIN_SCALE);
  });

  it("fits every entry inside the frame", () => {
    const size = { width: 400, height: 300 };
    const points = [
      { x: -900, y: 40 },
      { x: 2000, y: 700 },
    ];
    for (const p of points) {
      const s = toScreen(fitCamera(points, size), p);
      expect(s.x).toBeGreaterThanOrEqual(47.9);
      expect(s.x).toBeLessThanOrEqual(352.1);
      expect(s.y).toBeGreaterThanOrEqual(47.9);
      expect(s.y).toBeLessThanOrEqual(252.1);
    }
    expect(fitCamera([], size)).toEqual({ x: 200, y: 150, scale: 1 });
  });

  it("moves only as far as needed to show an entry", () => {
    const camera = { x: 0, y: 0, scale: 1 };
    const size = { width: 400, height: 300 };
    expect(reveal(camera, { x: 100, y: 100 }, size)).toEqual(camera);
    expect(reveal(camera, { x: 500, y: 100 }, size)).toEqual({ x: -148, y: 0, scale: 1 });
  });

  it("measures how near a point is to a straight or bent line", () => {
    const a = { x: 0, y: 0 };
    const b = { x: 100, y: 0 };
    expect(distanceToCurve({ x: 50, y: 7 }, a, { x: 50, y: 0 }, b)).toBeCloseTo(7);
    expect(distanceToCurve({ x: 50, y: 20 }, a, { x: 50, y: 40 }, b)).toBeLessThan(1);
    expect(distanceToCurve({ x: 130, y: 0 }, a, { x: 50, y: 0 }, b)).toBeCloseTo(30);
  });
});

describe("type colours", () => {
  const css = readFileSync("src/styles/tokens.css", "utf8");
  const block = (selector: string) => {
    const from = css.indexOf("{", css.indexOf(selector));
    const body = css.slice(from, css.indexOf("}", from));
    return (name: string) => {
      const value = new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(body)?.[1];
      if (!value) throw new Error(`missing --${name} in ${selector}`);
      return value;
    };
  };

  it.each(['[data-theme="light"]', '[data-theme="dark"] {', '[data-theme="system"]'])(
    "stay apart for every reader and visible on the panel: %s",
    (selector) => {
      const get = block(selector);
      const colours = CODEX_TYPES.map((type) => get(`type-${type}`));
      const visions: [Vision, number][] = [
        ["normal", 15],
        ["protan", 8],
        ["deutan", 8],
        ["tritan", 8],
      ];
      colours.forEach((a, i) => {
        expect(contrast(a, get("surface")), a).toBeGreaterThanOrEqual(3);
        for (const b of colours.slice(i + 1))
          for (const [vision, least] of visions)
            expect(separation(a, b, vision), `${a} ${b} ${vision}`).toBeGreaterThanOrEqual(least);
      });
      expect(contrast(get("link-together"), get("surface"))).toBeGreaterThanOrEqual(3);
    },
  );
});
