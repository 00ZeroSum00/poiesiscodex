// The neutral form every import reader produces (ADR-107). It holds only what the editor can
// keep; everything else is counted in the report. Imported text is data, never instructions.

export type ImportFormat = "docx" | "html" | "markdown" | "text";

export const IMPORT_FORMATS: readonly ImportFormat[] = ["docx", "html", "markdown", "text"];

export type InlineMark = "bold" | "italic" | "underline" | "strike";

export interface TextRun {
  text: string;
  marks: InlineMark[];
  /** An allowed absolute link (http, https, mailto). */
  href?: string;
}

export type Inline = TextRun | { break: true };

export type Block =
  | { kind: "heading"; level: number; inlines: Inline[] }
  | { kind: "paragraph"; inlines: Inline[]; centered?: boolean }
  | { kind: "list"; ordered: boolean; items: Block[][] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "rule" }
  | { kind: "pageBreak" };

/** What was found but not kept (or kept in a simpler form). Counts and short examples only. */
export interface UnsupportedItem {
  kind: UnsupportedKind;
  count: number;
  /** Up to three short examples (names, alt text, link targets), already trimmed. */
  examples: string[];
}

export type UnsupportedKind =
  | "image"
  | "table"
  | "footnote"
  | "comment"
  | "tracked_change"
  | "field"
  | "text_box"
  | "embedded_object"
  | "macro"
  | "remote_resource"
  | "script"
  | "code"
  | "link"
  | "html"
  | "formatting"
  | "heading_level";

export const UNSUPPORTED_LABEL: Record<UnsupportedKind, string> = {
  image: "Images (not imported; the original file keeps them)",
  table: "Tables (their text is kept as paragraphs)",
  footnote: "Footnotes and endnotes (not imported)",
  comment: "Comments (not imported)",
  tracked_change: "Tracked changes (insertions kept, deletions left out)",
  field: "Fields such as page numbers or dates (their shown text is kept)",
  text_box: "Text boxes and shapes (not imported)",
  embedded_object: "Embedded objects (not imported)",
  macro: "Macros (never run, not imported)",
  remote_resource: "Remote resources (never fetched)",
  script: "Scripts, styles and forms (removed)",
  code: "Code (kept as plain text)",
  link: "Links that are not web or email addresses (their text is kept)",
  html: "HTML inside Markdown (its text is kept)",
  formatting: "Fonts, sizes, colours and alignment (not kept)",
  heading_level: "Heading levels below 6 (kept as level 6)",
};

export interface ImportReport {
  format: ImportFormat;
  unsupported: UnsupportedItem[];
  /** Plain-language notes, e.g. the text encoding used. */
  notes: string[];
}

export interface ImportDocument {
  blocks: Block[];
  report: ImportReport;
}

/** Collects unsupported content while a reader runs. */
export class ReportBuilder {
  private items = new Map<UnsupportedKind, UnsupportedItem>();
  readonly notes: string[] = [];

  private readonly format: ImportFormat;

  constructor(format: ImportFormat) {
    this.format = format;
  }

  add(kind: UnsupportedKind, example?: string, count = 1): void {
    const item = this.items.get(kind) ?? { kind, count: 0, examples: [] };
    item.count += count;
    const sample = example?.replace(/\s+/g, " ").trim().slice(0, 80);
    if (sample && item.examples.length < 3 && !item.examples.includes(sample)) {
      item.examples.push(sample);
    }
    this.items.set(kind, item);
  }

  note(text: string): void {
    if (!this.notes.includes(text)) this.notes.push(text);
  }

  build(): ImportReport {
    return { format: this.format, unsupported: [...this.items.values()], notes: this.notes };
  }
}

/** Absolute http, https or mailto links only; anything else keeps its text without a link. */
export function importLink(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const href = raw.trim();
  if (!/^(https?:\/\/|mailto:)/i.test(href) || href.length > 2000) return undefined;
  try {
    const url = new URL(href);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The plain text of some inlines (for titles, marker detection and word counts). */
export function inlineText(inlines: Inline[]): string {
  return inlines.map((inline) => ("break" in inline ? " " : inline.text)).join("");
}

/** Joins adjacent runs with the same marks and link, and trims edge whitespace. */
export function normalizeInlines(inlines: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const inline of inlines) {
    if ("break" in inline) {
      out.push(inline);
      continue;
    }
    if (inline.text === "") continue;
    const last = out[out.length - 1];
    if (
      last &&
      !("break" in last) &&
      last.href === inline.href &&
      last.marks.length === inline.marks.length &&
      last.marks.every((mark) => inline.marks.includes(mark))
    ) {
      last.text += inline.text;
    } else {
      out.push({ ...inline, marks: [...inline.marks].sort() });
    }
  }
  // Collapse runs of whitespace to single spaces, then trim the ends of the paragraph.
  for (const inline of out)
    if (!("break" in inline)) inline.text = inline.text.replace(/[ \t\r\n\f]+/g, " ");
  const first = out[0];
  if (first && !("break" in first)) first.text = first.text.replace(/^ +/, "");
  const last = out[out.length - 1];
  if (last && !("break" in last)) last.text = last.text.replace(/ +$/, "");
  while (out[0] && "break" in out[0]) out.shift();
  while (out.length > 0 && "break" in (out[out.length - 1] as Inline)) out.pop();
  return out.filter((inline) => "break" in inline || inline.text !== "");
}
