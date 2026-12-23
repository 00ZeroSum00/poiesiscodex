import { included, type ProseOptions } from "@/shared/text/word-count.ts";

// Markdown and plain text from manuscript JSON (MAN-020, MP§11 P4). Used by the server's
// export and by the browser to save unsent text when the server cannot be reached, so both
// produce exactly the same file. Beats and excluded sections are left out unless asked for.

interface JsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: JsonNode[];
}

function instructionOf(node: JsonNode): string {
  const value = node.attrs?.instruction;
  return typeof value === "string" ? value : "";
}

export interface ExportOptions {
  includeBeats?: boolean;
  includeExcludedSections?: boolean;
}

function proseOptions(options: ExportOptions): ProseOptions {
  return { purpose: "export", ...options };
}

/** Escapes characters that would otherwise turn text into Markdown syntax. */
export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_[\]<>~|])/g, "\\$1");
}

function escapeLineStart(line: string): string {
  return line.replace(/^(\s*)([#>+-]|\d+[.)])(\s)/, "$1\\$2$3");
}

function inlineMarkdown(nodes: JsonNode[] | undefined): string {
  if (!nodes) return "";
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "  \n";
      if (node.type !== "text" || typeof node.text !== "string") return "";
      let text = escapeMarkdown(node.text);
      const marks = node.marks ?? [];
      const has = (type: string) => marks.some((mark) => mark.type === type);
      if (has("bold")) text = `**${text}**`;
      if (has("italic")) text = `*${text}*`;
      if (has("strike")) text = `~~${text}~~`;
      const link = marks.find((mark) => mark.type === "link");
      const href = link?.attrs?.href;
      if (typeof href === "string" && href)
        text = `[${text}](${href.replace(/[()\s]/g, encodeURIComponent)})`;
      return text;
    })
    .join("");
}

function inlineText(nodes: JsonNode[] | undefined): string {
  if (!nodes) return "";
  return nodes
    .map((node) =>
      node.type === "hardBreak" ? "\n" : node.type === "text" ? (node.text ?? "") : "",
    )
    .join("");
}

function blocksToMarkdown(nodes: JsonNode[] | undefined, options: ExportOptions): string[] {
  const out: string[] = [];
  for (const node of nodes ?? []) {
    if (!included(node, proseOptions(options))) continue;
    switch (node.type) {
      case "paragraph": {
        const text = inlineMarkdown(node.content);
        out.push(text ? escapeLineStart(text) : "");
        break;
      }
      case "heading": {
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 2)));
        out.push(`${"#".repeat(level)} ${inlineMarkdown(node.content)}`);
        break;
      }
      case "blockquote":
        out.push(
          blocksToMarkdown(node.content, options)
            .join("\n\n")
            .split("\n")
            .map((line) => (line ? `> ${line}` : ">"))
            .join("\n"),
        );
        break;
      case "bulletList":
      case "orderedList":
        out.push(
          (node.content ?? [])
            .map((item, index) => {
              const marker = node.type === "orderedList" ? `${String(index + 1)}.` : "-";
              const body = blocksToMarkdown(item.content, options).join("\n\n");
              return body
                .split("\n")
                .map((line, i) => (i === 0 ? `${marker} ${line}` : line ? `   ${line}` : ""))
                .join("\n");
            })
            .join("\n"),
        );
        break;
      case "horizontalRule":
        out.push("* * *");
        break;
      case "sceneBeat":
        out.push(`> **Beat:** ${escapeMarkdown(instructionOf(node))}`);
        break;
      case "manuscriptSection":
        out.push(...blocksToMarkdown(node.content, options));
        break;
      default:
        break;
    }
  }
  return out;
}

/** One scene's prose as Markdown (no trailing newline). */
export function docToMarkdown(doc: unknown, options: ExportOptions = {}): string {
  const root = doc as JsonNode;
  return blocksToMarkdown(root.content, options)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function blocksToText(nodes: JsonNode[] | undefined, options: ExportOptions): string[] {
  const out: string[] = [];
  for (const node of nodes ?? []) {
    if (!included(node, proseOptions(options))) continue;
    switch (node.type) {
      case "paragraph":
      case "heading":
        out.push(inlineText(node.content));
        break;
      case "blockquote":
      case "manuscriptSection":
        out.push(...blocksToText(node.content, options));
        break;
      case "bulletList":
      case "orderedList":
        (node.content ?? []).forEach((item, index) => {
          const marker = node.type === "orderedList" ? `${String(index + 1)}.` : "•";
          out.push(`${marker} ${blocksToText(item.content, options).join(" ")}`);
        });
        break;
      case "horizontalRule":
        out.push("* * *");
        break;
      case "sceneBeat":
        out.push(`[Beat: ${instructionOf(node)}]`);
        break;
      default:
        break;
    }
  }
  return out;
}

/** One scene's prose as plain text, paragraphs separated by a blank line. */
export function docToText(doc: unknown, options: ExportOptions = {}): string {
  return blocksToText((doc as JsonNode).content, options)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type ExportFormat = "markdown" | "text";

export interface ExportScene {
  title: string;
  doc: unknown;
}
export interface ExportChapter {
  title: string;
  scenes: ExportScene[];
}
export interface ExportAct {
  title: string;
  chapters: ExportChapter[];
}

/**
 * A whole manuscript (or part of one). Act and chapter headings come from the structure
 * (MAN-011); scenes within a chapter are separated by a divider. Scene titles are planning
 * labels and are not printed.
 */
export function manuscriptToFile(
  title: string,
  acts: ExportAct[],
  format: ExportFormat,
  options: ExportOptions = {},
): string {
  const parts: string[] = [];
  const heading = (level: number, text: string) =>
    format === "markdown" ? `${"#".repeat(level)} ${escapeMarkdown(text)}` : text.toUpperCase();
  if (title) parts.push(heading(1, title));
  for (const act of acts) {
    if (acts.length > 1 || act.title) parts.push(heading(2, act.title));
    for (const chapter of act.chapters) {
      parts.push(heading(3, chapter.title));
      const scenes = chapter.scenes
        .map((scene) =>
          format === "markdown" ? docToMarkdown(scene.doc, options) : docToText(scene.doc, options),
        )
        .filter((text) => text.length > 0);
      parts.push(scenes.join("\n\n* * *\n\n"));
    }
  }
  return `${parts.filter((part) => part.length > 0).join("\n\n")}\n`;
}
