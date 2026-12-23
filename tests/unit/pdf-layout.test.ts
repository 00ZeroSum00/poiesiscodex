import { describe, expect, it } from "vitest";
import {
  PLAIN,
  paginate,
  setLines,
  type Block,
  type Measure,
  type Piece,
} from "@/server/services/manuscript/pdf/layout.ts";

// The rules of PDF page layout (ADR-146), with letters one point wide per size unit.

const measure: Measure = (text, _style, size) => (text.length * size) / 10;
const block = (text: string, over: Partial<Block> = {}): Block => ({
  runs: [{ text, style: PLAIN }],
  size: 10,
  leading: 12,
  align: "left",
  ...over,
});
const textOf = (line: Piece[]) => line.map((piece) => piece.text).join("");
const endOf = (line: Piece[]) => {
  const last = line.at(-1);
  return last ? last.x + last.width : 0;
};

/** A repeatable stream of made-up words. */
function words(count: number, seed: number): string {
  let state = seed;
  const next = () => (state = (state * 48271) % 2147483647);
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + (next() % 11) }, () => "abcdefghij"[next() % 10]).join(""),
  ).join(" ");
}

describe("setLines", () => {
  it("places every word once, in order, inside the width", () => {
    for (const align of ["left", "justify", "center"] as const)
      for (let seed = 1; seed <= 40; seed++) {
        const text = words(3 + seed * 4, seed);
        const lines = setLines(block(text, { align, first: 7, indentLeft: 5 }), 60, measure);
        expect(
          lines
            .map(textOf)
            .map((line) => line.trim())
            .join(" "),
        ).toBe(text);
        for (const line of lines) expect(endOf(line)).toBeLessThanOrEqual(60.01);
      }
  });

  it("justified lines reach the right edge, except the last", () => {
    const lines = setLines(block(words(80, 3), { align: "justify" }), 90, measure);
    expect(lines.length).toBeGreaterThan(4);
    for (const line of lines.slice(0, -1)) expect(endOf(line)).toBeCloseTo(90, 1);
    expect(endOf(lines.at(-1) ?? [])).toBeLessThan(90);
  });

  it("breaks after a dash, splits a word longer than a line, and keeps forced breaks", () => {
    expect(setLines(block("aaaa salt\u2014iron"), 10, measure).map(textOf)).toEqual([
      "aaaa salt\u2014",
      "iron",
    ]);
    const long = setLines(block(`a ${"x".repeat(25)} b`), 10, measure).map(textOf);
    expect(long.join("").replace(/ /g, "")).toBe(`a${"x".repeat(25)}b`);
    for (const line of long) expect(line.trim().length).toBeLessThanOrEqual(10);
    expect(setLines(block("one\ntwo\n\nthree"), 50, measure).map(textOf)).toEqual([
      "one",
      "two",
      "",
      "three",
    ]);
    expect(setLines(block(""), 50, measure)).toEqual([[]]);
    expect(setLines(block("a\u00a0b c"), 4, measure).map(textOf)).toEqual(
      ["a\u00a0b ", "c"].map((t) => t.trimEnd()),
    );
  });

  it("keeps styles apart and words whole across them", () => {
    const italic = { ...PLAIN, italic: true };
    const lines = setLines(
      {
        ...block(""),
        runs: [
          { text: "so ", style: PLAIN },
          { text: "ver", style: italic },
          { text: "y, big", style: PLAIN },
        ],
      },
      8,
      measure,
    );
    expect(lines.map(textOf)).toEqual(["so very,", "big"]);
    expect(lines[0]?.map((piece) => piece.style.italic)).toEqual([false, true, false]);
  });
});

describe("spaces between styles", () => {
  it("an underline ends with its word, and runs on between underlined words", () => {
    const under = { ...PLAIN, underline: true };
    const runs = [
      { text: "a ", style: PLAIN },
      { text: "bb cc", style: under },
      { text: " d", style: PLAIN },
    ];
    for (const align of ["left", "justify"] as const) {
      const [line] = setLines(block("", { runs, align }), 100, measure);
      const drawn = line?.filter((piece) => piece.style.underline).map((piece) => piece.text);
      expect(drawn?.join("")).toBe("bb cc");
    }
  });
});

describe("paginate", () => {
  /** Tags each paragraph so its lines can be found again. */
  const chapter = (seed: number): Block[] => {
    const blocks: Block[] = [block("HEAD", { before: 24, after: 12, keepNext: true })];
    for (let i = 0; i < 60; i++) {
      if (i % 9 === 4) blocks.push(block("BREAK", { before: 6, after: 6, keepNext: true }));
      blocks.push(block(words(1 + ((seed * 31 + i * i * 7) % 38), seed + i + 1)));
    }
    return blocks;
  };

  it("loses nothing, fits every page and leaves no line alone", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const height = 12 * 9 + (seed % 5) * 7;
      const blocks = chapter(seed);
      const pages = paginate(blocks, 50, height, measure);
      const all = blocks.map((b) => setLines(b, 50, measure).map(textOf));
      expect(pages.flat().map((line) => textOf(line.pieces))).toEqual(all.flat());
      // Walk the pages with each line's place in its paragraph.
      const where = all.flatMap((lines, b) => lines.map((_, i) => ({ b, i, of: lines.length })));
      let at = 0;
      for (const page of pages) {
        const lines = where.slice(at, at + page.length);
        at += page.length;
        for (const line of page) expect(line.y).toBeLessThanOrEqual(height);
        const first = lines[0];
        const last = lines.at(-1);
        if (first && first.of > 1) expect(first.i, "a last line alone").not.toBe(first.of - 1);
        if (last && last.of > 1) expect(last.i, "a first line alone").not.toBe(0);
        const text = page.at(-1)?.pieces[0]?.text;
        expect(["HEAD", "BREAK"]).not.toContain(text);
      }
    }
  });

  it("copes with a block taller than a page and a page too small for the rules", () => {
    const text = words(400, 5);
    for (const height of [12, 25, 40, 100]) {
      const pages = paginate(
        [block("HEAD", { before: 90, keepNext: true }), block(text)],
        50,
        height,
        measure,
      );
      expect(
        pages
          .flat()
          .map((l) => textOf(l.pieces).trim())
          .join(" "),
      ).toBe(`HEAD ${text}`);
    }
  });
});
