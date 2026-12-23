import { describe, expect, it } from "vitest";
import { readZip } from "@/server/archive/zip.ts";
import {
  docxParts,
  manuscriptToDocx,
  xmlText,
  type DocxAct,
  type DocxOptions,
} from "@/server/services/manuscript/docx.ts";

// Word export (IO-002, ADR-072). Parts must be well-formed XML and carry the right content.

const OPTIONS: DocxOptions = {
  includeBeats: false,
  includeExcludedSections: false,
  actTitles: true,
  chapterSubtitles: true,
  sceneSummaries: false,
};

const text = (value: string, marks: string[] = [], attrs: Record<string, unknown> = {}) => ({
  type: "text",
  text: value,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type, attrs })) } : {}),
});

const ACTS: DocxAct[] = [
  {
    title: "Act One",
    chapters: [
      {
        title: "The Letter",
        subtitle: "In which Mira reads",
        scenes: [
          {
            title: "Opening",
            summary: "Mira finds the letter.",
            doc: {
              type: "doc",
              content: [
                { type: "paragraph", content: [text("Mira "), text("ran", ["bold"])] },
                { type: "sceneBeat", attrs: { instruction: "She hides it", export: false } },
                {
                  type: "manuscriptSection",
                  attrs: { title: "Notes", export: false },
                  content: [{ type: "paragraph", content: [text("SECRET NOTE")] }],
                },
                {
                  type: "bulletList",
                  content: [
                    {
                      type: "listItem",
                      content: [
                        { type: "paragraph", content: [text("one")] },
                        {
                          type: "orderedList",
                          content: [
                            {
                              type: "listItem",
                              content: [{ type: "paragraph", content: [text("nested")] }],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                {
                  type: "paragraph",
                  content: [
                    text("site", ["link"], { href: "https://example.test/a?b=1&c=2" }),
                    { type: "hardBreak" },
                    text("marked", ["highlight"], { color: "moss" }),
                  ],
                },
              ],
            },
          },
          {
            title: "Second",
            summary: "",
            doc: {
              type: "doc",
              content: [
                { type: "blockquote", content: [{ type: "paragraph", content: [text("<&>")] }] },
              ],
            },
          },
        ],
      },
    ],
  },
];

/** Minimal well-formedness check: every element closes in order. */
function wellFormed(xml: string): boolean {
  const stack: string[] = [];
  const body = xml.replace(/^<\?xml[^>]*\?>/, "");
  for (const match of body.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g)) {
    const [, closing, name, , selfClosing] = match;
    if (selfClosing) continue;
    if (closing) {
      if (stack.pop() !== name) return false;
    } else stack.push(name as string);
  }
  return stack.length === 0 && !/<[^>]*</.test(body);
}

describe("Word export (IO-002, ADR-072)", () => {
  const meta = { title: "The Glass Road", subtitle: "", author: "A. Quill", language: "en-GB" };

  it("produces well-formed parts that unzip from a valid archive", () => {
    const file = manuscriptToDocx(meta, ACTS, OPTIONS, new Date("2026-12-13T00:00:00Z"));
    const parts = readZip(file);
    expect([...parts.keys()].sort()).toEqual(
      [
        "[Content_Types].xml",
        "_rels/.rels",
        "docProps/app.xml",
        "docProps/core.xml",
        "word/_rels/document.xml.rels",
        "word/document.xml",
        "word/numbering.xml",
        "word/styles.xml",
      ].sort(),
    );
    for (const [name, data] of parts) expect(wellFormed(data.toString("utf8")), name).toBe(true);
  });

  it("carries the title page, headings, prose and formatting; leaves out beats and hidden sections", () => {
    const document = docxParts(meta, ACTS, OPTIONS)["word/document.xml"] ?? "";
    expect(document).toContain('<w:pStyle w:val="Title"/>');
    expect(document).toContain(">The Glass Road<");
    expect(document).toContain(">A. Quill<");
    expect(document).toContain('<w:pStyle w:val="Heading1"/>');
    expect(document).toContain(">Act One<");
    expect(document).toContain(">In which Mira reads<");
    expect(document).toMatch(/<w:b\/><\/w:rPr><w:t xml:space="preserve">ran</);
    expect(document).toContain('<w:highlight w:val="green"/>');
    expect(document).toContain("<w:br/>");
    expect(document).toContain("&lt;&amp;&gt;");
    expect(document).toContain('<w:pStyle w:val="Quote"/>');
    expect(document).toContain(">* * *<");
    expect(document).not.toContain("She hides it");
    expect(document).not.toContain("SECRET NOTE");
    expect(document).not.toContain("Mira finds the letter.");
    // Act heading starts after the title page; the chapter right after it does not add a page.
    expect(document.match(/<w:pageBreakBefore\/>/g)).toHaveLength(1);
  });

  it("includes beats, hidden sections and summaries when asked, and drops act titles", () => {
    const document =
      docxParts(meta, ACTS, {
        includeBeats: true,
        includeExcludedSections: true,
        actTitles: false,
        chapterSubtitles: false,
        sceneSummaries: true,
      })["word/document.xml"] ?? "";
    expect(document).toContain("Beat: She hides it");
    expect(document).toContain("SECRET NOTE");
    expect(document).toContain("Mira finds the letter.");
    expect(document).not.toContain("Act One");
    expect(document).not.toContain("In which Mira reads");
  });

  it("links are external relationships with escaped targets; lists get numbering", () => {
    const parts = docxParts(meta, ACTS, OPTIONS);
    expect(parts["word/_rels/document.xml.rels"]).toContain(
      'Target="https://example.test/a?b=1&amp;c=2" TargetMode="External"',
    );
    expect(parts["word/document.xml"]).toContain('<w:hyperlink r:id="rIdLink1">');
    const numbering = parts["word/numbering.xml"] ?? "";
    expect(numbering.match(/<w:num w:numId=/g)).toHaveLength(2);
    expect(numbering).toContain("<w:startOverride");
    expect(parts["word/document.xml"]).toContain('<w:ilvl w:val="1"/>');
    expect(parts["word/styles.xml"]).toContain('<w:lang w:val="en-GB"/>');
  });

  it("a part of the novel has no title page", () => {
    const document = docxParts({ ...meta, title: "" }, ACTS, OPTIONS)["word/document.xml"] ?? "";
    expect(document).not.toContain('w:val="Title"');
    expect(document).not.toContain("<w:pageBreakBefore/>");
  });

  it("strips characters XML cannot hold and keeps emoji", () => {
    expect(xmlText("a\u0001b\u000bc 😀 \ud800x")).toBe("abc 😀 x");
  });
});
