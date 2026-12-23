import type { Node as PmNode } from "@tiptap/pm/model";
import { aiParagraphs, normaliseSelection, occurrences } from "@/shared/text/ai-text.ts";

// Where AI drafts go in the editor (ADR-097). Pure helpers over ProseMirror documents so the
// stale-selection guard and the placement rules can be tested without a browser.

/** The selection an AI rewrite is for; mapped through later edits while the dialog is open. */
export interface TrackedSelection {
  from: number;
  to: number;
  /** The selected text in its normalised form (what the server matched). */
  text: string;
  /** Set when the range was deleted or collapsed by later edits. */
  lost: boolean;
}

interface PositionMapping {
  mapResult: (pos: number, assoc?: number) => { pos: number; deleted: boolean };
}

/** Text of a range the way the editor sends it: blocks split by a blank line. */
export function rangeText(doc: PmNode, from: number, to: number): string {
  return doc.textBetween(from, to, "\n\n", "\n");
}

/** What the server needs to find a selection: its text and which match it is (ADR-096). */
export function selectionInfo(
  doc: PmNode,
  from: number,
  to: number,
): { selection: string; occurrence: number; tracked: TrackedSelection } | null {
  if (from >= to) return null;
  const selection = rangeText(doc, from, to);
  const text = normaliseSelection(selection);
  if (!text) return null;
  const before = aiParagraphs(doc.cut(0, from).toJSON()).join("\n\n");
  return {
    selection,
    occurrence: occurrences(before, text),
    tracked: { from, to, text, lost: false },
  };
}

/** Follows the tracked range through an edit. */
export function mapTracked(tracked: TrackedSelection, mapping: PositionMapping): void {
  const from = mapping.mapResult(tracked.from, 1);
  const to = mapping.mapResult(tracked.to, -1);
  tracked.from = from.pos;
  tracked.to = to.pos;
  if (tracked.to <= tracked.from || (from.deleted && to.deleted)) tracked.lost = true;
}

/** Whether the tracked range still holds the text the draft was made for (AIW-003). */
export function selectionStillMatches(
  doc: PmNode,
  tracked: TrackedSelection,
): { ok: true } | { ok: false; current: string } {
  if (tracked.lost || tracked.to > doc.content.size) return { ok: false, current: "" };
  const current = normaliseSelection(rangeText(doc, tracked.from, tracked.to));
  return current === tracked.text ? { ok: true } : { ok: false, current };
}

/** A beat block by its id: position and size, or null when it is gone. */
export function findBeat(doc: PmNode, beatId: string): { pos: number; size: number } | null {
  let found: { pos: number; size: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.type.name === "sceneBeat" && node.attrs.id === beatId) {
      found = { pos, size: node.nodeSize };
      return false;
    }
    return true;
  });
  return found;
}

/** The position just after the block that contains `pos` (for "Insert below"). */
export function afterBlock(doc: PmNode, pos: number): number {
  const resolved = doc.resolve(pos);
  return resolved.depth > 0 ? resolved.after(resolved.depth) : pos;
}

export interface DraftParagraph {
  type: "paragraph";
  content: ({ type: "text"; text: string } | { type: "hardBreak" })[];
}

/** Draft text as paragraphs (blank lines) with line breaks; plain text, never markup. */
export function draftBlocks(text: string): DraftParagraph[] {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => ({
      type: "paragraph" as const,
      content: paragraph
        .split("\n")
        .flatMap((line, index) => [
          ...(index > 0 ? [{ type: "hardBreak" as const }] : []),
          ...(line ? [{ type: "text" as const, text: line }] : []),
        ]),
    }));
}
