import { describe, expect, it } from "vitest";
import { proposeNames } from "@/shared/text/name-proposals.ts";

// AIW-007: names in a draft that match no Codex entry.

describe("proposeNames", () => {
  it("lists new names once, skipping known entries and common words", () => {
    const rules = [
      {
        entryId: "e1",
        terms: ["Nell Ward", "Nell"],
        exclusions: [],
        caseSensitive: false,
        pluralize: false,
      },
    ];
    const text =
      "Nell climbed the stairs. When Mara Quill arrived from Port Ellis, Nell's lamp failed. " +
      "The Harbour was quiet. Mara laughed. She waited.";
    expect(proposeNames(text, rules)).toEqual([
      {
        name: "Mara Quill",
        sentence: "When Mara Quill arrived from Port Ellis, Nell's lamp failed.",
      },
      {
        name: "Port Ellis",
        sentence: "When Mara Quill arrived from Port Ellis, Nell's lamp failed.",
      },
      { name: "Harbour", sentence: "The Harbour was quiet." },
      { name: "Mara", sentence: "Mara laughed." },
    ]);
    expect(proposeNames("", rules)).toEqual([]);
  });
});
