// In-app Help (ADR-118, UI-014): the user guide (docs/USER_GUIDE.md) parsed into plain
// data, so the app shows the same words without ever rendering HTML from a file. Only the
// Markdown the guide uses is understood: headings, paragraphs, lists, tables, and inline
// bold, italics, code and links (shown as their text). Kept free of imports and path
// aliases so the generator script can run it directly.

export type HelpInline =
  | { t: "text"; v: string }
  | { t: "strong"; v: string }
  | { t: "em"; v: string }
  | { t: "code"; v: string };

export type HelpBlock =
  | { kind: "p"; inline: HelpInline[] }
  | { kind: "h"; inline: HelpInline[] }
  | { kind: "list"; ordered: boolean; items: HelpInline[][] }
  | { kind: "table"; head: HelpInline[][]; rows: HelpInline[][][] };

export interface HelpSection {
  /** Stable anchor from the heading text, e.g. "planning-acts-chapters-and-scenes". */
  id: string;
  title: string;
  blocks: HelpBlock[];
  /** Plain text of the section, lower-cased, for search. */
  search: string;
}

export function slug(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Inline Markdown → runs. Links keep their text only; no URL is ever followed. */
export function parseInline(source: string): HelpInline[] {
  const text = source.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  const out: HelpInline[] = [];
  const pattern = /\*\*(.+?)\*\*|`([^`]+)`|(?<![\w*])_(.+?)_(?!\w)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    if (index > last) out.push({ t: "text", v: text.slice(last, index) });
    if (match[1] !== undefined) out.push({ t: "strong", v: match[1].replace(/`/g, "") });
    else if (match[2] !== undefined) out.push({ t: "code", v: match[2] });
    else if (match[3] !== undefined) out.push({ t: "em", v: match[3] });
    last = index + match[0].length;
  }
  if (last < text.length) out.push({ t: "text", v: text.slice(last) });
  return out;
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function plain(blocks: HelpBlock[]): string {
  const runs = (inline: HelpInline[]) => inline.map((run) => run.v).join("");
  return blocks
    .map((block) =>
      block.kind === "list"
        ? block.items.map(runs).join(" ")
        : block.kind === "table"
          ? [...block.head, ...block.rows.flat()].map(runs).join(" ")
          : runs(block.inline),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Sections are the guide's `##` headings; `###` headings become headings inside them.
 * Text before the first `##` becomes "About this guide", without the status line.
 */
export function parseGuide(markdown: string): HelpSection[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const sections: { title: string; blocks: HelpBlock[] }[] = [
    { title: "About PoiesisCodex", blocks: [] },
  ];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let table: string[][] | null = null;
  const current = () => sections[sections.length - 1] ?? { title: "", blocks: [] };
  const flush = () => {
    if (paragraph.length > 0) {
      current().blocks.push({ kind: "p", inline: parseInline(paragraph.join(" ")) });
      paragraph = [];
    }
    if (list) {
      current().blocks.push({
        kind: "list",
        ordered: list.ordered,
        items: list.items.map(parseInline),
      });
      list = null;
    }
    if (table) {
      const [head = [], , ...rows] = table;
      current().blocks.push({
        kind: "table",
        head: head.map(parseInline),
        rows: rows.map((row) => row.map(parseInline)),
      });
      table = null;
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^#\s/.test(line)) continue;
    if (/^Status:/.test(line) && sections.length === 1) continue;
    const h2 = /^##\s+(.*)$/.exec(line);
    if (h2) {
      flush();
      sections.push({ title: (h2[1] ?? "").trim(), blocks: [] });
      continue;
    }
    const h3 = /^#{3,}\s+(.*)$/.exec(line);
    if (h3) {
      flush();
      current().blocks.push({ kind: "h", inline: parseInline((h3[1] ?? "").trim()) });
      continue;
    }
    if (line.startsWith("|")) {
      if (paragraph.length > 0 || list) flush();
      table ??= [];
      table.push(cells(line));
      continue;
    }
    if (table) flush();
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      const ordered = numbered !== null;
      if (paragraph.length > 0 || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(((bullet ?? numbered)?.[1] ?? "").trim());
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (list && /^\s{2,}\S/.test(raw)) {
      // A continuation line of the last list item.
      const lastIndex = list.items.length - 1;
      list.items[lastIndex] = `${list.items[lastIndex] ?? ""} ${line.trim()}`;
      continue;
    }
    if (list) flush();
    paragraph.push(line.trim());
  }
  flush();
  const used = new Set<string>();
  return sections
    .filter((section) => section.blocks.length > 0)
    .map((section) => {
      let id = slug(section.title) || "section";
      while (used.has(id)) id += "-more";
      used.add(id);
      return {
        id,
        title: section.title,
        blocks: section.blocks,
        search: `${section.title.toLowerCase()} ${plain(section.blocks)}`,
      };
    });
}
