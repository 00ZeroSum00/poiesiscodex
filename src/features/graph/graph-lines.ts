import { edgeStyle, togetherStyle, type LineStyle } from "@/features/graph/graph-marks.tsx";
import { edgeLabel, sceneCount, type GraphNodeDto, type GraphView } from "@/shared/graph/graph.ts";
import type { CodexType } from "@/shared/schemas/codex.ts";

// Sizes and lines shared by the moving graph (GraphStage) and its saved image (graph-picture).

/** One layout unit on screen at 100 %. */
export const UNIT = 140;
export const RADIUS = 15;
const EMPHASIS = 1.6;
/** Names are drawn from this zoom up, or always when there are few entries. */
export const NAME_SCALE = 0.6;
export const FEW = 60;

/** How large an entry is drawn at a zoom. */
export function nodeRadius(
  type: CodexType,
  scale: number,
  emphasised: ReadonlySet<CodexType>,
): number {
  const base = Math.max(3, RADIUS * Math.min(1.6, scale));
  return emphasised.has(type) ? Math.max(6, base * EMPHASIS) : base;
}

export const lineThinning = (scale: number) => Math.max(0.35, Math.min(1, scale * 1.4));

export interface Line {
  a: GraphNodeDto;
  b: GraphNodeDto;
  bend: number;
  style: LineStyle;
  arrow: boolean;
  label: string;
  tip: string;
  pair: boolean;
}

export const shortName = (name: string) => (name.length > 22 ? `${name.slice(0, 21)}…` : name);

/** Lines between the same two entries are bent apart so each stays visible. */
export function buildLines(view: GraphView): Line[] {
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const groups = new Map<string, Omit<Line, "bend">[]>();
  const add = (line: Omit<Line, "bend">) => {
    if (line.a.id === line.b.id) return;
    const key = [line.a.id, line.b.id].sort().join(":");
    const group = groups.get(key);
    if (group) group.push(line);
    else groups.set(key, [line]);
  };
  for (const pair of view.together) {
    const a = byId.get(pair.sourceId);
    const b = byId.get(pair.targetId);
    if (!a || !b) continue;
    const label = sceneCount(pair.scenes);
    add({
      a,
      b,
      style: togetherStyle(pair.scenes),
      arrow: false,
      label,
      tip: `${a.name} and ${b.name} appear together in ${label}. Click to list them.`,
      pair: true,
    });
  }
  for (const edge of view.edges) {
    const a = byId.get(edge.sourceId);
    const b = byId.get(edge.targetId);
    if (!a || !b) continue;
    const style = edgeStyle(edge);
    add({
      a,
      b,
      style,
      arrow: edge.directional && style.arrow,
      label: edgeLabel(edge),
      tip: `${a.name} — ${edgeLabel(edge)} — ${b.name}`,
      pair: false,
    });
  }
  return [...groups.values()].flatMap((group) =>
    group.map((line, i) => ({
      ...line,
      // Relative to a fixed orientation of the pair, so parallel lines never cross.
      bend: (i - (group.length - 1) / 2) * 22 * (line.a.id < line.b.id ? 1 : -1),
    })),
  );
}
