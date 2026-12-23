import type { GraphEdgeDto, GraphView } from "@/shared/graph/graph.ts";
import type { CodexType } from "@/shared/schemas/codex.ts";

// What entries and lines look like in the graph (P14-07, P17-06), shared by the canvas and the
// SVG keys beside it. A type is a colour, a shape and an icon, so it is never colour alone.

export const TYPE_COLOR: Record<CodexType, string> = {
  character: "var(--type-character)",
  location: "var(--type-location)",
  item: "var(--type-item)",
  lore: "var(--type-lore)",
  subplot: "var(--type-subplot)",
  other: "var(--type-other)",
};

/** Simple line icons on a 24 × 24 grid, drawn for this graph (they must read at 10 px). */
export const TYPE_GLYPH: Record<CodexType, string> = {
  character: "M12 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8M4.5 20.5c0-4 3.4-6 7.5-6s7.5 2 7.5 6",
  location: "M12 21.5c-4.5-5-7-8.5-7-12a7 7 0 0 1 14 0c0 3.5-2.5 7-7 12M12 7.5v4",
  item: "M7 4h10l4 5.5L12 20.5L3 9.5zM3 9.5h18",
  lore: "M12 6.5C9.5 4.5 6 4.5 3 5.5v13c3-1 6.5-1 9 1c2.5-2 6-2 9-1v-13c-3-1-6.5-1-9 1zv13",
  subplot: "M12 21v-7M12 14c0-4-6-3-6-9M12 14c0-4 6-3 6-9",
  other: "M5 12h.01M12 12h.01M19 12h.01",
};

/** The outline of a type's shape around 0,0, as SVG path data. */
export function shapePath(type: CodexType, r: number): string {
  const poly = (points: [number, number][]) =>
    `M${points.map(([x, y]) => `${(x * r).toFixed(2)},${(y * r).toFixed(2)}`).join("L")}Z`;
  switch (type) {
    case "character":
      return `M${String(-r)},0A${String(r)},${String(r)} 0 1 1 ${String(r)},0A${String(r)},${String(r)} 0 1 1 ${String(-r)},0Z`;
    case "location":
      return poly([
        [-0.9, -0.9],
        [0.9, -0.9],
        [0.9, 0.9],
        [-0.9, 0.9],
      ]);
    case "item":
      return poly([
        [0, -1.15],
        [1.15, 0],
        [0, 1.15],
        [-1.15, 0],
      ]);
    case "lore":
      return poly([
        [-0.55, -0.95],
        [0.55, -0.95],
        [1.1, 0],
        [0.55, 0.95],
        [-0.55, 0.95],
        [-1.1, 0],
      ]);
    case "subplot":
      return poly([
        [0, -1.25],
        [1.2, 0.85],
        [-1.2, 0.85],
      ]);
    default:
      return poly([
        [-0.6, -0.8],
        [0.6, -0.8],
        [1.05, -0.35],
        [1.05, 0.35],
        [0.6, 0.8],
        [-0.6, 0.8],
        [-1.05, 0.35],
        [-1.05, -0.35],
      ]);
  }
}

/** Icon size relative to the shape's radius, and how far down it sits (the triangle's is low). */
export const glyphScale = (type: CodexType) => (type === "subplot" ? 0.95 : 1.2);
export const glyphDrop = (type: CodexType) => (type === "subplot" ? 0.22 : 0);

/** A type's mark as SVG, for keys and chips. */
export function TypeMark({ type, size = 22 }: { type: CodexType; size?: number }) {
  const r = 9;
  const k = (r * glyphScale(type)) / 24;
  return (
    <svg width={size} height={size} viewBox="-12 -12 24 24" aria-hidden="true" className="shrink-0">
      <path d={shapePath(type, r)} fill={TYPE_COLOR[type]} />
      <path
        d={TYPE_GLYPH[type]}
        transform={`translate(${String(-12 * k)},${String(-12 * k + glyphDrop(type) * r)}) scale(${String(k)})`}
        fill="none"
        stroke="var(--surface)"
        strokeWidth={2.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface LineStyle {
  stroke: string;
  width: number;
  dash: number[];
  arrow: boolean;
}

/** How a relation's line is drawn (also used by the legend). */
export function edgeStyle(edge: Pick<GraphEdgeDto, "family">): LineStyle {
  const family = (width: number, dash: number[], arrow: boolean): LineStyle => ({
    stroke: "var(--accent)",
    width,
    dash,
    arrow,
  });
  switch (edge.family) {
    case "parent_biological":
      return family(2.5, [], true);
    case "parent_other":
      return family(2, [7, 4], true);
    case "parent_step":
      return family(2, [3, 3], true);
    case "partner":
    case "engaged":
    case "married":
    case "divorced":
      return family(2, [2, 3], false);
    case "grandparent":
    case "aunt_uncle":
      return family(1.5, [], true);
    case "sibling":
    case "half_sibling":
    case "step_sibling":
    case "cousin":
      return family(1.5, [], false);
    default:
      return { stroke: "var(--ink-muted)", width: 1.5, dash: [], arrow: true };
  }
}

/** Appear-together lines: dashed, and thicker with more shared scenes (up to 6 px). */
export function togetherStyle(scenes: number): LineStyle {
  return {
    stroke: "var(--link-together)",
    width: Math.min(6, 1.25 + 1.25 * Math.log2(Math.max(1, scenes))),
    dash: [9, 6],
    arrow: false,
  };
}

export interface LegendLine {
  key: string;
  label: string;
  style: LineStyle;
}

/** What the lines of a view mean: one row per style that is drawn (P17-04). */
export function legendLines(view: GraphView): LegendLine[] {
  const families = new Set(view.edges.map((e) => e.family));
  const lines: { key: string; label: string; families: GraphEdgeDto["family"][] }[] = [
    { key: "none", label: "Relation (arrow: one way)", families: ["none"] },
    { key: "bio", label: "Biological parent → child", families: ["parent_biological"] },
    { key: "other", label: "Adoptive or other parent → child", families: ["parent_other"] },
    { key: "step", label: "Step-parent → stepchild", families: ["parent_step"] },
    {
      key: "elder",
      label: "Grandparent or aunt/uncle → younger",
      families: ["grandparent", "aunt_uncle"],
    },
    {
      key: "kin",
      label: "Siblings and cousins",
      families: ["sibling", "half_sibling", "step_sibling", "cousin"],
    },
    {
      key: "partner",
      label: "Partners (engaged, married, divorced)",
      families: ["partner", "engaged", "married", "divorced"],
    },
  ];
  const shown: LegendLine[] = lines
    .filter((line) => line.families.some((family) => families.has(family)))
    .map(({ key, label, families: [family] }) => ({
      key,
      label,
      style: edgeStyle({ family: family ?? "none" }),
    }));
  if (view.together.length > 0)
    shown.push({
      key: "together",
      label: "Appear together in scenes (thicker: more scenes)",
      style: togetherStyle(3),
    });
  return shown;
}
