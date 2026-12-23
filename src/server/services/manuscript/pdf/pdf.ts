import "server-only";
import PDFDocument from "pdfkit";
import type { DocxAct, DocxOptions } from "@/server/services/manuscript/docx.ts";
import { FontSet, type FontFamily } from "@/server/services/manuscript/pdf/fonts.ts";
import {
  PLAIN,
  paginate,
  setLines,
  type Block,
  type Line,
  type Measure,
  type Run,
  type TextStyle,
} from "@/server/services/manuscript/pdf/layout.ts";
import { languageTag, safeHref } from "@/shared/editor/html.ts";
import type { PdfLayout, PdfPaper } from "@/shared/schemas/pdf-page.ts";
import { included, type ProseOptions } from "@/shared/text/word-count.ts";

// PDF export (IO-009, ADR-146): a manuscript for sending out, or pages like a book's. The text
// is set by layout.ts and drawn with pdfkit; fonts are the app's own and embedded. Chapters are
// set first, so the contents page knows the page numbers.

export interface PdfInput {
  meta: { title: string; subtitle: string; author: string; language: string };
  /** The whole novel gets a title page. */
  whole: boolean;
  acts: DocxAct[];
  options: DocxOptions;
  layout: PdfLayout;
  paper: PdfPaper;
  /** Told how far it is, 0–100. Throwing from here stops the work. */
  onProgress?: (percent: number) => Promise<void>;
}

export interface PdfResult {
  data: Buffer;
  pages: number;
  /** Letters these fonts have no shape for (shown as an empty box). */
  missing: string[];
}

const IN = 72;
const PAPER: Record<PdfPaper, [number, number]> = {
  a4: [595.28, 841.89],
  letter: [8.5 * IN, 11 * IN],
  a5: [419.53, 595.28],
  "5x8": [5 * IN, 8 * IN],
  "6x9": [6 * IN, 9 * IN],
};

interface Look {
  family: FontFamily;
  size: number;
  leading: number;
  align: "left" | "justify";
  indent: number;
  /** The first paragraph after a heading or break is indented too. */
  indentFirst: boolean;
  margin: { top: number; bottom: number; inner: number; outer: number };
  break: string;
  chapter: { size: number; before: number; bold: boolean };
}

function look(layout: PdfLayout, paper: PdfPaper): Look {
  const height = PAPER[paper][1];
  if (layout === "manuscript") {
    return {
      family: "source-serif-4",
      size: 12,
      leading: 24,
      align: "left",
      indent: 36,
      indentFirst: true,
      margin: { top: 72, bottom: 72, inner: 72, outer: 72 },
      break: "#",
      chapter: { size: 12, before: 8 * 24, bold: false },
    };
  }
  const small = paper === "5x8";
  const leading = small ? 14 : 15;
  const [top, bottom] = [54, 60];
  // A whole number of lines, so facing pages end level.
  const lines = Math.floor((height - top - bottom) / leading);
  return {
    family: "literata",
    size: small ? 9.75 : 10.5,
    leading,
    align: "justify",
    indent: small ? 13 : 15,
    indentFirst: false,
    margin: { top, bottom: height - top - lines * leading, inner: 54, outer: 43 },
    break: "* * *",
    chapter: { size: 17, before: 5 * leading, bold: true },
  };
}

interface JsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: JsonNode[];
}

/** Text as it can be drawn: composed letters, no control characters, every space a space. */
function tidy(text: string): string {
  return (
    text
      .normalize("NFC")
      .replace(/[\t\r\n\v\f\u2028\u2029]+/g, " ")
      // eslint-disable-next-line no-control-regex -- they are what is removed
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
  );
}

function runsOf(nodes: JsonNode[] | undefined, base: Partial<TextStyle> = {}): Run[] {
  const runs: Run[] = [];
  for (const node of nodes ?? []) {
    if (node.type === "hardBreak") {
      runs.push({ text: "\n", style: { ...PLAIN, ...base } });
      continue;
    }
    if (node.type !== "text" || typeof node.text !== "string") continue;
    const mark = (type: string) => (node.marks ?? []).find((each) => each.type === type);
    const href = safeHref(mark("link")?.attrs?.["href"]);
    runs.push({
      text: tidy(node.text),
      style: {
        bold: base.bold === true || mark("bold") !== undefined,
        italic: base.italic === true ? mark("italic") === undefined : mark("italic") !== undefined,
        underline: mark("underline") !== undefined,
        strike: mark("strike") !== undefined,
        href,
      },
    });
  }
  return runs;
}

const plain = (text: string, style: Partial<TextStyle> = {}): Run[] => [
  { text: tidy(text), style: { ...PLAIN, ...style } },
];

/** One chapter as blocks, ready to be set. */
export function chapterBlocks(
  chapter: DocxAct["chapters"][number],
  options: DocxOptions,
  as: Look,
): Block[] {
  const { size, leading } = as;
  const prose: ProseOptions = {
    purpose: "export",
    includeBeats: options.includeBeats,
    includeExcludedSections: options.includeExcludedSections,
  };
  const heading: Block = {
    runs: plain(chapter.title, { bold: as.chapter.bold }),
    size: as.chapter.size,
    leading: Math.max(leading, as.chapter.size * 1.3),
    align: "center",
    before: as.chapter.before,
    after: leading,
    keepNext: true,
  };
  const blocks: Block[] = [heading];
  if (options.chapterSubtitles && chapter.subtitle) {
    blocks.push({
      runs: plain(chapter.subtitle, { italic: true }),
      size,
      leading,
      align: "center",
      after: leading,
      keepNext: true,
    });
  }
  /** After a heading or a break, a book's paragraph starts at the margin. */
  let fresh = true;
  const divider = () => {
    blocks.push({
      runs: plain(as.break),
      size,
      leading,
      align: "center",
      before: as.leading / 2,
      after: as.leading / 2,
      keepNext: true,
    });
    fresh = true;
  };
  /** Half a line above and below a quote or list (not around one inside another). */
  const apart = (outermost: boolean, write: () => void) => {
    const start = blocks.length;
    write();
    const first = blocks[start];
    const last = blocks.at(-1);
    if (!outermost || !first || !last) return;
    first.before = (first.before ?? 0) + leading / 2;
    last.after = (last.after ?? 0) + leading / 2;
  };
  const walk = (nodes: JsonNode[] | undefined, inset: number, quoted: boolean) => {
    for (const node of nodes ?? []) {
      if (!included(node, prose)) continue;
      switch (node.type) {
        case "paragraph":
          blocks.push({
            runs: runsOf(node.content),
            size,
            leading,
            align: as.align,
            indentLeft: inset,
            indentRight: quoted ? inset : 0,
            first: quoted || (fresh && !as.indentFirst) ? 0 : as.indent,
          });
          fresh = false;
          break;
        case "heading":
          blocks.push({
            runs: runsOf(node.content, { bold: true }),
            size: Number(node.attrs?.["level"] ?? 2) <= 2 ? size + 1.5 : size,
            leading,
            align: "left",
            indentLeft: inset,
            before: leading,
            after: leading / 2,
            keepNext: true,
          });
          fresh = true;
          break;
        case "blockquote":
          apart(inset === 0, () => {
            walk(node.content, inset + as.indent * 1.5, true);
          });
          fresh = true;
          break;
        case "bulletList":
        case "orderedList": {
          let number = Number(node.attrs?.["start"] ?? 1) || 1;
          apart(inset === 0, () => {
            for (const item of node.content ?? []) {
              const at = blocks.length;
              walk(item.content, inset + as.indent + 8, true);
              const start = blocks[at];
              if (start && !start.marker)
                start.marker = node.type === "orderedList" ? `${String(number)}.` : "\u2022";
              number += 1;
            }
          });
          fresh = true;
          break;
        }
        case "horizontalRule":
          divider();
          break;
        case "sceneBeat": {
          const instruction = node.attrs?.["instruction"];
          blocks.push({
            runs: plain(`Beat: ${typeof instruction === "string" ? instruction : ""}`, {
              italic: true,
            }),
            size,
            leading,
            align: "left",
            indentLeft: inset + as.indent,
          });
          break;
        }
        case "manuscriptSection":
          walk(node.content, inset, quoted);
          break;
        default:
          break;
      }
    }
  };
  let written = false;
  for (const scene of chapter.scenes) {
    const start = blocks.length;
    if (written) divider();
    const body = blocks.length;
    if (options.sceneSummaries && scene.summary) {
      for (const text of scene.summary.split(/\n+/).filter((part) => part.trim()))
        blocks.push({ runs: plain(text, { italic: true }), size, leading, align: "left" });
      fresh = true;
    }
    walk((scene.doc as JsonNode).content, 0, false);
    if (blocks.length === body)
      blocks.length = start; // an empty scene needs no break
    else written = true;
  }
  return blocks;
}

interface Part {
  kind: "act" | "chapter";
  title: string;
  pages: Line[][];
  /** Page number of its first page. */
  number: number;
}

/** Lets other requests be answered while a long novel is set. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function manuscriptToPdf(input: PdfInput): Promise<PdfResult> {
  const { meta, whole, acts, options, layout } = input;
  const as = look(layout, input.paper);
  const [pageWidth, pageHeight] = PAPER[input.paper];
  const { margin } = as;
  const width = pageWidth - margin.inner - margin.outer;
  const height = pageHeight - margin.top - margin.bottom;
  const title = tidy(meta.title).trim() || "Untitled";
  const author = tidy(meta.author).trim();
  const fonts = new FontSet(as.family);
  const progress = input.onProgress ?? (() => Promise.resolve());

  const doc = new PDFDocument({
    size: [pageWidth, pageHeight],
    margin: 0,
    font: null,
    autoFirstPage: false,
    lang: languageTag(meta.language),
    displayTitle: true,
    pdfVersion: "1.7",
    info: {
      Title: title,
      ...(author ? { Author: author } : {}),
      Creator: "PoiesisCodex",
      Producer: "PoiesisCodex",
    },
  });
  const chunks: Uint8Array[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on("error", reject);
  });

  const widths = new Map<string, number>();
  const measure: Measure = (text, style, size) => {
    const key = `${style.bold ? "b" : ""}${style.italic ? "i" : ""}|${text}`;
    let unit = widths.get(key);
    if (unit === undefined) {
      unit = 0;
      for (const run of fonts.split(text, style))
        unit += doc.font(run.font).fontSize(1000).widthOfString(run.text);
      widths.set(key, unit);
    }
    return (unit * size) / 1000;
  };

  // ----- setting ------------------------------------------------------------------------------
  const parts: Part[] = [];
  let next = 1;
  const add = (kind: Part["kind"], name: string, blocks: Block[]) => {
    const pages = paginate(blocks, width, height, measure);
    parts.push({ kind, title: tidy(name), pages, number: next });
    next += pages.length;
  };
  const chapterCount = acts.reduce((sum, act) => sum + act.chapters.length, 0);
  let done = 0;
  for (const act of acts) {
    if (options.actTitles && act.title) {
      add("act", act.title, [
        {
          runs: plain(act.title, { bold: as.chapter.bold }),
          size: as.chapter.size + 3,
          leading: (as.chapter.size + 3) * 1.3,
          align: "center",
          before: height * 0.33,
        },
      ]);
    }
    for (const chapter of act.chapters) {
      add("chapter", chapter.title, chapterBlocks(chapter, options, as));
      done += 1;
      await breathe();
      await progress((done / Math.max(1, chapterCount)) * 60);
    }
  }

  // ----- drawing ------------------------------------------------------------------------------
  let physical = 0;
  /** Starts a page and gives the left edge of its text (the inner margin is by the spine). */
  const newPage = (): number => {
    physical += 1;
    doc.addPage();
    return physical % 2 === 1 ? margin.inner : margin.outer;
  };
  const write = (
    text: string,
    x: number,
    y: number,
    size: number,
    style: TextStyle = PLAIN,
    goTo?: string,
  ) => {
    let at = x;
    for (const run of fonts.split(text, style)) {
      doc
        .font(run.font)
        .fontSize(size)
        .text(run.text, at, y, {
          lineBreak: false,
          baseline: "alphabetic",
          ...(style.href ? { link: style.href } : {}),
          ...(goTo ? { goTo } : {}),
        });
      at += doc.widthOfString(run.text);
    }
  };
  const drawLine = (line: Line, left: number, top: number, goTo?: string) => {
    for (const piece of line.pieces) {
      const x = left + piece.x;
      const y = top + line.y;
      write(piece.text, x, y, line.size, piece.style, goTo);
      for (const [on, height] of [
        [piece.style.underline, line.size * 0.14],
        [piece.style.strike, line.size * -0.25],
      ] as const) {
        if (!on) continue;
        doc.lineWidth(line.size / 18);
        doc
          .moveTo(x, y + height)
          .lineTo(x + piece.width, y + height)
          .stroke();
      }
    }
  };
  const place = (
    text: string,
    where: "left" | "center" | "right",
    left: number,
    y: number,
    size: number,
    style: TextStyle = PLAIN,
  ) => {
    // One line only: a long title is cut with an ellipsis, never run off the page.
    let shown = text;
    while (measure(shown, style, size) > width && shown.length > 1)
      shown = `${shown.slice(0, -2).trimEnd()}\u2026`;
    const free = width - measure(shown, style, size);
    write(
      shown,
      left + (where === "left" ? 0 : where === "right" ? free : free / 2),
      y,
      size,
      style,
    );
  };

  if (whole) {
    const left = newPage();
    const block = (
      text: string,
      size: number,
      before: number,
      style: Partial<TextStyle>,
    ): Block => ({
      runs: plain(text, style),
      size,
      leading: size * 1.4,
      align: "center",
      before,
    });
    const lines = paginate(
      [
        block(title, layout === "book" ? 24 : 14, height * 0.3, { bold: true }),
        ...(meta.subtitle ? [block(meta.subtitle, 13, 10, { italic: true })] : []),
        ...(author ? [block(author, 13, 28, {})] : []),
      ],
      width,
      height,
      measure,
    )[0];
    for (const line of lines ?? []) drawLine(line, left, margin.top);
    if (layout === "book") newPage(); // The back of the title page stays empty.
  }

  if (chapterCount > 1) {
    const rowLeading = layout === "book" ? as.leading * 1.2 : 20;
    let left = newPage();
    let y = margin.top;
    place("Contents", "center", left, y + 30, as.chapter.size, { ...PLAIN, bold: true });
    y += 30 + 2 * as.leading;
    const nested = parts.some((part) => part.kind === "act");
    parts.forEach((part, index) => {
      const block: Block = {
        runs: plain(part.title, { bold: part.kind === "act" }),
        size: as.size,
        leading: rowLeading,
        align: "left",
        indentLeft: nested && part.kind === "chapter" ? 14 : 0,
        indentRight: 40,
      };
      const rows = setLines(block, width, measure);
      const gap = part.kind === "act" && index > 0 ? rowLeading / 2 : 0;
      // An act's title stays with its first chapter.
      const keep = part.kind === "act" ? 1 : 0;
      if (y + gap + (rows.length + keep) * rowLeading > margin.top + height) {
        left = newPage();
        y = margin.top;
      } else y += gap;
      rows.forEach((pieces, row) => {
        const baseline = rowLeading * 0.75;
        drawLine({ y: baseline, size: as.size, pieces }, left, y, `part-${String(index)}`);
        if (row === rows.length - 1)
          place(String(part.number), "right", left, y + baseline, as.size);
        y += rowLeading;
      });
    });
  }
  // A book's text starts on a right-hand page, so odd page numbers are always on the right.
  if (layout === "book" && physical % 2 === 1) newPage();

  let act: ReturnType<typeof doc.outline.addItem> | null = null;
  let drawn = 0;
  const total = next - 1;
  for (const [index, part] of parts.entries()) {
    for (const [n, lines] of part.pages.entries()) {
      const left = newPage();
      const number = part.number + n;
      if (n === 0) {
        doc.addNamedDestination(`part-${String(index)}`);
        if (part.kind === "act") act = doc.outline.addItem(part.title);
        else (act ?? doc.outline).addItem(part.title);
      }
      for (const line of lines) drawLine(line, left, margin.top);
      if (layout === "manuscript") {
        const header = [author, title.toUpperCase()].filter(Boolean).join(" / ");
        place(`${header} / ${String(number)}`, "right", left, 42, 10);
      } else if (part.kind === "chapter") {
        if (n > 0) {
          const recto = number % 2 === 1;
          place(recto || !author ? title : author, "center", left, 36, 8.5, {
            ...PLAIN,
            italic: true,
          });
        }
        place(String(number), "center", left, pageHeight - 32, 9);
      }
      drawn += 1;
      if (drawn % 20 === 0) {
        await breathe();
        await progress(60 + (drawn / total) * 38);
      }
    }
  }
  if (physical === 0) {
    const left = newPage();
    place(title, "center", left, margin.top + height * 0.3, 14, { ...PLAIN, bold: true });
  }
  doc.end();
  const data = await finished;
  return {
    data,
    pages: physical,
    missing: [...fonts.missing],
  };
}
