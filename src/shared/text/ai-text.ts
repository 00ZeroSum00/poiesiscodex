import { BLOCK_BREAK, included, proseText } from "@/shared/text/word-count.ts";

// Scene text as AI sees it (ADR-053, ADR-096), shared by the editor and the context engine
// so that both find the same beat and the same selection.

/** AI-visible prose of a document as trimmed, non-empty lines (beats never included). */
export function aiParagraphs(doc: unknown): string[] {
  return proseText(doc, { purpose: "ai" })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** The form selections are compared in: lines trimmed, blank lines dropped, joined by a blank line. */
export function normaliseSelection(text: string): string {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Number of (possibly overlapping) occurrences of `needle` in `text`. */
export function occurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) count++;
  return count;
}

const lines = (text: string) =>
  text
    .split("\n\n")
    .map((l) => l.trim())
    .filter(Boolean);

/**
 * Splits AI-visible prose around the `occurrence`-th (0-based) match of the selection.
 * Not found when the text is not there (or only inside sections hidden from AI).
 */
export function splitAtSelection(
  paragraphs: string[],
  selection: string,
  occurrence = 0,
): { found: boolean; before: string[]; after: string[] } {
  const full = paragraphs.join("\n\n");
  const needle = normaliseSelection(selection);
  let at = needle ? full.indexOf(needle) : -1;
  for (let i = 0; i < occurrence && at >= 0; i++) at = full.indexOf(needle, at + 1);
  if (at < 0) return { found: false, before: paragraphs, after: [] };
  return {
    found: true,
    before: lines(full.slice(0, at)),
    after: lines(full.slice(at + needle.length)),
  };
}

interface JsonNode {
  type?: unknown;
  text?: unknown;
  attrs?: Record<string, unknown>;
  content?: unknown;
}

/**
 * Finds a beat by its node id: its instruction and the AI-visible prose before and after it.
 * A beat inside a section hidden from AI is still found (it is an instruction, not prose).
 */
export function splitAtBeat(
  doc: unknown,
  beatId: string,
): { found: boolean; instruction: string; before: string[]; after: string[] } {
  const before: string[] = [];
  const after: string[] = [];
  let out = before;
  const hit = { found: false, instruction: "" };
  const walk = (node: unknown, hidden: boolean) => {
    if (typeof node !== "object" || node === null) return;
    const n = node as JsonNode;
    if (n.type === "sceneBeat") {
      if (!hit.found && n.attrs?.id === beatId) {
        hit.found = true;
        hit.instruction = typeof n.attrs.instruction === "string" ? n.attrs.instruction : "";
        out.push("\n");
        out = after;
      }
      return;
    }
    const hide = hidden || !included(n, { purpose: "ai" });
    if (!hide) {
      if (n.type === "text" && typeof n.text === "string") out.push(n.text);
      else if (n.type === "hardBreak") out.push("\n");
    }
    if (Array.isArray(n.content)) for (const child of n.content) walk(child, hide);
    if (!hide && typeof n.type === "string" && BLOCK_BREAK.has(n.type)) out.push("\n");
  };
  walk(doc, false);
  const split = (parts: string[]) =>
    parts
      .join("")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  return hit.found
    ? { found: true, instruction: hit.instruction, before: split(before), after: split(after) }
    : { found: false, instruction: "", before: [], after: [] };
}
