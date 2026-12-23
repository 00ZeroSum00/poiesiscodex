// Sets text into lines and lines into pages for PDF export (ADR-146). Knows nothing about PDF:
// it asks `measure` how wide text is and answers with where each piece goes, in points from
// the top left of the text area. Rules it keeps: every word is placed exactly once and in
// order; no line is wider than the text area; the first or last line of a paragraph never
// stands alone on a page; a heading or scene break is never the last thing on a page.

export interface TextStyle {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  href: string | null;
}

export interface Run {
  text: string;
  style: TextStyle;
}

export interface Block {
  /** "\n" in a run's text starts a new line. No text at all gives an empty line. */
  runs: Run[];
  size: number;
  leading: number;
  align: "left" | "justify" | "center";
  indentLeft?: number;
  indentRight?: number;
  /** Extra indent of the first line (may be negative). */
  first?: number;
  /** Space above; left out at the top of a page, except above a chapter's first block. */
  before?: number;
  after?: number;
  /** Stays on the same page as the start of the next block. */
  keepNext?: boolean;
  /** Drawn to the left of the first line (a list's bullet or number). */
  marker?: string;
}

export interface Piece {
  x: number;
  width: number;
  text: string;
  style: TextStyle;
}

export interface Line {
  /** Baseline, from the top of the text area. */
  y: number;
  size: number;
  pieces: Piece[];
}

export type Measure = (text: string, style: TextStyle, size: number) => number;

export const PLAIN: TextStyle = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  href: null,
};

interface Word {
  pieces: { text: string; style: TextStyle; width: number }[];
  width: number;
  /** Width of the space after it; 0 when the next word follows without one. */
  space: number;
  spaceStyle: TextStyle;
}

const EPSILON = 0.01;
/** A dash inside a word may end a line; so may a slash. */
const INNER_BREAK = /(?<=[\p{L}\p{N}][-\u2010\u2013\u2014/])(?=[\p{L}\p{N}"'\u2018\u201c])/u;

let graphemes: Intl.Segmenter | undefined;
function letters(text: string): string[] {
  graphemes ??= new Intl.Segmenter("en", { granularity: "grapheme" });
  return Array.from(graphemes.segment(text), (part) => part.segment);
}

/** Words of one stretch of text without forced breaks. */
function toWords(runs: Run[], size: number, measure: Measure, limit: number): Word[] {
  const words: Word[] = [];
  const state = { ended: true };
  const word = (style: TextStyle): Word => {
    const last = words.at(-1);
    if (last && !state.ended) return last;
    const started: Word = { pieces: [], width: 0, space: 0, spaceStyle: style };
    words.push(started);
    state.ended = false;
    return started;
  };
  const put = (text: string, style: TextStyle, width: number) => {
    if (!text) return;
    const open = word(style);
    open.pieces.push({ text, style, width });
    open.width += width;
  };
  const add = (text: string, style: TextStyle) => {
    const whole = measure(text, style, size);
    if (word(style).width + whole <= limit + EPSILON) {
      put(text, style, whole);
      return;
    }
    // Longer than a whole line: filled letter by letter.
    let part = "";
    let partWidth = 0;
    for (const letter of letters(text)) {
      const width = measure(part + letter, style, size);
      const open = word(style);
      if (open.width + width > limit + EPSILON && (part || open.pieces.length > 0)) {
        put(part, style, partWidth);
        state.ended = true;
        part = letter;
        partWidth = measure(letter, style, size);
      } else {
        part += letter;
        partWidth = width;
      }
    }
    put(part, style, partWidth);
  };
  for (const { text, style } of runs) {
    for (const token of text.split(/([ \t]+)/)) {
      if (token === "") continue;
      if (/^[ \t]/.test(token)) {
        const open = state.ended ? undefined : words.at(-1);
        if (open) {
          const last = open.pieces.at(-1);
          open.space =
            last?.style === style
              ? measure(`${last.text} `, style, size) - last.width
              : measure(" ", style, size);
          open.spaceStyle = style;
          state.ended = true;
        }
        continue;
      }
      token.split(INNER_BREAK).forEach((part, index) => {
        if (index > 0) state.ended = true;
        add(part, style);
      });
    }
  }
  return words;
}

/**
 * Where to break lines: the choice for the whole paragraph with the most even spaces, so a
 * justified paragraph has no single loose line where a better break was possible.
 */
function evenBreaks(words: Word[], width: (line: number) => number): number[] {
  const count = words.length;
  // best[i][first ? 0 : 1] would double the work: only the paragraph's first line differs.
  const cost = new Array<number>(count + 1).fill(Infinity);
  const from = new Array<number>(count + 1).fill(0);
  cost[0] = 0;
  for (let start = 0; start < count; start++) {
    const base = cost[start] as number;
    if (base === Infinity) continue;
    const room = width(start === 0 ? 0 : 1);
    let used = 0;
    let gaps = 0;
    let spaces = 0;
    for (let end = start; end < count; end++) {
      const word = words[end] as Word;
      used += word.width;
      if (used + spaces > room + EPSILON) break;
      const slack = Math.max(0, room - used - spaces);
      let price = 0;
      if (end < count - 1) {
        const stretch = gaps > 0 ? slack / spaces : (slack / room) * 20;
        price = 1 + 100 * stretch ** 3;
      } else if (end === start && start > 0) price = 20; // one word alone on the last line
      if (base + price < (cost[end + 1] as number)) {
        cost[end + 1] = base + price;
        from[end + 1] = start;
      }
      if (word.space > 0) gaps += 1;
      spaces += word.space;
    }
  }
  const ends: number[] = [];
  for (let end = count; end > 0; end = from[end] as number) ends.unshift(end);
  return ends;
}

function firstFitBreaks(words: Word[], width: (line: number) => number): number[] {
  const ends: number[] = [];
  let start = 0;
  let used = 0;
  words.forEach((word, index) => {
    if (index > start && used + word.width > width(ends.length) + EPSILON) {
      ends.push(index);
      start = index;
      used = 0;
    }
    used += word.width + word.space;
  });
  if (words.length > 0) ends.push(words.length);
  return ends;
}

/** A block's lines, each with its pieces placed from the left of the text area. */
export function setLines(block: Block, width: number, measure: Measure): Piece[][] {
  const left = block.indentLeft ?? 0;
  const room = width - left - (block.indentRight ?? 0);
  const first = block.first ?? 0;
  const stretches: Run[][] = [[]];
  for (const run of block.runs) {
    run.text.split("\n").forEach((text, index) => {
      if (index > 0) stretches.push([]);
      if (text) stretches.at(-1)?.push({ text, style: run.style });
    });
  }
  const lines: Piece[][] = [];
  stretches.forEach((runs, stretch) => {
    const indent = (line: number) => (stretch === 0 && line === 0 ? first : 0);
    const words = toWords(runs, block.size, measure, room - Math.max(0, first));
    if (words.length === 0) {
      lines.push([]);
      return;
    }
    const lineRoom = (line: number) => room - indent(line);
    const ends =
      block.align === "justify" ? evenBreaks(words, lineRoom) : firstFitBreaks(words, lineRoom);
    let start = 0;
    ends.forEach((end, index) => {
      const line = words.slice(start, end);
      start = end;
      const spaces = line.slice(0, -1).filter((word) => word.space > 0).length;
      const natural = line.reduce(
        (sum, word, i) => sum + word.width + (i < line.length - 1 ? word.space : 0),
        0,
      );
      const slack = lineRoom(index) - natural;
      // The last line keeps its natural spaces; so does one too short to stretch well.
      const stretchBy =
        block.align === "justify" &&
        index < ends.length - 1 &&
        spaces > 0 &&
        slack / spaces < block.size * 1.2
          ? slack / spaces
          : 0;
      let x = left + indent(index) + (block.align === "center" ? slack / 2 : 0);
      const pieces: Piece[] = [];
      let apart = false;
      const put = (text: string, width: number, style: TextStyle) => {
        const last = pieces.at(-1);
        // Stretched words are placed one by one; others run on in one piece.
        if (last?.style === style && !apart) {
          last.text += text;
          last.width += width;
        } else pieces.push({ x, width, text, style });
        x += width;
        apart = false;
      };
      line.forEach((word, i) => {
        for (const piece of word.pieces) put(piece.text, piece.width, piece.style);
        // A space belongs to the text it stands in, so an underline ends with its last word.
        if (i < line.length - 1 && word.space > 0) {
          put(" ", word.space + stretchBy, word.spaceStyle);
          apart = stretchBy > 0;
        }
      });
      lines.push(pieces);
    });
  });
  if (block.marker) {
    const markerWidth = measure(block.marker, PLAIN, block.size);
    lines[0]?.unshift({
      x: left + first - markerWidth - block.size * 0.5,
      width: markerWidth,
      text: block.marker,
      style: PLAIN,
    });
  }
  return lines;
}

/** Fewest lines of a block that may stand at the foot of a page. */
const least = (lines: number) => (lines <= 3 ? lines : 2);

/** One chapter (or other part that starts on a new page) as pages of placed lines. */
export function paginate(
  blocks: Block[],
  width: number,
  height: number,
  measure: Measure,
): Line[][] {
  const pages: Line[][] = [[]];
  let y = 0;
  let top = true;
  const turn = () => {
    pages.push([]);
    y = 0;
    top = true;
  };
  const set = blocks.map((block) => setLines(block, width, measure));
  blocks.forEach((block, index) => {
    const lines = set[index] as Piece[][];
    const before = top && index > 0 ? 0 : (block.before ?? 0);
    // What must fit here with the start of this block: itself while blocks hold on to the next.
    let need = before;
    for (let i = index; i < blocks.length; i++) {
      const each = blocks[i] as Block;
      const count = (set[i] as Piece[][]).length;
      if (i > index) need += each.before ?? 0;
      if (!each.keepNext || i === blocks.length - 1) {
        need += least(count) * each.leading;
        break;
      }
      need += count * each.leading + (each.after ?? 0);
    }
    if (!top && y + need > height + EPSILON && need <= height + EPSILON) turn();
    y += top && index > 0 ? 0 : before;
    let next = 0;
    while (next < lines.length) {
      const left = lines.length - next;
      let fits = Math.min(left, Math.floor((height - y + EPSILON) / block.leading));
      if (fits < left) {
        if (left - fits === 1) fits -= 1; // not one line alone on the next page
        if (fits < 2 && !top)
          fits = 0; // nor one alone here
        else if (fits < 1) fits = Math.min(left, 1); // a page always takes something
      }
      for (const pieces of lines.slice(next, next + fits)) {
        pages.at(-1)?.push({
          y: y + (block.leading - block.size) / 2 + block.size * 0.8,
          size: block.size,
          pieces,
        });
        y += block.leading;
      }
      if (fits > 0) top = false;
      next += fits;
      if (next < lines.length) turn();
    }
    y += block.after ?? 0;
  });
  return pages;
}
