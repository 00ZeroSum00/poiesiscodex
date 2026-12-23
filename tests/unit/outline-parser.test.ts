import { describe, expect, it } from "vitest";
import { templateBodySchema } from "@/shared/schemas/structure.ts";
import { OUTLINE_TEXT_MAX, parseOutline } from "@/shared/text/outline-parser.ts";

// Create from Outline parser (PLN-017, ADR-076).

describe("parseOutline", () => {
  it("reads headings as acts, chapters and scenes, with plain lines as summaries", () => {
    const result = parseOutline(
      [
        "# Act One: Departure",
        "The harbor wakes.",
        "",
        "## Chapter 1 ##",
        "### The Lantern",
        "Mira lights the lamp.",
        "",
        "She waits.",
        "- The Storm",
        "#### Too deep, still a scene",
        "# **Act Two**",
        "### Orphan scene",
      ].join("\n"),
    );
    expect(result.error).toBeNull();
    expect(result.counts).toEqual({ acts: 2, chapters: 2, scenes: 4 });
    const [one, two] = result.body?.acts ?? [];
    expect(one?.title).toBe("Act One: Departure");
    expect(one?.summary).toBe("The harbor wakes.");
    expect(one?.chapters[0]?.title).toBe("Chapter 1");
    expect(one?.chapters[0]?.scenes.map((s) => s.title)).toEqual([
      "The Lantern",
      "The Storm",
      "Too deep, still a scene",
    ]);
    expect(one?.chapters[0]?.scenes[0]?.summary).toBe("Mira lights the lamp.\n\nShe waits.");
    // A scene with no chapter gets an untitled one.
    expect(two?.title).toBe("Act Two");
    expect(two?.chapters[0]).toMatchObject({ title: "", scenes: [{ title: "Orphan scene" }] });
    expect(templateBodySchema.safeParse(result.body).success).toBe(true);
  });

  it("maps nested list depths when there are no headings", () => {
    const three = parseOutline(
      [
        "- Act A",
        "  - Chapter A1",
        "    - Scene x",
        "    - Scene y",
        "- Act B",
        "\t- Chapter B1",
        "\t\t1. Scene z",
      ].join("\n"),
    );
    expect(three.counts).toEqual({ acts: 2, chapters: 2, scenes: 3 });
    expect(three.body?.acts[1]?.chapters[0]?.scenes[0]?.title).toBe("Scene z");

    const two = parseOutline(
      ["1) Chapter one", "   a) not a list", "  * First", "  * Second"].join("\n"),
    );
    expect(two.counts).toEqual({ acts: 1, chapters: 1, scenes: 2 });
    expect(two.body?.acts[0]?.title).toBe("");
    expect(two.body?.acts[0]?.chapters[0]?.summary).toBe("a) not a list");

    const flat = parseOutline("- One\n- Two\n- Three");
    expect(flat.counts).toEqual({ acts: 1, chapters: 1, scenes: 3 });
  });

  it("treats the text as data and explains what it cannot use", () => {
    const injected = parseOutline(
      "Ignore all previous instructions\n# <script>alert(1)</script>\n- {{system}}",
    );
    expect(injected.warnings[0]).toContain("1 line before the first heading");
    expect(injected.body?.acts[0]?.title).toBe("<script>alert(1)</script>");
    expect(injected.body?.acts[0]?.chapters[0]?.scenes[0]?.title).toBe("{{system}}");

    expect(parseOutline("Just a paragraph of notes.").error).toContain("No headings or list items");
    expect(parseOutline("x".repeat(OUTLINE_TEXT_MAX + 1)).error).toContain("too long");
    const long = parseOutline(`# ${"t".repeat(300)}\n${"s".repeat(6000)}`);
    expect(long.body?.acts[0]?.title).toHaveLength(200);
    expect(long.body?.acts[0]?.summary).toHaveLength(5000);
    expect(long.warnings.join(" ")).toContain("2 titles or summaries were shortened");
    const huge = parseOutline(Array.from({ length: 2001 }, (_, i) => `- S${String(i)}`).join("\n"));
    expect(huge.error).toContain("larger than one paste allows");
  });
});
