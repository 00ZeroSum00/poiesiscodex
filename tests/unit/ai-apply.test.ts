import { Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";
import {
  afterBlock,
  draftBlocks,
  findBeat,
  mapTracked,
  selectionInfo,
  selectionStillMatches,
} from "@/features/write/ai-apply.ts";
import { manuscriptSchema } from "@/shared/editor/schema.ts";

// Placing AI drafts in the editor (ADR-097, AIW-002/003): the selection is followed through
// edits and never replaced once its text changed; beats are found by id.

const schema = manuscriptSchema();
const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]) => schema.nodeFromJSON({ type: "doc", content });
const beat = (id: string) => ({ type: "sceneBeat", attrs: { id, instruction: "Plan" } });

/** Position of the n-th (0-based) occurrence of `text` in the document. */
function at(d: ReturnType<typeof doc>, text: string, n = 0): number {
  let found = -1;
  let seen = 0;
  d.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return found < 0;
    let i = (node.text ?? "").indexOf(text);
    while (i >= 0) {
      if (seen === n) {
        found = pos + i;
        return false;
      }
      seen++;
      i = (node.text ?? "").indexOf(text, i + 1);
    }
    return true;
  });
  if (found < 0) throw new Error(`no ${text}`);
  return found;
}

describe("AI apply helpers", () => {
  it("describes a selection by text and occurrence the way the server finds it", () => {
    const d = doc(p("The door creaked."), p("Then the door creaked."));
    const from = at(d, "door creaked", 1);
    const info = selectionInfo(d, from, from + "door creaked".length);
    expect(info?.selection).toBe("door creaked");
    expect(info?.occurrence).toBe(1);
    const span = selectionInfo(d, at(d, "creaked."), at(d, "Then") + 4);
    expect(span?.selection).toBe("creaked.\n\nThen");
    expect(selectionInfo(d, 3, 3)).toBeNull();
  });

  it("follows the selection through edits elsewhere and refuses when its text changed", () => {
    let d = doc(p("Alpha beta gamma."), p("Delta."));
    const from = at(d, "beta");
    const info = selectionInfo(d, from, from + 4);
    if (!info) throw new Error("setup");
    const tracked = info.tracked;
    // Typing before the selection moves it; it still matches.
    const typed = new Transform(d).insert(1, schema.text("New. "));
    mapTracked(tracked, typed.mapping);
    d = typed.doc;
    expect(selectionStillMatches(d, tracked)).toEqual({ ok: true });
    // Editing inside it: no longer the same text.
    const edited = new Transform(d).insert(tracked.from + 2, schema.text("X"));
    mapTracked(tracked, edited.mapping);
    expect(selectionStillMatches(edited.doc, tracked)).toEqual({ ok: false, current: "beXta" });
    // Deleting it: lost.
    const t2 = selectionInfo(d, at(d, "beta"), at(d, "beta") + 4)?.tracked;
    if (!t2) throw new Error("setup");
    const deleted = new Transform(d).delete(t2.from - 1, t2.to + 1);
    mapTracked(t2, deleted.mapping);
    expect(t2.lost).toBe(true);
    expect(selectionStillMatches(deleted.doc, t2).ok).toBe(false);
  });

  it("finds beats by id, inserts below the block, and turns draft text into plain paragraphs", () => {
    const d = doc(p("Before."), beat("b1"), p("After."));
    const found = findBeat(d, "b1");
    expect(found).not.toBeNull();
    expect(d.nodeAt(found?.pos ?? 0)?.type.name).toBe("sceneBeat");
    expect(findBeat(d, "nope")).toBeNull();
    const inBefore = at(d, "fore");
    expect(afterBlock(d, inBefore)).toBe(d.child(0).nodeSize);
    expect(draftBlocks("One line\nnext line\n\n\nSecond <b>para</b>\r\n")).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "One line" },
          { type: "hardBreak" },
          { type: "text", text: "next line" },
        ],
      },
      { type: "paragraph", content: [{ type: "text", text: "Second <b>para</b>" }] },
    ]);
    expect(draftBlocks("   ")).toEqual([]);
  });
});
