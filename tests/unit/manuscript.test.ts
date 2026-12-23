import { describe, expect, it } from "vitest";
import { docToMarkdown, docToText, manuscriptToFile } from "@/shared/editor/markdown.ts";
import { checkDoc, EMPTY_DOC, readDoc, SCHEMA_VERSION } from "@/shared/editor/schema.ts";
import { countWords, docWordCount, readingStats } from "@/shared/text/word-count.ts";

// Editor schema, migration/validation (MAN-001/023), word count (MAN-024) and export
// (MAN-020) — the pure parts shared by browser and server.

const p = (text: string, marks?: { type: string; attrs?: Record<string, unknown> }[]) => ({
  type: "paragraph",
  content: [{ type: "text", text, ...(marks ? { marks } : {}) }],
});
const beat = (instruction: string, attrs: Record<string, unknown> = {}) => ({
  type: "sceneBeat",
  attrs: { id: "b1", instruction, ...attrs },
});
const section = (attrs: Record<string, unknown>, ...content: unknown[]) => ({
  type: "manuscriptSection",
  attrs: { id: "s1", title: "Alt take", color: "plum", ...attrs },
  content,
});
const doc = (...content: unknown[]) => ({ type: "doc", content });

const rich = doc(
  { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Low tide" }] },
  p("Mira kept the *watch*.", [{ type: "bold" }]),
  {
    type: "paragraph",
    content: [
      { type: "text", text: "See " },
      {
        type: "text",
        text: "the map",
        marks: [{ type: "link", attrs: { href: "https://example.test/map" } }],
      },
      { type: "hardBreak" },
      {
        type: "text",
        text: "and run",
        marks: [{ type: "italic" }, { type: "underline" }, { type: "highlight" }],
      },
    ],
  },
  {
    type: "bulletList",
    content: [
      { type: "listItem", content: [p("one")] },
      { type: "listItem", content: [p("two")] },
    ],
  },
  {
    type: "orderedList",
    attrs: { start: 1 },
    content: [{ type: "listItem", content: [p("first")] }],
  },
  { type: "blockquote", content: [p("A quote")] },
  { type: "horizontalRule" },
  beat("She finds the letter"),
  section({ countWords: false, export: false }, p("A discarded version of the scene")),
  section({}, p("Kept words here")),
);

describe("highlight colours (ADR-075)", () => {
  const marked = (attrs?: Record<string, unknown>) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "lit",
            marks: [{ type: "highlight", ...(attrs ? { attrs } : {}) }],
          },
        ],
      },
    ],
  });
  it("accepts palette colours and plain highlights, refuses anything else", () => {
    expect(checkDoc(marked()).ok).toBe(true);
    const coloured = checkDoc(marked({ color: "moss" }));
    expect(coloured.ok && JSON.stringify(coloured.doc)).toContain('"color":"moss"');
    expect(readDoc(marked(), 1).ok).toBe(true);
    for (const color of ["red", "#ff0000", "moss; background:url(x)", 3]) {
      const result = checkDoc(marked({ color }));
      expect(result.ok, String(color)).toBe(false);
    }
  });
});

describe("schema validation", () => {
  it("accepts every supported node and mark", () => {
    const result = checkDoc(rich);
    expect(result.ok).toBe(true);
    expect(readDoc(rich, SCHEMA_VERSION)).toMatchObject({ ok: true, migrated: false });
    expect(checkDoc(EMPTY_DOC).ok).toBe(true);
  });

  it("fills attribute defaults so stored documents are complete", () => {
    const result = checkDoc(doc({ type: "sceneBeat", attrs: { instruction: "x" } }));
    if (!result.ok) throw new Error(result.reason);
    expect(result.doc.content?.[0]).toMatchObject({
      attrs: { countWords: false, export: false, aiVisible: true },
    });
  });

  it.each([
    ["an unknown node", doc({ type: "codeBlock", content: [{ type: "text", text: "x" }] })],
    ["an unknown mark", doc(p("x", [{ type: "superscript" }]))],
    ["text at the top level", doc({ type: "text", text: "loose" })],
    ["a section inside a section", doc(section({}, section({}, p("nested"))))],
    ["an empty section", doc({ type: "manuscriptSection", attrs: {}, content: [] })],
    ["a javascript: link", doc(p("x", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]))],
    ["a data: link", doc(p("x", [{ type: "link", attrs: { href: "data:text/html,hi" } }]))],
    ["not a document", { type: "paragraph" }],
    ["a string", "hello"],
  ])("rejects %s", (_name, value) => {
    expect(checkDoc(value).ok).toBe(false);
  });

  it("refuses unknown schema versions instead of guessing", () => {
    expect(readDoc(rich, 0).ok).toBe(false);
    expect(readDoc(rich, SCHEMA_VERSION + 1).ok).toBe(false);
  });
});

describe("word count (ADR-054)", () => {
  it.each([
    ["", 0],
    ["   \n\t ", 0],
    ["One two three.", 3],
    ["  spaced   out\n\nwords  ", 3],
    ["Don't stop — it's well-known.", 4],
    ["rock'n'roll and l'homme", 3],
    ["Chapter 12 has 3,500 words.", 5],
    ["Hello…world", 2],
    ["« Bonjour », dit-elle.", 2],
    ["Ein schöner Tag in Köln.", 5],
    ["Да, это так.", 3],
  ])("counts %j as %i", (text, expected) => {
    expect(countWords(text)).toBe(expected);
  });

  it("counts languages without spaces in words, not characters", () => {
    const japanese = countWords("私は猫が好きです", "ja");
    expect(japanese).toBeGreaterThan(1);
    expect(japanese).toBeLessThan("私は猫が好きです".length);
  });

  it("counts prose only: beats and excluded sections are skipped", () => {
    // heading 2 + "Mira kept the *watch*." 4 + "See the map / and run" 5 + lists 3
    // + quote 2 + kept section 3 = 19
    expect(docWordCount(rich)).toBe(19);
    expect(docWordCount(doc(beat("not counted at all")))).toBe(0);
    expect(docWordCount(doc(beat("counted on request", { countWords: true })))).toBe(3);
  });

  it("separates blocks and line breaks", () => {
    expect(docWordCount(doc(p("end"), p("start")))).toBe(2);
    expect(
      docWordCount(
        doc({
          type: "paragraph",
          content: [
            { type: "text", text: "a" },
            { type: "hardBreak" },
            { type: "text", text: "b" },
          ],
        }),
      ),
    ).toBe(2);
  });

  it("derives pages and reading time", () => {
    expect(readingStats(0)).toEqual({ words: 0, pages: 0, minutes: 0 });
    expect(readingStats(10_000)).toEqual({ words: 10_000, pages: 40, minutes: 43 });
    expect(readingStats(100, 300, 200)).toEqual({ words: 100, pages: 1, minutes: 1 });
  });
});

describe("export", () => {
  it("writes Markdown with formatting and escapes literal syntax", () => {
    const md = docToMarkdown(rich);
    expect(md).toContain("## Low tide");
    expect(md).toContain("**Mira kept the \\*watch\\*.**");
    expect(md).toContain("[the map](https://example.test/map)");
    expect(md).toContain("*and run*");
    expect(md).toContain("- one\n- two");
    expect(md).toContain("1. first");
    expect(md).toContain("> A quote");
    expect(md).toContain("* * *");
    expect(md).toContain("Kept words here");
  });

  it("leaves out beats and excluded sections by default, and includes them on request", () => {
    expect(docToMarkdown(rich)).not.toContain("She finds the letter");
    expect(docToMarkdown(rich)).not.toContain("discarded version");
    const all = docToMarkdown(rich, { includeBeats: true, includeExcludedSections: true });
    expect(all).toContain("**Beat:** She finds the letter");
    expect(all).toContain("discarded version");
    expect(docToText(rich)).not.toContain("letter");
  });

  it("escapes text that looks like a heading or list", () => {
    expect(docToMarkdown(doc(p("# not a heading"), p("- not a list")))).toBe(
      "\\# not a heading\n\n\\- not a list",
    );
  });

  it("builds a manuscript with structure headings and scene dividers", () => {
    const file = manuscriptToFile(
      "Tidewater",
      [
        {
          title: "Act one",
          chapters: [
            {
              title: "Low Tide",
              scenes: [
                { title: "s1", doc: doc(p("First.")) },
                { title: "s2", doc: doc(p("Second.")) },
              ],
            },
          ],
        },
      ],
      "markdown",
    );
    expect(file).toBe("# Tidewater\n\n## Act one\n\n### Low Tide\n\nFirst.\n\n* * *\n\nSecond.\n");
    const text = manuscriptToFile(
      "T",
      [{ title: "", chapters: [{ title: "One", scenes: [{ title: "", doc: doc(p("x")) }] }] }],
      "text",
    );
    expect(text).toBe("T\n\nONE\n\nx\n");
  });
});
