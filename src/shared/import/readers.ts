import {
  ReportBuilder,
  importLink,
  inlineText,
  normalizeInlines,
  type Block,
  type ImportDocument,
  type Inline,
  type InlineMark,
} from "@/shared/import/blocks.ts";
import {
  elements,
  find,
  findAll,
  parseMarkup,
  textOf,
  type Element,
} from "@/shared/import/markup.ts";

// HTML, Markdown and plain-text readers (ADR-107). Each returns the neutral block list and a
// report of what was not kept. Nothing is fetched and nothing is run.

// ----- Text encoding ------------------------------------------------------------------------

/** UTF-8 (with or without BOM), UTF-16 with BOM, otherwise Windows-1252 with a note. */
export function decodeText(bytes: Uint8Array, report?: ReportBuilder): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    report?.note("The file is not UTF-8; it was read as Windows-1252 (Western European).");
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const withMark = (marks: InlineMark[], mark: InlineMark): InlineMark[] =>
  marks.includes(mark) ? marks : [...marks, mark];

// ----- HTML ---------------------------------------------------------------------------------

const HTML_SKIP_SCRIPT = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "form",
  "button",
  "select",
  "textarea",
  "input",
]);
const HTML_SKIP_OBJECT = new Set([
  "iframe",
  "object",
  "embed",
  "video",
  "audio",
  "svg",
  "canvas",
  "math",
  "applet",
  "frame",
  "frameset",
]);
const HTML_SILENT = new Set(["head", "title", "meta", "link", "base"]);
const HTML_CONTAINER = new Set([
  "html",
  "body",
  "div",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "aside",
  "nav",
  "figure",
  "figcaption",
  "address",
  "center",
  "dl",
  "dt",
  "dd",
  "details",
  "summary",
  "fieldset",
  "#root",
]);
const HTML_INLINE_FORMAT = new Set(["font", "span"]);

function styleOf(el: Element): string {
  return (el.attrs.style ?? "").toLowerCase();
}

function centered(el: Element): boolean {
  return (
    (el.attrs.align ?? "").toLowerCase() === "center" || /text-align\s*:\s*center/.test(styleOf(el))
  );
}

function pageBreakBefore(el: Element): boolean {
  return /page-break-before\s*:\s*always|break-before\s*:\s*page/.test(styleOf(el));
}

export function readHtml(source: string): ImportDocument {
  const report = new ReportBuilder("html");
  const root = parseMarkup(source, "html");
  const body = find(root, "body") ?? root;
  // Scripts, styles and forms anywhere (the head included) are counted once, then skipped.
  for (const name of HTML_SKIP_SCRIPT) {
    const found = findAll(root, name).length;
    if (found > 0) report.add("script", name, found);
  }
  let formatting = false;
  const noteFormatting = (el: Element) => {
    if (
      !formatting &&
      (el.attrs.style || el.attrs.color || el.attrs.face || el.attrs.size || el.attrs.align)
    ) {
      formatting = true;
      report.add("formatting");
    }
  };

  const inline = (
    node: Element | string,
    marks: InlineMark[],
    href: string | undefined,
    out: Inline[],
  ) => {
    if (typeof node === "string") {
      out.push(href ? { text: node, marks, href } : { text: node, marks });
      return;
    }
    const name = node.name;
    if (HTML_SKIP_SCRIPT.has(name)) return;
    if (HTML_SKIP_OBJECT.has(name)) {
      report.add("embedded_object", name);
      return;
    }
    if (HTML_SILENT.has(name)) return;
    if (name === "br") {
      out.push({ break: true });
      return;
    }
    if (name === "img") {
      report.add("image", node.attrs.alt || node.attrs.src?.split(/[/?#]/).filter(Boolean).pop());
      if (/^https?:/i.test(node.attrs.src ?? "")) report.add("remote_resource", node.attrs.src);
      return;
    }
    let next = marks;
    let link = href;
    if (name === "strong" || name === "b") next = withMark(next, "bold");
    else if (name === "em" || name === "i" || name === "cite" || name === "dfn" || name === "var")
      next = withMark(next, "italic");
    else if (name === "u" || name === "ins") next = withMark(next, "underline");
    else if (name === "s" || name === "strike" || name === "del") next = withMark(next, "strike");
    else if (name === "code" || name === "kbd" || name === "samp" || name === "tt")
      report.add("code", textOf(node));
    else if (name === "a") {
      const raw = node.attrs.href;
      link = importLink(raw) ?? href;
      if (raw && !importLink(raw) && !raw.startsWith("#")) report.add("link", raw);
    }
    if (HTML_INLINE_FORMAT.has(name) || node.attrs.style) noteFormatting(node);
    // Bold or italic from inline styles (common in word-processor HTML).
    const style = styleOf(node);
    if (/font-weight\s*:\s*(bold|[6-9]00)/.test(style)) next = withMark(next, "bold");
    if (/font-style\s*:\s*italic/.test(style)) next = withMark(next, "italic");
    if (/text-decoration[^;]*underline/.test(style)) next = withMark(next, "underline");
    if (/text-decoration[^;]*line-through/.test(style)) next = withMark(next, "strike");
    for (const child of node.children) inline(child, next, link, out);
  };

  const inlinesOf = (el: Element): Inline[] => {
    const out: Inline[] = [];
    for (const child of el.children) inline(child, [], undefined, out);
    return normalizeInlines(out);
  };

  const blocks = (parent: Element, out: Block[]) => {
    let pending: Inline[] = [];
    const flush = () => {
      const inlines = normalizeInlines(pending);
      if (inlines.length > 0) out.push({ kind: "paragraph", inlines });
      pending = [];
    };
    for (const child of parent.children) {
      if (typeof child === "string") {
        pending.push({ text: child, marks: [] });
        continue;
      }
      const name = child.name;
      const heading = /^h([1-6])$/.exec(name);
      if (heading) {
        flush();
        if (pageBreakBefore(child)) out.push({ kind: "pageBreak" });
        const inlines = inlinesOf(child);
        if (inlines.length > 0) out.push({ kind: "heading", level: Number(heading[1]), inlines });
      } else if (name === "p") {
        flush();
        if (pageBreakBefore(child)) out.push({ kind: "pageBreak" });
        noteFormatting(child);
        // A paragraph that (wrongly) holds blocks: read them as blocks.
        if (
          elements(child).some(
            (e) =>
              e.name === "ul" || e.name === "ol" || e.name === "table" || e.name === "blockquote",
          )
        ) {
          blocks(child, out);
        } else {
          const inlines = inlinesOf(child);
          if (inlines.length > 0)
            out.push({
              kind: "paragraph",
              inlines,
              ...(centered(child) ? { centered: true } : {}),
            });
        }
      } else if (name === "ul" || name === "ol") {
        flush();
        const items: Block[][] = [];
        for (const item of elements(child)) {
          const content: Block[] = [];
          if (item.name === "li") blocks(item, content);
          else if (item.name === "ul" || item.name === "ol")
            blocks({ ...child, children: [item] }, content);
          if (content.length > 0) items.push(content);
        }
        if (items.length > 0) out.push({ kind: "list", ordered: name === "ol", items });
      } else if (name === "blockquote") {
        flush();
        const inner: Block[] = [];
        blocks(child, inner);
        if (inner.length > 0) out.push({ kind: "quote", blocks: inner });
      } else if (name === "hr") {
        flush();
        out.push({ kind: "rule" });
      } else if (name === "pre") {
        flush();
        report.add("code", textOf(child));
        const lines = textOf(child).replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
        const inlines: Inline[] = [];
        lines.forEach((line, i) => {
          if (i > 0) inlines.push({ break: true });
          inlines.push({ text: line, marks: [] });
        });
        const normalized = normalizeInlines(inlines);
        if (normalized.length > 0) out.push({ kind: "paragraph", inlines: normalized });
      } else if (name === "table") {
        flush();
        report.add("table");
        for (const cell of [...findCells(child)]) blocks(cell, out);
      } else if (HTML_SKIP_SCRIPT.has(name)) {
        // Counted above.
      } else if (HTML_SKIP_OBJECT.has(name)) {
        report.add("embedded_object", name);
      } else if (HTML_SILENT.has(name)) {
        // Document metadata: not part of the text.
      } else if (HTML_CONTAINER.has(name) || /^h\d$/.test(name)) {
        flush();
        if (pageBreakBefore(child)) out.push({ kind: "pageBreak" });
        blocks(child, out);
      } else {
        inline(child, [], undefined, pending);
      }
    }
    flush();
  };

  const out: Block[] = [];
  blocks(body, out);
  return { blocks: out, report: report.build() };
}

function* findCells(table: Element): Generator<Element> {
  for (const child of elements(table)) {
    if (child.name === "td" || child.name === "th") yield child;
    else if (child.name !== "table") yield* findCells(child);
  }
}

// ----- Markdown -----------------------------------------------------------------------------

const MD_RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const MD_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const MD_LIST = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const MD_FENCE = /^ {0,3}(`{3,}|~{3,})/;

function indentOf(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (ch === " ") width++;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

/** Inline Markdown: escapes, code, images, links, autolinks, HTML tags, bold, italic, strike. */
export function markdownInlines(
  text: string,
  report: ReportBuilder,
  marks: InlineMark[] = [],
  href?: string,
): Inline[] {
  const out: Inline[] = [];
  const push = (value: string) => {
    if (value) out.push(href ? { text: value, marks, href } : { text: value, marks });
  };
  let plain = "";
  let i = 0;
  const flushPlain = () => {
    push(plain);
    plain = "";
  };
  while (i < text.length) {
    const ch = text[i] as string;
    const rest = text.slice(i);
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1] as string;
      if (next === "\n") {
        flushPlain();
        out.push({ break: true });
        i += 2;
        continue;
      }
      if (/[\\`*_{}[\]()#+\-.!~>|<]/.test(next)) {
        plain += next;
        i += 2;
        continue;
      }
    }
    if (ch === "\n") {
      if (/ {2,}$/.test(plain)) {
        plain = plain.replace(/ +$/, "");
        flushPlain();
        out.push({ break: true });
      } else plain += " ";
      i++;
      continue;
    }
    if (ch === "`") {
      const m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest);
      if (m) {
        flushPlain();
        report.add("code", m[2]);
        push((m[2] as string).trim());
        i += m[0].length;
        continue;
      }
    }
    if (ch === "!" && text[i + 1] === "[") {
      const m =
        /^!\[([^\]]*)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))*)>?(?:\s+["'(][^)]*["')])?\s*\)/.exec(
          rest,
        );
      if (m) {
        flushPlain();
        report.add("image", m[1] || m[2]);
        if (/^https?:/i.test(m[2] ?? "")) report.add("remote_resource", m[2]);
        i += m[0].length;
        continue;
      }
    }
    if (ch === "[") {
      const m =
        /^\[((?:[^[\]\\]|\\.|\[[^\]]*\])*)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))*)>?(?:\s+["'(][^)]*["')])?\s*\)/.exec(
          rest,
        );
      if (m) {
        flushPlain();
        const link = importLink(m[2]);
        if (m[2] && !link && !m[2].startsWith("#")) report.add("link", m[2]);
        out.push(...markdownInlines(m[1] as string, report, marks, link ?? href));
        i += m[0].length;
        continue;
      }
    }
    if (ch === "<") {
      const auto = /^<((?:https?:\/\/|mailto:)[^>\s]+)>/i.exec(rest);
      if (auto) {
        flushPlain();
        const link = importLink(auto[1]);
        out.push(
          link
            ? { text: auto[1] as string, marks, href: link }
            : { text: auto[1] as string, marks },
        );
        i += auto[0].length;
        continue;
      }
      const tag = /^<\/?([a-zA-Z][\w-]*)(?:\s[^<>]*)?\/?>/.exec(rest);
      if (tag) {
        flushPlain();
        if ((tag[1] as string).toLowerCase() === "br") out.push({ break: true });
        else report.add("html", tag[0]);
        i += tag[0].length;
        continue;
      }
    }
    const strong = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest);
    if (strong && (strong[1] === "**" || !/\w/.test(text[i - 1] ?? ""))) {
      flushPlain();
      out.push(...markdownInlines(strong[2] as string, report, withMark(marks, "bold"), href));
      i += strong[0].length;
      continue;
    }
    const strike = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest);
    if (strike) {
      flushPlain();
      out.push(...markdownInlines(strike[1] as string, report, withMark(marks, "strike"), href));
      i += strike[0].length;
      continue;
    }
    const em = /^([*_])(?=[^\s*_])([\s\S]*?[^\s\\])\1(?![*_\w])/.exec(rest);
    if (em && (em[1] === "*" || !/\w/.test(text[i - 1] ?? ""))) {
      flushPlain();
      out.push(...markdownInlines(em[2] as string, report, withMark(marks, "italic"), href));
      i += em[0].length;
      continue;
    }
    plain += ch;
    i++;
  }
  flushPlain();
  return out;
}

interface ListLine {
  indent: number;
  ordered: boolean;
  text: string[];
}

function buildList(items: ListLine[], report: ReportBuilder): Block {
  // Items deeper than the first item's indent nest under the item before them.
  const base = items[0] as ListLine;
  const result: Block[][] = [];
  let i = 0;
  while (i < items.length) {
    const item = items[i] as ListLine;
    const children: ListLine[] = [];
    let j = i + 1;
    while (j < items.length && (items[j] as ListLine).indent > item.indent) {
      children.push(items[j] as ListLine);
      j++;
    }
    const content: Block[] = [];
    const inlines = normalizeInlines(markdownInlines(item.text.join("\n"), report));
    if (inlines.length > 0) content.push({ kind: "paragraph", inlines });
    if (children.length > 0) content.push(buildList(children, report));
    if (content.length > 0) result.push(content);
    i = j;
  }
  return { kind: "list", ordered: base.ordered, items: result };
}

function markdownBlocks(lines: string[], report: ReportBuilder): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length === 0) return;
    const inlines = normalizeInlines(markdownInlines(para.join("\n"), report));
    if (inlines.length > 0) out.push({ kind: "paragraph", inlines });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (line.trim() === "") {
      flush();
      i++;
      continue;
    }
    const fence = MD_FENCE.exec(line);
    if (fence) {
      flush();
      const marker = (fence[1] as string)[0] as string;
      const code: string[] = [];
      i++;
      while (
        i < lines.length &&
        !new RegExp(`^ {0,3}\\${marker}{3,}\\s*$`).test(lines[i] as string)
      ) {
        code.push(lines[i] as string);
        i++;
      }
      i++;
      report.add("code", code.join(" "));
      const inlines: Inline[] = [];
      code.forEach((text, k) => {
        if (k > 0) inlines.push({ break: true });
        inlines.push({ text, marks: [] });
      });
      const normalized = normalizeInlines(inlines);
      if (normalized.length > 0) out.push({ kind: "paragraph", inlines: normalized });
      continue;
    }
    if (para.length > 0 && /^ {0,3}=+[ \t]*$/.test(line)) {
      const inlines = normalizeInlines(markdownInlines(para.join("\n"), report));
      para = [];
      if (inlines.length > 0) out.push({ kind: "heading", level: 1, inlines });
      i++;
      continue;
    }
    if (para.length > 0 && /^ {0,3}-{2,}[ \t]*$/.test(line)) {
      const inlines = normalizeInlines(markdownInlines(para.join("\n"), report));
      para = [];
      if (inlines.length > 0) out.push({ kind: "heading", level: 2, inlines });
      i++;
      continue;
    }
    if (MD_RULE.test(line)) {
      flush();
      out.push({ kind: "rule" });
      i++;
      continue;
    }
    const heading = MD_HEADING.exec(line);
    if (heading) {
      flush();
      const inlines = normalizeInlines(markdownInlines(heading[2] ?? "", report));
      if (inlines.length > 0)
        out.push({ kind: "heading", level: (heading[1] as string).length, inlines });
      i++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      flush();
      const quoted: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i] as string)) {
        quoted.push((lines[i] as string).replace(/^ {0,3}> ?/, ""));
        i++;
      }
      const inner = markdownBlocks(quoted, report);
      if (inner.length > 0) out.push({ kind: "quote", blocks: inner });
      continue;
    }
    const item = MD_LIST.exec(line);
    if (item && (para.length === 0 || indentOf(line) === 0)) {
      flush();
      const items: ListLine[] = [];
      while (i < lines.length) {
        const current = lines[i] as string;
        const m = MD_LIST.exec(current);
        const first = items[0];
        if (
          m &&
          first &&
          indentOf(m[1] as string) <= first.indent &&
          /\d/.test(m[2] as string) !== first.ordered
        ) {
          break;
        }
        if (m) {
          items.push({
            indent: indentOf(m[1] as string),
            ordered: /\d/.test(m[2] as string),
            text: [m[3] as string],
          });
          i++;
          continue;
        }
        if (current.trim() === "") {
          // A blank line continues the list only if the next line is indented or another item.
          const next = lines[i + 1];
          if (next !== undefined && (MD_LIST.test(next) || indentOf(next) >= 2)) {
            i++;
            continue;
          }
          break;
        }
        if (indentOf(current) >= 2 || !MD_RULE.test(current)) {
          if (indentOf(current) === 0 && (MD_HEADING.test(current) || /^ {0,3}>/.test(current)))
            break;
          (items[items.length - 1] as ListLine).text.push(current.trim());
          i++;
          continue;
        }
        break;
      }
      // A different indentation base: normalise to the smallest indent.
      const min = Math.min(...items.map((x) => x.indent));
      for (const x of items) x.indent -= min;
      out.push(buildList(items, report));
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return out;
}

export function readMarkdown(source: string): ImportDocument {
  const report = new ReportBuilder("markdown");
  // Front matter (--- … --- at the very start) is metadata, not text.
  let text = source.replace(/\r\n?/g, "\n");
  const front = /^---\n[\s\S]*?\n(?:---|\.\.\.)\n/.exec(text);
  if (front) {
    text = text.slice(front[0].length);
    report.note("Front matter at the start of the file was left out.");
  }
  return { blocks: markdownBlocks(text.split("\n"), report), report: report.build() };
}

// ----- Plain text ---------------------------------------------------------------------------

const TEXT_HEADING = /^(prologue|epilogue|interlude|chapter|part|book)\b.{0,70}$/i;

export function readText(source: string): ImportDocument {
  const report = new ReportBuilder("text");
  const text = source.replace(/\r\n?/g, "\n").replace(/\f/g, "\n\f\n");
  const hasBlankLines = /\n[ \t]*\n/.test(text);
  const groups = hasBlankLines ? text.split(/\n[ \t]*\n/) : text.split("\n");
  const out: Block[] = [];
  for (const group of groups) {
    const lines = group.split("\n").map((line) => line.replace(/[ \t]+$/, ""));
    const filtered = lines.filter((line) => line.trim() !== "");
    if (filtered.length === 0) continue;
    if (filtered.length === 1 && (filtered[0] as string).trim() === "\f") {
      out.push({ kind: "pageBreak" });
      continue;
    }
    const first = (filtered[0] as string).trim();
    if (filtered.length === 1 && TEXT_HEADING.test(first)) {
      const level = /^(part|book)\b/i.test(first) ? 1 : 2;
      out.push({ kind: "heading", level, inlines: [{ text: first, marks: [] }] });
      continue;
    }
    const inlines: Inline[] = [];
    filtered.forEach((line, i) => {
      if (i > 0) inlines.push({ break: true });
      inlines.push({ text: line.replace(/\f/g, ""), marks: [] });
    });
    const normalized = normalizeInlines(inlines);
    if (normalized.length > 0) out.push({ kind: "paragraph", inlines: normalized });
  }
  if (out.some((block) => block.kind === "paragraph" && block.inlines.some((x) => "break" in x))) {
    report.note("Line breaks inside paragraphs were kept as they are in the file.");
  }
  return { blocks: out, report: report.build() };
}

export { inlineText };
