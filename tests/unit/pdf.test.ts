import { existsSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { DocxAct, DocxOptions } from "@/server/services/manuscript/docx.ts";
import { manuscriptToPdf, type PdfInput } from "@/server/services/manuscript/pdf/pdf.ts";
import { PDF_PAPER_CHOICES, paperFor } from "@/shared/schemas/pdf-page.ts";
import { readPdf } from "../support/read-pdf.ts";

// PDF export (IO-009, ADR-146), read back with pdfjs as a PDF reader would.

const OPTIONS: DocxOptions = {
  includeBeats: false,
  includeExcludedSections: false,
  actTitles: true,
  chapterSubtitles: true,
  sceneSummaries: false,
};
const text = (value: string, ...marks: string[]) => ({
  type: "text",
  text: value,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}),
});
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const item = (...content: unknown[]) => ({ type: "listItem", content });
const VOCABULARY =
  "the tide went out before Mira could answer her sister and harbour bells rang twice across cold water while lanterns moved along salt iron oath letter captain waited office affinity first difficult".split(
    " ",
  );
/** Made-up prose with a marker in every sentence, so nothing can go missing unseen. */
function prose(tag: string, paragraphs: number, seed = 7): unknown[] {
  let state = seed;
  const next = () => (state = (state * 48271) % 2147483647);
  return Array.from({ length: paragraphs }, (_, i) => {
    const words = Array.from(
      { length: 6 + (next() % 90) },
      () => VOCABULARY[next() % VOCABULARY.length],
    );
    return p(text(`${tag}p${String(i)} ${words.join(" ")}.`));
  });
}
const scene = (...content: unknown[]) => ({
  title: "",
  summary: "SUMMARY TEXT",
  doc: { type: "doc", content },
});

const ACTS: DocxAct[] = [
  {
    title: "Low Water",
    chapters: [
      {
        title: "The Letter",
        subtitle: "In which Mira reads",
        scenes: [
          scene(
            p(
              text("Mira "),
              text("ran", "bold"),
              text(" to the "),
              text("Selkie", "italic"),
              text(", "),
              text("under", "underline"),
              text(" and "),
              text("struck", "strike"),
              text(". The office, the first affinity."),
            ),
            p(text("Łódź, Тихая гавань, Θάλασσα, Việt, naïve café — “so” 漢")),
            { type: "sceneBeat", attrs: { instruction: "BEAT TEXT", export: false } },
            {
              type: "manuscriptSection",
              attrs: { export: false },
              content: [p(text("SECRET NOTE"))],
            },
            {
              type: "orderedList",
              content: [
                item(p(text("first item"))),
                item(p(text("second item")), {
                  type: "bulletList",
                  content: [item(p(text("inner")))],
                }),
              ],
            },
            { type: "blockquote", content: prose("quote", 1, 3) },
            ...prose("a", 14, 11),
          ),
          scene(...prose("b", 12, 23)),
        ],
      },
      {
        title: "An Oath of Salt and Iron and Other Difficult Things Said Before the Tide",
        subtitle: "",
        scenes: [scene(...prose("c", 20, 5))],
      },
    ],
  },
  { title: "High Water", chapters: [{ title: "Empty", subtitle: "", scenes: [] }] },
];

const input = (over: Partial<PdfInput> = {}): PdfInput => ({
  meta: { title: "Tide & Oath", subtitle: "A novel", author: "Ada Synth", language: "en" },
  whole: true,
  acts: ACTS,
  options: OPTIONS,
  layout: "book",
  paper: "a5",
  ...over,
});
const PAPERS = Object.entries(PDF_PAPER_CHOICES).flatMap(([layout, papers]) =>
  papers.map(({ value }) => ({ layout: layout as PdfInput["layout"], paper: value })),
);

describe("manuscriptToPdf", () => {
  it.each(PAPERS)("$layout on $paper: all text, in order, inside the page", async (choice) => {
    const made = await manuscriptToPdf(input(choice));
    if (existsSync(".trial"))
      writeFileSync(`.trial/${choice.layout}-${choice.paper}.pdf`, made.data);
    const pdf = await readPdf(made.data);
    expect(pdf.pages).toHaveLength(made.pages);
    expect(pdf.info).toMatchObject({ Title: "Tide & Oath", Author: "Ada Synth", Language: "en" });
    const all = pdf.pages.map((page) => page.text).join(" ");
    const tags = [...all.matchAll(/\b([abc])p(\d+)\b/g)].map((m) => m[0]);
    const wanted = [
      ["a", 14],
      ["b", 12],
      ["c", 20],
    ] as const;
    expect(tags).toEqual(
      wanted.flatMap(([t, n]) => Array.from({ length: n }, (_, i) => `${t}p${String(i)}`)),
    );
    expect(all).toContain(
      "Mira ran to the Selkie, under and struck. The office, the first affinity.",
    );
    expect(all).toContain("Łódź, Тихая гавань, Θάλασσα, Việt, naïve café — “so”");
    expect(made.missing).toEqual(["漢"]);
    for (const hidden of ["BEAT TEXT", "SECRET NOTE", "SUMMARY TEXT"])
      expect(all).not.toContain(hidden);
    for (const page of pdf.pages)
      for (const piece of page.items) {
        expect(piece.x, piece.text).toBeGreaterThanOrEqual(30);
        expect(piece.x + piece.width, piece.text).toBeLessThanOrEqual(page.width - 30);
        expect(piece.y).toBeLessThanOrEqual(page.height - 25);
      }
    // The contents name the page each chapter is really on.
    const contents = pdf.pages.find((page) => page.text.startsWith("Contents"));
    const listed = Number(/The Letter (\d+)/.exec(contents?.text ?? "")?.[1]);
    const opening = pdf.pages.findIndex((page) => page.text.includes("In which Mira reads"));
    const number = choice.layout === "book" ? /(\d+)$/ : /TIDE & OATH \/ (\d+)/;
    expect(Number(number.exec(pdf.pages[opening]?.text ?? "")?.[1])).toBe(listed);
    if (choice.layout === "book") expect(opening % 2).toBe((listed + 1) % 2); // odd on the right
    expect(pdf.outline.map((each) => each.title)).toEqual(["Low Water", "High Water"]);
    expect(pdf.outline[0]?.items.map((each) => each.title)).toEqual(
      ACTS[0]?.chapters.map((c) => c.title),
    );
  });

  it("includes what is chosen, and a part has no title page", async () => {
    const options = {
      includeBeats: true,
      includeExcludedSections: true,
      actTitles: false,
      chapterSubtitles: false,
      sceneSummaries: true,
    };
    const made = await manuscriptToPdf(
      input({
        options,
        whole: false,
        acts: [{ title: "Low Water", chapters: ACTS[0]?.chapters.slice(0, 1) ?? [] }],
      }),
    );
    const pdf = await readPdf(made.data);
    const all = pdf.pages.map((page) => page.text).join(" ");
    for (const shown of ["Beat: BEAT TEXT", "SECRET NOTE", "SUMMARY TEXT"])
      expect(all).toContain(shown);
    for (const absent of ["In which Mira reads", "Low Water", "Contents", "A novel"])
      expect(all).not.toContain(absent);
    expect(pdf.pages[0]?.text).toContain("The Letter");
  });

  it("is still a readable file with nothing written, and stops when told to", async () => {
    for (const whole of [true, false]) {
      const made = await manuscriptToPdf(
        input({ acts: [], whole, meta: { title: "", subtitle: "", author: "", language: "?" } }),
      );
      expect((await readPdf(made.data)).pages.length).toBeGreaterThan(0);
    }
    await expect(
      manuscriptToPdf(input({ onProgress: () => Promise.reject(new Error("stopped")) })),
    ).rejects.toThrow("stopped");
  });

  it("offers only papers that suit the layout", () => {
    expect(paperFor("book", "a4")).toBe("a5");
    expect(paperFor("manuscript", "letter")).toBe("letter");
  });
});
