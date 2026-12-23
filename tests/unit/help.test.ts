import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HELP_ANCHOR } from "@/shared/help/anchors.ts";
import { HELP_SECTIONS } from "@/shared/help/guide.generated.ts";
import { parseGuide, parseInline, slug } from "@/shared/help/parse-guide.ts";

// In-app Help (ADR-118, UI-014).

describe("in-app help", () => {
  it("is up to date with the user guide (run pnpm help:build after editing it)", () => {
    const fresh = parseGuide(readFileSync("docs/USER_GUIDE.md", "utf8"));
    expect(HELP_SECTIONS).toEqual(fresh);
  });

  it("has one section per guide chapter, with unique anchors", () => {
    const guide = readFileSync("docs/USER_GUIDE.md", "utf8");
    const chapters = guide.split("\n").filter((line) => /^##\s/.test(line)).length;
    expect(HELP_SECTIONS).toHaveLength(chapters + 1);
    const ids = HELP_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const anchor of Object.values(HELP_ANCHOR)) expect(ids).toContain(anchor);
  });

  it("keeps link text only and never produces markup", () => {
    expect(parseInline("See [the **guide**](https://example.test/x) and `code`.")).toEqual([
      { t: "text", v: "See the " },
      { t: "strong", v: "guide" },
      { t: "text", v: " and " },
      { t: "code", v: "code" },
      { t: "text", v: "." },
    ]);
    const sections = parseGuide("## A <b>\n\n<script>alert(1)</script> _quiet_ text\n");
    expect(sections[0]?.title).toBe("A <b>");
    expect(sections[0]?.blocks).toEqual([
      {
        kind: "p",
        inline: [
          { t: "text", v: "<script>alert(1)</script> " },
          { t: "em", v: "quiet" },
          { t: "text", v: " text" },
        ],
      },
    ]);
    // Snake_case words are not italics.
    expect(parseInline("ASSET_ROOT and file_name")).toEqual([
      { t: "text", v: "ASSET_ROOT and file_name" },
    ]);
  });

  it("reads lists, tables and sub-headings", () => {
    const [section] = parseGuide(
      [
        "## Tables",
        "",
        "### Small",
        "",
        "- one",
        "  continued",
        "- **two**",
        "",
        "1. first",
        "2. second",
        "",
        "| A | B |",
        "| - | - |",
        "| x | `y` |",
      ].join("\n"),
    );
    expect(section?.blocks.map((b) => b.kind)).toEqual(["h", "list", "list", "table"]);
    expect(section?.blocks[1]).toEqual({
      kind: "list",
      ordered: false,
      items: [[{ t: "text", v: "one continued" }], [{ t: "strong", v: "two" }]],
    });
    expect(section?.blocks[3]).toEqual({
      kind: "table",
      head: [[{ t: "text", v: "A" }], [{ t: "text", v: "B" }]],
      rows: [[[{ t: "text", v: "x" }], [{ t: "code", v: "y" }]]],
    });
    expect(section?.search).toContain("first second");
    expect(slug("Écrire: l'ébauche!")).toBe("ecrire-l-ebauche");
  });
});
