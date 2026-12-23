import type { Node as PmNode } from "@tiptap/pm/model";

// Highlight runs in a scene (ADR-075): a run is consecutive highlighted text of one colour
// within a paragraph. Used by the Write timeline's markers and its next/previous moves.

export interface HighlightRun {
  from: number;
  to: number;
  /** A palette name, or null for the default colour. */
  color: string | null;
}

export function highlightRuns(doc: PmNode): HighlightRun[] {
  const runs: HighlightRun[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let open: HighlightRun | null = null;
    node.forEach((child, offset) => {
      const mark = child.isText ? child.marks.find((m) => m.type.name === "highlight") : undefined;
      const start = pos + 1 + offset;
      if (!mark) {
        open = null;
        return;
      }
      const color = typeof mark.attrs.color === "string" ? mark.attrs.color : null;
      if (open && open.color === color && open.to === start) {
        open.to = start + child.nodeSize;
      } else {
        open = { from: start, to: start + child.nodeSize, color };
        runs.push(open);
      }
    });
    return false;
  });
  return runs;
}
