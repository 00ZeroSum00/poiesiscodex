import type { Node as PmNode } from "@tiptap/pm/model";

// The first case-insensitive occurrence of `query` in a document, as a selection range.
// White space in the query matches any run of white space, as search does (ADR-073).
// Matches never cross paragraph boundaries; text inside beats is not editor text.

export function findText(doc: PmNode, query: string): { from: number; to: number } | null {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const pattern = new RegExp(
    words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"),
  );
  let found: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    let text = "";
    const positions: number[] = [];
    node.forEach((child, offset) => {
      if (!child.isText || !child.text) {
        // Keep inline atoms (hard breaks) as a space so words either side stay apart.
        text += " ";
        positions.push(pos + 1 + offset);
        return;
      }
      for (let i = 0; i < child.text.length; i++) positions.push(pos + 1 + offset + i);
      text += child.text;
    });
    const match = pattern.exec(text.toLowerCase());
    if (match && text.toLowerCase().length === text.length) {
      const start = positions[match.index];
      const last = positions[match.index + match[0].length - 1];
      if (start !== undefined && last !== undefined) found = { from: start, to: last + 1 };
    }
    return false;
  });
  return found;
}
