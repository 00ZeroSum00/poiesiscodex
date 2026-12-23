import "server-only";
import type * as PdfJsModule from "pdfjs-dist/legacy/build/pdf.mjs";
import { existsSync } from "node:fs";
import path from "node:path";
import { ApiError } from "@/server/http/errors.ts";
import { ImportFileError } from "@/server/services/import/docx.ts";
import { readImport } from "@/server/services/import/import.ts";
import type { Block, Inline } from "@/shared/import/blocks.ts";
import {
  PASSAGE_TARGET_CHARS,
  RESEARCH_MAX_CHARS,
  RESEARCH_MAX_PAGES,
  RESEARCH_MAX_SECONDS,
  type ResearchFormat,
} from "@/shared/schemas/research.ts";

// Text extraction for research documents (ADR-123), run by the job worker. The text is data:
// it is stored and searched, never interpreted. PDFs are read with pdfjs-dist for their text
// layer only: no fonts are loaded, no scripts run (pdfjs 6 has no eval path), XFA is off and
// nothing is fetched; character maps come from the package's own files on disk. Other
// formats use the Phase 11 import readers.

export interface ExtractedPassage {
  page: number | null;
  section: string;
  text: string;
}

export interface Extraction {
  passages: ExtractedPassage[];
  pageCount: number | null;
  charCount: number;
  /** What was left out because of a limit, or "" when everything was read. */
  note: string;
}

/** A problem with the file itself: shown to the author; retrying won't help. */
export class ExtractionError extends Error {}

// ----- Passages -----------------------------------------------------------------------------

/** Cuts text into passages near the target length, at a sentence end or a space. */
export function cutPassages(text: string, target = PASSAGE_TARGET_CHARS): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const out: string[] = [];
  let rest = clean;
  while (rest.length > target * 1.25) {
    const window = rest.slice(0, Math.floor(target * 1.25));
    let cut = -1;
    for (const match of window.matchAll(/[.!?…]["'”’)\]]?\s/g)) {
      const end = match.index + match[0].length;
      if (end >= target * 0.6) cut = end;
    }
    if (cut < 0) cut = window.lastIndexOf(" ", target);
    if (cut <= 0) cut = target;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

class Collector {
  readonly passages: ExtractedPassage[] = [];
  chars = 0;
  full = false;

  /** Adds text; returns false once the character limit is reached. */
  add(page: number | null, section: string, text: string): boolean {
    for (const piece of cutPassages(text)) {
      if (this.chars + piece.length > RESEARCH_MAX_CHARS) {
        this.full = true;
        return false;
      }
      this.passages.push({ page, section, text: piece });
      this.chars += piece.length;
    }
    return true;
  }
}

const fmt = (n: number) => n.toLocaleString("en-GB");

function limitNote(collector: Collector, pages?: { read: number; total: number }): string {
  const notes: string[] = [];
  if (pages && pages.read < pages.total)
    notes.push(`Only the first ${fmt(pages.read)} of ${fmt(pages.total)} pages were read.`);
  if (collector.full)
    notes.push(
      `Text stops after ${fmt(RESEARCH_MAX_CHARS)} characters; the rest is not searchable.`,
    );
  return notes.join(" ");
}

// ----- Word, Markdown, HTML, text -------------------------------------------------------------

function inlineText(inlines: Inline[]): string {
  return inlines.map((inline) => ("text" in inline ? inline.text : " ")).join("");
}

function blockText(block: Block): string {
  switch (block.kind) {
    case "heading":
    case "paragraph":
      return inlineText(block.inlines);
    case "list":
      return block.items.map((item) => item.map(blockText).join(" ")).join(" ");
    case "quote":
      return block.blocks.map(blockText).join(" ");
    default:
      return "";
  }
}

function fromBlocks(blocks: Block[], deadline: number): Extraction {
  const collector = new Collector();
  const headings: string[] = [];
  let buffer: string[] = [];
  let section = "";
  const flush = () => {
    const ok = collector.add(null, section, buffer.join("\n"));
    buffer = [];
    return ok;
  };
  for (const block of blocks) {
    if (Date.now() > deadline) throw new ExtractionError(tooLong());
    if (block.kind === "heading") {
      if (!flush()) break;
      const level = Math.min(Math.max(block.level, 1), 6);
      headings.length = level - 1;
      headings[level - 1] = inlineText(block.inlines).replace(/\s+/g, " ").trim();
      section = headings.filter(Boolean).join(" › ").slice(0, 500);
      continue;
    }
    const text = blockText(block).trim();
    if (!text) continue;
    buffer.push(text);
    if (buffer.join(" ").length >= PASSAGE_TARGET_CHARS && !flush()) break;
  }
  if (!collector.full) flush();
  return {
    passages: collector.passages,
    pageCount: null,
    charCount: collector.chars,
    note: limitNote(collector),
  };
}

const tooLong = () =>
  `Reading the text took longer than ${String(RESEARCH_MAX_SECONDS)} seconds, so it was stopped. The file is kept and can still be downloaded.`;

// ----- PDF ------------------------------------------------------------------------------------

type PdfJs = typeof PdfJsModule;
let pdfjsModule: Promise<PdfJs> | null = null;

/** Loads pdfjs once, with its worker code in this thread (no separate worker file). */
function loadPdfJs(): Promise<PdfJs> {
  pdfjsModule ??= (async () => {
    const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return import("pdfjs-dist/legacy/build/pdf.mjs");
  })();
  return pdfjsModule;
}

/**
 * The package's character maps, as a folder path ending in "/" (pdfjs reads them with
 * fs.readFile in Node; never fetched). Found from the working folder: the bundler would turn
 * `require.resolve` into a module number, and the standalone build ships
 * node_modules/pdfjs-dist/cmaps next to server.js.
 */
export function pdfCMapDir(): string | undefined {
  const dir = path.join(
    /* turbopackIgnore: true */ process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "cmaps",
  );
  return existsSync(dir) ? `${dir.split(path.sep).join("/")}/` : undefined;
}

function pdfError(error: unknown): ExtractionError | null {
  const name = (error as { name?: string } | null)?.name ?? "";
  if (name === "PasswordException")
    return new ExtractionError(
      "This PDF is protected with a password. Save a copy without the password and add that instead.",
    );
  if (name === "InvalidPDFException" || name === "FormatError")
    return new ExtractionError("This PDF is damaged or not a PDF, so its text can't be read.");
  return null;
}

async function withDeadline<T>(work: Promise<T>, deadline: number, onTimeout: () => void) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        onTimeout();
        reject(new ExtractionError(tooLong()));
      },
      Math.max(0, deadline - Date.now()),
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function fromPdf(bytes: Buffer, deadline: number): Promise<Extraction> {
  const pdfjs = await loadPdfJs();
  const maps = pdfCMapDir();
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    ...(maps ? { cMapUrl: maps, cMapPacked: true } : {}),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    useWasm: false,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    stopAtErrors: false,
  });
  const stop = () => {
    void task.destroy();
  };
  try {
    const doc = await withDeadline(task.promise, deadline, stop);
    const total = doc.numPages;
    const read = Math.min(total, RESEARCH_MAX_PAGES);
    const collector = new Collector();
    for (let number = 1; number <= read; number++) {
      const page = await withDeadline(doc.getPage(number), deadline, stop);
      const content = await withDeadline(page.getTextContent(), deadline, stop);
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        text += item.str + (item.hasEOL ? "\n" : "");
      }
      page.cleanup();
      // Hyphenated line ends are joined ("harb-\nour" → "harbour").
      if (!collector.add(number, "", text.replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2"))) break;
    }
    return {
      passages: collector.passages,
      pageCount: total,
      charCount: collector.chars,
      note: limitNote(collector, { read, total }),
    };
  } catch (error) {
    throw pdfError(error) ?? error;
  } finally {
    stop();
  }
}

// ----- Entry point ----------------------------------------------------------------------------

/** Extracts a document's text into passages, within the page, character and time limits. */
export async function extractResearchText(
  bytes: Buffer,
  format: ResearchFormat,
  now = Date.now(),
): Promise<Extraction> {
  const deadline = now + RESEARCH_MAX_SECONDS * 1000;
  if (format === "pdf") return fromPdf(bytes, deadline);
  try {
    return fromBlocks(readImport(bytes, format).blocks, deadline);
  } catch (error) {
    // readImport reports unreadable files as invalid-request API errors.
    if (error instanceof ImportFileError || error instanceof ApiError)
      throw new ExtractionError(error.message);
    throw error;
  }
}
