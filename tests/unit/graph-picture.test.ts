import { describe, expect, it } from "vitest";
import { buildLines } from "@/features/graph/graph-lines.ts";
import { graphPicture, pngScale } from "@/features/graph/graph-picture.ts";
import type { StagePicture } from "@/features/graph/graph-stage.ts";
import type { GraphView } from "@/shared/graph/graph.ts";

// Save as image (P18-03, ADR-143): every entry shown is in the picture, inside its edges, with
// a legend of what is drawn; names are data, never markup.

const person = (id: string, name: string, type: "character" | "location" = "character") => ({
  id,
  name,
  type,
  color: null,
  scope: "novel" as const,
  tagIds: [],
});

const VIEW: GraphView = {
  nodes: [
    person("a", `Ada <script>alert(1)</script>`),
    person("b", `Ben & "Co"`),
    person("c", "Harbour", "location"),
  ],
  edges: [
    {
      id: "e1",
      sourceId: "a",
      targetId: "b",
      kind: "",
      directional: true,
      family: "parent_biological",
      sourceWord: "neutral",
      targetWord: "neutral",
    },
  ],
  together: [{ sourceId: "b", targetId: "c", scenes: 3 }],
  togetherMatched: 1,
};

const source = (over: Partial<StagePicture> = {}): StagePicture => ({
  view: VIEW,
  lines: buildLines(VIEW),
  at: new Map([
    ["a", { x: -900, y: -400 }],
    ["b", { x: 700, y: 20 }],
    ["c", { x: 10, y: 600 }],
  ]),
  camera: { x: 100, y: 100, scale: 1 },
  size: { width: 600, height: 400 },
  emphasised: new Set(),
  colour: (token) => `rgb(1,2,${String(token.length)})`,
  font: `"Test Font", sans-serif`,
  ...over,
});
const options = {
  title: "Tidewater: graph",
  css: "",
  measure: (text: string) => text.length * 7,
};
const spots = (svg: string) =>
  [...svg.matchAll(/<g transform="translate\((-?[\d.]+),(-?[\d.]+)\)"><path/g)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
  }));

describe("graph picture", () => {
  it("draws every entry of the whole graph inside the image, whatever is on screen", () => {
    const { svg, width, height } = graphPicture(source(), { ...options, area: "whole" });
    const [a, b, c] = spots(svg);
    for (const p of [a, b, c]) {
      expect(p?.x).toBeGreaterThan(40);
      expect(p?.x).toBeLessThan(width - 40);
      expect(p?.y).toBeGreaterThan(20);
      expect(p?.y).toBeLessThan(height - 40);
    }
    // Distances are kept.
    expect((b?.x ?? 0) - (a?.x ?? 0)).toBeCloseTo(1600);
    expect(svg).toContain(">Harbour</text>");
  });

  it("explains what is drawn in the legend, and only that", () => {
    const { svg } = graphPicture(source(), { ...options, area: "whole" });
    expect(svg).toContain(">Characters</text>");
    expect(svg).toContain(">Locations</text>");
    expect(svg).not.toContain(">Items</text>");
    expect(svg).toMatch(/>Appear together[^<]*<\/text>/);
  });

  it("writes names as text, never as markup", () => {
    const { svg } = graphPicture(source(), { ...options, area: "whole" });
    expect(svg).not.toContain("<script");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("Ben &amp; &quot;Co&quot;");
    const odd = { ...VIEW, nodes: [person("a", "Ad\u0000a\u0008")] };
    const clean = graphPicture(source({ view: odd, lines: [] }), { ...options, area: "whole" });
    expect(clean.svg).toContain(">Ada</text>");
  });

  it("can keep to what is on screen", () => {
    const { svg, width } = graphPicture(source(), { ...options, area: "view" });
    expect(width).toBe(600);
    expect(svg).not.toContain(">Harbour</text>");
    expect(svg).toContain('<clipPath id="frame"><rect width="600" height="400"/>');
  });

  it("survives an empty graph", () => {
    const empty = { nodes: [], edges: [], together: [], togetherMatched: 0 };
    const picture = graphPicture(source({ view: empty, lines: [], at: new Map() }), {
      ...options,
      area: "whole",
    });
    expect(picture.svg).not.toContain("NaN");
    expect(picture.svg).not.toContain("Infinity");
  });

  it("draws the PNG twice as large, but never larger than browsers can make", () => {
    expect(pngScale(800, 600)).toBe(2);
    for (const [w, h] of [
      [9000, 9000],
      [30_000, 200],
    ] as const) {
      const scale = pngScale(w, h);
      expect(w * h * scale * scale).toBeLessThanOrEqual(16_000_001);
      expect(Math.max(w, h) * scale).toBeLessThanOrEqual(8000.01);
    }
  });
});
