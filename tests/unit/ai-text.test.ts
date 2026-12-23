import { describe, expect, it } from "vitest";
import {
  aiParagraphs,
  normaliseSelection,
  occurrences,
  splitAtBeat,
  splitAtSelection,
} from "@/shared/text/ai-text.ts";

// Scene text as AI sees it (ADR-096): the editor and the server must agree on beats and
// selections.

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const beat = (id: string, instruction: string) => ({
  type: "sceneBeat",
  attrs: { id, instruction },
});
const section = (aiVisible: boolean, ...content: unknown[]) => ({
  type: "manuscriptSection",
  attrs: { aiVisible },
  content,
});
const doc = (...content: unknown[]) => ({ type: "doc", content });

describe("ai text", () => {
  it("leaves out beats and hidden sections", () => {
    expect(
      aiParagraphs(
        doc(p(" One "), beat("b", "Plan"), section(false, p("Hidden")), section(true, p("Shown"))),
      ),
    ).toEqual(["One", "Shown"]);
  });

  it("splits at a beat by id, also inside a hidden section", () => {
    const d = doc(
      p("Before"),
      section(false, p("Aside"), beat("b2", "Inner")),
      beat("b1", "Main"),
      p("After"),
    );
    expect(splitAtBeat(d, "b1")).toEqual({
      found: true,
      instruction: "Main",
      before: ["Before"],
      after: ["After"],
    });
    expect(splitAtBeat(d, "b2")).toEqual({
      found: true,
      instruction: "Inner",
      before: ["Before"],
      after: ["After"],
    });
    expect(splitAtBeat(d, "zz").found).toBe(false);
  });

  it("normalises selections and counts overlapping occurrences the same way on both sides", () => {
    expect(normaliseSelection("  a \n\n\n b  ")).toBe("a\n\nb");
    expect(occurrences("aaaa", "aa")).toBe(3);
    expect(occurrences("abc", "")).toBe(0);
    const paragraphs = ["x door y", "door z"];
    expect(splitAtSelection(paragraphs, "door", 1)).toEqual({
      found: true,
      before: ["x door y"],
      after: ["z"],
    });
    expect(splitAtSelection(paragraphs, "door", 0)).toEqual({
      found: true,
      before: ["x"],
      after: ["y", "door z"],
    });
    expect(splitAtSelection(paragraphs, "door", 2).found).toBe(false);
    expect(splitAtSelection(paragraphs, "y\n door", 0).found).toBe(true);
  });
});
