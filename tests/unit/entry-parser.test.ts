import { describe, expect, it } from "vitest";
import { parseEntries } from "@/shared/text/entry-parser.ts";

// EXT-001 (ADR-100): Codex entries from formatted text, without AI.

describe("parseEntries", () => {
  it("reads one entry per line, with types and aliases", () => {
    const parsed = parseEntries(
      [
        "- **Nell Ward** (character, aka the Keeper): Keeps the lighthouse.",
        "* Harbour Light (place) — The lamp room at the top.",
        "3. The Ledger: A book of ships.",
        "**Tom Pike:** The ferryman.",
        "Mirela (sorceress): Unknown type.",
      ].join("\n"),
    );
    expect(parsed).toEqual([
      {
        name: "Nell Ward",
        type: "character",
        typeWritten: null,
        aliases: ["the Keeper"],
        description: "Keeps the lighthouse.",
      },
      {
        name: "Harbour Light",
        type: "location",
        typeWritten: null,
        aliases: [],
        description: "The lamp room at the top.",
      },
      {
        name: "The Ledger",
        type: null,
        typeWritten: null,
        aliases: [],
        description: "A book of ships.",
      },
      {
        name: "Tom Pike",
        type: null,
        typeWritten: null,
        aliases: [],
        description: "The ferryman.",
      },
      {
        name: "Mirela",
        type: null,
        typeWritten: "sorceress",
        aliases: [],
        description: "Unknown type.",
      },
    ]);
  });

  it("reads headings with paragraphs, and type sections", () => {
    const parsed = parseEntries(
      [
        "# Characters",
        "## Nell Ward",
        "Keeps the light.",
        "- Note: likes tea.",
        "",
        "Second paragraph.",
        "# Places",
        "## The Cove (location)",
        "Sheltered.",
        "## Old Mill (item)",
      ].join("\n"),
    );
    expect(parsed.map((e) => [e.name, e.type, e.description])).toEqual([
      ["Nell Ward", "character", "Keeps the light. - Note: likes tea.\n\nSecond paragraph."],
      ["The Cove", "location", "Sheltered."],
      ["Old Mill", "item", ""],
    ]);
  });

  it("ignores prose sentences with colons and continues a line entry's description", () => {
    const parsed = parseEntries(
      "Here are some ideas for what happens next in the story: more storms.\nThe people:\nNell: A keeper.\nShe is old.",
    );
    expect(parsed).toEqual([
      {
        name: "Nell",
        type: null,
        typeWritten: null,
        aliases: [],
        description: "A keeper.\n\nShe is old.",
      },
    ]);
    expect(parseEntries("")).toEqual([]);
  });
});
