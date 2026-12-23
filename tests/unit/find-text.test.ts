import { Node as PmNode } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import { findText } from "@/features/write/find-text.ts";
import { manuscriptSchema } from "@/shared/editor/schema.ts";

const schema = manuscriptSchema();
const make = (json: unknown) => PmNode.fromJSON(schema, json);

describe("findText (ADR-073)", () => {
  const doc = make({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Nothing here." }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Mira lit the " },
          { type: "text", text: "Lantern", marks: [{ type: "bold" }] },
          { type: "text", text: "  twice." },
        ],
      },
    ],
  });

  it("finds text across marks, ignoring case and runs of white space", () => {
    const found = findText(doc, "the lantern twice");
    expect(found).not.toBeNull();
    expect(doc.textBetween(found?.from ?? 0, found?.to ?? 0)).toBe("the Lantern  twice");
  });

  it("treats the query as text and reports nothing when absent", () => {
    expect(findText(doc, "l.ntern")).toBeNull();
    expect(findText(doc, "harbor")).toBeNull();
    expect(findText(doc, "   ")).toBeNull();
  });
});

describe("highlightRuns (ADR-075)", () => {
  it("joins adjacent highlighted text of one colour and keeps colours apart", async () => {
    const { highlightRuns } = await import("@/features/write/highlights.ts");
    const hl = (color?: string) => [{ type: "highlight", ...(color ? { attrs: { color } } : {}) }];
    const doc = make({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "ab", marks: hl("moss") },
            { type: "text", text: "cd", marks: [...hl("moss"), { type: "bold" }] },
            { type: "text", text: "ef", marks: hl("plum") },
            { type: "text", text: " plain " },
            { type: "text", text: "gh", marks: hl() },
          ],
        },
      ],
    });
    const runs = highlightRuns(doc);
    expect(runs.map((run) => [doc.textBetween(run.from, run.to), run.color])).toEqual([
      ["abcd", "moss"],
      ["ef", "plum"],
      ["gh", null],
    ]);
  });
});
