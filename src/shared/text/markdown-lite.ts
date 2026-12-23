// A small Markdown reader for AI answers (ADR-099, WSH-005). It produces a plain tree that is
// rendered as React elements: no HTML is ever produced or inserted, nothing is executed, and
// only http/https links become links. Anything it does not understand stays text.

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; children: Inline[] };

export type Block =
  | { type: "heading"; level: 1 | 2 | 3; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  | { type: "quote"; children: Inline[] }
  | { type: "list"; ordered: boolean; items: Inline[][] }
  | { type: "code"; text: string }
  | { type: "rule" };

const SAFE_LINK = /^https?:\/\/[^\s<>"']+$/i;

/** Only http(s) URLs are links; everything else is shown as text. */
export function safeHref(href: string): string | null {
  const trimmed = href.trim();
  if (!SAFE_LINK.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function parseInline(source: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ type: "text", text });
    text = "";
  };
  let i = 0;
  while (i < source.length) {
    const rest = source.slice(i);
    if (rest.startsWith("`")) {
      const end = source.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        out.push({ type: "code", text: source.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (depth < 4 && (rest.startsWith("**") || rest.startsWith("__"))) {
      const mark = rest.slice(0, 2);
      const end = source.indexOf(mark, i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: "strong", children: parseInline(source.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }
    if (depth < 4 && (rest.startsWith("*") || rest.startsWith("_")) && !/^[*_]\s/.test(rest)) {
      const mark = rest.charAt(0);
      const end = source.indexOf(mark, i + 1);
      if (end > i + 1 && source.charAt(end - 1) !== " ") {
        flush();
        out.push({ type: "em", children: parseInline(source.slice(i + 1, end), depth + 1) });
        i = end + 1;
        continue;
      }
    }
    if (rest.startsWith("[")) {
      const match = /^\[([^\]\n]{1,500})\]\(([^)\s]{1,2000})\)/.exec(rest);
      if (match) {
        const href = safeHref(match[2] ?? "");
        flush();
        const children = parseInline(match[1] ?? "", depth + 1);
        if (href) out.push({ type: "link", href, children });
        else out.push(...children, { type: "text", text: ` (${match[2] ?? ""})` });
        i += match[0].length;
        continue;
      }
    }
    text += source.charAt(i);
    i++;
  }
  flush();
  return out;
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: "paragraph", children: parseInline(paragraph.join(" ")) });
      paragraph = [];
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      endParagraph();
      const code: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        code.push(lines[i] ?? "");
        i++;
      }
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    if (!trimmed) {
      endParagraph();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      endParagraph();
      const level = Math.min(3, heading[1]?.length ?? 1) as 1 | 2 | 3;
      blocks.push({ type: "heading", level, children: parseInline(heading[2] ?? "") });
      continue;
    }
    if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
      endParagraph();
      blocks.push({ type: "rule" });
      continue;
    }
    if (trimmed.startsWith(">")) {
      endParagraph();
      const quoted: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoted.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i++;
      }
      i--;
      blocks.push({ type: "quote", children: parseInline(quoted.join(" ")) });
      continue;
    }
    const bullet = /^[-*+]\s+(.*)$/;
    const numbered = /^\d{1,4}[.)]\s+(.*)$/;
    if (bullet.test(trimmed) || numbered.test(trimmed)) {
      endParagraph();
      const ordered = numbered.test(trimmed);
      const pattern = ordered ? numbered : bullet;
      const items: Inline[][] = [];
      while (i < lines.length) {
        const current = (lines[i] ?? "").trim();
        const item = pattern.exec(current);
        if (item) items.push(parseInline(item[1] ?? ""));
        else if (current && items.length > 0 && /^\s+/.test(lines[i] ?? "")) {
          const last = items[items.length - 1];
          last?.push({ type: "text", text: " " }, ...parseInline(current));
        } else break;
        i++;
      }
      i--;
      blocks.push({ type: "list", ordered, items });
      continue;
    }
    paragraph.push(trimmed);
  }
  endParagraph();
  return blocks;
}
