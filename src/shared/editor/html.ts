import { included, type ProseOptions } from "@/shared/text/word-count.ts";
import type { ExportOptions } from "@/shared/editor/markdown.ts";

// HTML from manuscript JSON (IO-009, ADR-110). One standalone page: every piece of text is
// escaped, there are no scripts, styles are inline and only web and email links are kept,
// opened without passing the page on. Beats and excluded sections follow the same options as
// the other formats.

interface JsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: JsonNode[];
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A novel's language as a tag files can carry; English when it isn't one. */
export function languageTag(value: string): string {
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value) ? value : "en";
}

/** Only web and email links leave the app in a file. */
export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export interface HtmlOptions extends ExportOptions {
  /** Write XHTML (for EPUB): every element is closed. */
  xhtml?: boolean;
  /** The level of a scene's own largest heading (4 on a web page, below act and chapter). */
  topHeading?: 2 | 4;
}

function proseOptions(options: HtmlOptions): ProseOptions {
  return {
    purpose: "export",
    ...(options.includeBeats === undefined ? {} : { includeBeats: options.includeBeats }),
    ...(options.includeExcludedSections === undefined
      ? {}
      : { includeExcludedSections: options.includeExcludedSections }),
  };
}

function inlineHtml(nodes: JsonNode[] | undefined, options: HtmlOptions): string {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === "hardBreak") return options.xhtml ? "<br/>" : "<br>";
      if (node.type !== "text" || typeof node.text !== "string") return "";
      let html = escapeHtml(node.text);
      const marks = node.marks ?? [];
      const has = (type: string) => marks.some((mark) => mark.type === type);
      if (has("highlight")) html = `<mark>${html}</mark>`;
      if (has("strike")) html = `<s>${html}</s>`;
      if (has("underline")) html = `<u>${html}</u>`;
      if (has("italic")) html = `<em>${html}</em>`;
      if (has("bold")) html = `<strong>${html}</strong>`;
      const href = safeHref(marks.find((mark) => mark.type === "link")?.attrs?.href);
      if (href) html = `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${html}</a>`;
      return html;
    })
    .join("");
}

function blocksToHtml(nodes: JsonNode[] | undefined, options: HtmlOptions): string[] {
  const out: string[] = [];
  for (const node of nodes ?? []) {
    if (!included(node, proseOptions(options))) continue;
    switch (node.type) {
      case "paragraph":
        out.push(`<p>${inlineHtml(node.content, options)}</p>`);
        break;
      case "heading": {
        // Scene headings sit below the chapter heading (h3), so they start at h4.
        const top = options.topHeading ?? 4;
        const level = Math.min(6, Math.max(top, Number(node.attrs?.level ?? 2) + top - 2));
        out.push(`<h${String(level)}>${inlineHtml(node.content, options)}</h${String(level)}>`);
        break;
      }
      case "blockquote":
        out.push(`<blockquote>${blocksToHtml(node.content, options).join("")}</blockquote>`);
        break;
      case "bulletList":
      case "orderedList": {
        const tag = node.type === "orderedList" ? "ol" : "ul";
        const items = (node.content ?? [])
          .map((item) => `<li>${blocksToHtml(item.content, options).join("")}</li>`)
          .join("");
        out.push(`<${tag}>${items}</${tag}>`);
        break;
      }
      case "horizontalRule":
        out.push('<p class="break" aria-hidden="true">* * *</p>');
        break;
      case "sceneBeat": {
        const instruction = node.attrs?.instruction;
        out.push(
          `<aside class="beat"><strong>Beat:</strong> ${escapeHtml(typeof instruction === "string" ? instruction : "")}</aside>`,
        );
        break;
      }
      case "manuscriptSection":
        out.push(...blocksToHtml(node.content, options));
        break;
      default:
        break;
    }
  }
  return out;
}

/** One scene's prose as HTML fragments. */
export function docToHtml(doc: unknown, options: HtmlOptions = {}): string {
  return blocksToHtml((doc as JsonNode).content, options).join("\n");
}

export interface HtmlExportOptions extends ExportOptions {
  actTitles?: boolean;
  chapterSubtitles?: boolean;
  sceneSummaries?: boolean;
}

export interface HtmlExportAct {
  title: string;
  chapters: {
    title: string;
    subtitle?: string;
    scenes: { title: string; summary?: string; doc: unknown }[];
  }[];
}

export interface HtmlExportMeta {
  title: string;
  subtitle: string;
  author: string;
  language: string;
}

const STYLE = `body{max-width:40rem;margin:3rem auto;padding:0 1.25rem;font:1.0625rem/1.65 Georgia,"Times New Roman",serif;color:#1f1d1a;background:#fff}
h1,h2,h3{font-weight:600;line-height:1.25}h1{text-align:center;margin-bottom:.25rem}
.subtitle,.author{text-align:center;margin:.25rem 0}.author{margin-bottom:3rem}
h2{margin-top:3rem;text-align:center}h3{margin-top:2.5rem}.chapter-subtitle{font-style:italic;margin-top:-.5rem}
.summary{font-style:italic;color:#555}.break{text-align:center;letter-spacing:.3em}
.beat{border-left:3px solid #999;padding-left:.75rem;color:#555}blockquote{margin-left:1.5rem}
@media print{body{margin:0;max-width:none}h2{break-before:page}}`;

/** A whole manuscript (or part of one) as a standalone HTML page. */
export function manuscriptToHtml(
  meta: HtmlExportMeta,
  acts: HtmlExportAct[],
  options: HtmlExportOptions = {},
): string {
  const body: string[] = [];
  if (meta.title) body.push(`<h1>${escapeHtml(meta.title)}</h1>`);
  if (meta.title && meta.subtitle)
    body.push(`<p class="subtitle">${escapeHtml(meta.subtitle)}</p>`);
  if (meta.title && meta.author) body.push(`<p class="author">${escapeHtml(meta.author)}</p>`);
  const showActs = options.actTitles ?? true;
  for (const act of acts) {
    if (showActs && (acts.length > 1 || act.title)) body.push(`<h2>${escapeHtml(act.title)}</h2>`);
    for (const chapter of act.chapters) {
      body.push(`<section>`, `<h3>${escapeHtml(chapter.title)}</h3>`);
      if ((options.chapterSubtitles ?? true) && chapter.subtitle) {
        body.push(`<p class="chapter-subtitle">${escapeHtml(chapter.subtitle)}</p>`);
      }
      const scenes = chapter.scenes
        .map((scene) => {
          const parts: string[] = [];
          if (options.sceneSummaries && scene.summary) {
            parts.push(`<p class="summary">${escapeHtml(scene.summary)}</p>`);
          }
          const prose = docToHtml(scene.doc, options);
          if (prose) parts.push(prose);
          return parts.join("\n");
        })
        .filter((html) => html.length > 0);
      body.push(scenes.join('\n<p class="break" aria-hidden="true">* * *</p>\n'), `</section>`);
    }
  }
  const lang = languageTag(meta.language);
  const title = escapeHtml(meta.title || acts[0]?.chapters[0]?.title || "Manuscript");
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="PoiesisCodex">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
${body.filter((part) => part.length > 0).join("\n")}
</body>
</html>
`;
}
