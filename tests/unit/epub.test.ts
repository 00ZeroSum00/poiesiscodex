import { describe, expect, it } from "vitest";
import { createZip, readZip } from "@/server/archive/zip.ts";
import type { DocxAct, DocxOptions } from "@/server/services/manuscript/docx.ts";
import { manuscriptToEpub, type EpubInput } from "@/server/services/manuscript/epub.ts";
import { checkEpub, xmlProblems } from "../support/epub-check.ts";

// EPUB export (IO-009, ADR-145).

const OPTIONS: DocxOptions = {
  includeBeats: false,
  includeExcludedSections: false,
  actTitles: true,
  chapterSubtitles: true,
  sceneSummaries: false,
};
const text = (value: string, ...marks: { type: string; attrs?: Record<string, unknown> }[]) => ({
  type: "text",
  text: value,
  ...(marks.length > 0 ? { marks } : {}),
});
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => ({ type: "doc", content });
const scene = (value: unknown, summary = "") => ({ title: "", summary, doc: value });

const ACTS: DocxAct[] = [
  {
    title: "Act <One>",
    chapters: [
      {
        title: 'Salt & "Iron"',
        subtitle: "In which Mira reads",
        scenes: [
          scene(
            doc(
              p(
                text("Mira "),
                text("ran", { type: "bold" }, { type: "italic" }),
                text(" & hid <it>."),
              ),
              p(
                text("One"),
                { type: "hardBreak" },
                text("two", { type: "link", attrs: { href: "https://example.test/?a=1&b=2" } }),
                text("bad", { type: "link", attrs: { href: "javascript:alert(1)" } }),
              ),
              { type: "sceneBeat", attrs: { instruction: "BEAT TEXT", export: false } },
              {
                type: "manuscriptSection",
                attrs: { title: "Notes", export: false },
                content: [p(text("SECRET NOTE"))],
              },
              { type: "heading", attrs: { level: 2 }, content: [text("Within")] },
              {
                type: "bulletList",
                content: [
                  {
                    type: "listItem",
                    content: [
                      p(text("item")),
                      {
                        type: "orderedList",
                        content: [{ type: "listItem", content: [p(text("nested"))] }],
                      },
                    ],
                  },
                ],
              },
              { type: "blockquote", content: [p(text("quoted"))] },
              { type: "horizontalRule" },
              p(text("bell\u0007 end")),
            ),
            "SUMMARY TEXT",
          ),
          scene(doc(p(text("Second scene.")))),
        ],
      },
      { title: "Chapter 2", subtitle: "", scenes: [] },
    ],
  },
  {
    title: "Act Two",
    chapters: [{ title: "Third", subtitle: "", scenes: [scene(doc(p(text("Last."))))] }],
  },
];

const input = (over: Partial<EpubInput> = {}): EpubInput => ({
  meta: {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Tide & Oath",
    subtitle: "A <novel>",
    author: "Ada O'Synth",
    description: "Two sisters & a letter.",
    language: "en-GB",
    series: { title: "Salt & Sea", number: "2.5" },
    modified: new Date("2026-12-22T10:20:30.456Z"),
  },
  whole: true,
  cover: { jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), alt: "" },
  acts: ACTS,
  options: OPTIONS,
  ...over,
});

describe("manuscriptToEpub", () => {
  it("writes a sound EPUB 3 with everything in story order", () => {
    const book = checkEpub(manuscriptToEpub(input()));
    expect(book.problems).toEqual([]);
    expect(book.pages.map((page) => page.file)).toEqual([
      "cover.xhtml",
      "title.xhtml",
      "nav.xhtml",
      "act-1.xhtml",
      "chapter-001.xhtml",
      "chapter-002.xhtml",
      "act-2.xhtml",
      "chapter-003.xhtml",
    ]);
    const chapter = book.pages[4]?.xml ?? "";
    expect(chapter).toContain("<h1>Salt &amp; &quot;Iron&quot;</h1>");
    expect(chapter).toContain("In which Mira reads");
    expect(chapter).toContain("<strong><em>ran</em></strong> &amp; hid &lt;it&gt;.");
    expect(chapter).toContain("One<br/>");
    expect(chapter).toContain('href="https://example.test/?a=1&amp;b=2"');
    expect(chapter).not.toContain("javascript:");
    expect(chapter).toContain("<h2>Within</h2>");
    expect(chapter).toContain("bell end");
    expect(chapter.indexOf("quoted")).toBeLessThan(chapter.indexOf("Second scene."));
    const opf = book.parts.get("EPUB/package.opf")?.toString("utf8") ?? "";
    expect(opf).toContain("<dc:language>en-GB</dc:language>");
    expect(opf).toContain("Ada O&#39;Synth");
    expect(opf).toContain('property="group-position">2.5<');
    expect(opf).toContain("2026-12-22T10:20:30Z");
  });

  it("leaves beats, excluded sections and summaries out unless chosen", () => {
    const all = (options: DocxOptions) =>
      [...readZip(manuscriptToEpub(input({ options }))).values()]
        .map((data) => data.toString("utf8"))
        .join("\n");
    const plain = all(OPTIONS);
    for (const hidden of ["BEAT TEXT", "SECRET NOTE", "SUMMARY TEXT"])
      expect(plain).not.toContain(hidden);
    const chosen = {
      ...OPTIONS,
      includeBeats: true,
      includeExcludedSections: true,
      sceneSummaries: true,
    };
    const full = all(chosen);
    for (const shown of ["BEAT TEXT", "SECRET NOTE", "SUMMARY TEXT"]) expect(full).toContain(shown);
    expect(checkEpub(manuscriptToEpub(input({ options: chosen }))).problems).toEqual([]);
  });

  it("a part has no cover or title page, and act titles can be left out", () => {
    const book = checkEpub(
      manuscriptToEpub(input({ whole: false, options: { ...OPTIONS, actTitles: false } })),
    );
    expect(book.problems).toEqual([]);
    expect(book.pages.map((page) => page.file)).toEqual([
      "nav.xhtml",
      "chapter-001.xhtml",
      "chapter-002.xhtml",
      "chapter-003.xhtml",
    ]);
    expect(book.parts.has("EPUB/cover.jpg")).toBe(false);
  });

  it("is still a sound book with nothing written, no names and an odd language", () => {
    const meta = {
      ...input().meta,
      title: " ",
      subtitle: "",
      author: "",
      description: "",
      language: 'x"><',
      series: null,
    };
    for (const whole of [true, false]) {
      const book = checkEpub(manuscriptToEpub(input({ meta, whole, cover: null, acts: [] })));
      expect(book.problems).toEqual([]);
      expect(book.parts.get("EPUB/package.opf")?.toString("utf8")).toContain(
        "<dc:language>en</dc:language>",
      );
    }
  });
});

describe("the checker itself", () => {
  it("finds broken XML", () => {
    expect(xmlProblems("<a><b>x</b></a>")).toEqual([]);
    for (const bad of [
      "<a><b></a></b>",
      "<a>x & y</a>",
      "<a>",
      "<a b=c/>",
      '<a b="1" b="2"/>',
      "<a/><b/>",
      "<a>&nbsp;</a>",
    ])
      expect(xmlProblems(bad), bad).not.toEqual([]);
  });

  it("finds a page missing from the package and a contents page out of order", () => {
    const parts = readZip(manuscriptToEpub(input()));
    const rebuild = (change: (name: string, data: Buffer) => Buffer | string | null) =>
      createZip(
        [...parts].flatMap(([name, data]) => {
          const next = change(name, data);
          return next === null ? [] : [{ name, data: next, compress: name !== "mimetype" }];
        }),
      );
    expect(checkEpub(rebuild((_, data) => data)).problems).toEqual([]);
    expect(
      checkEpub(rebuild((name, data) => (name === "EPUB/chapter-002.xhtml" ? null : data)))
        .problems,
    ).not.toEqual([]);
    expect(
      checkEpub(
        rebuild((name, data) =>
          name === "EPUB/nav.xhtml"
            ? data.toString("utf8").replace("chapter-001.xhtml", "chapter-003.xhtml")
            : data,
        ),
      ).problems,
    ).not.toEqual([]);
  });
});
