// The one word-count algorithm (MAN-024, ADR-054), used for live counts in the editor and
// for the counts the server stores. Change it only with tests: totals across the app depend
// on it.
//
// 1. Only prose counts: beats are skipped unless they opt in (countWords), and sections
//    with countWords=false are skipped with everything inside them.
// 2. Text is segmented with Intl.Segmenter (granularity "word") in the novel's language;
//    each word-like segment counts once (numbers included; punctuation and spaces do not).
// 3. Word-like segments joined by a hyphen or apostrophe with no space between them count
//    as one word ("well-known", "rock'n'roll", "l'homme").
// Languages written without spaces (Chinese, Japanese, Thai) are counted in words as the
// segmenter finds them, not in characters.

const JOINERS = new Set(["-", "‐", "‑", "'", "’"]);

const segmenters = new Map<string, Intl.Segmenter>();

function segmenterFor(locale: string): Intl.Segmenter {
  let segmenter = segmenters.get(locale);
  if (!segmenter) {
    try {
      segmenter = new Intl.Segmenter(locale, { granularity: "word" });
    } catch {
      segmenter = new Intl.Segmenter("en", { granularity: "word" });
    }
    segmenters.set(locale, segmenter);
  }
  return segmenter;
}

export function countWords(text: string, locale = "en"): number {
  if (!text.trim()) return 0;
  let count = 0;
  let lastWasWord = false;
  let joined = false;
  for (const part of segmenterFor(locale).segment(text)) {
    if (part.isWordLike) {
      if (!(lastWasWord && joined)) count += 1;
      lastWasWord = true;
      joined = false;
    } else if (lastWasWord && !joined && JOINERS.has(part.segment)) {
      joined = true;
    } else {
      lastWasWord = false;
      joined = false;
    }
  }
  return count;
}

interface JsonNode {
  type?: unknown;
  text?: unknown;
  attrs?: Record<string, unknown>;
  content?: unknown;
}

export const BLOCK_BREAK = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "listItem",
  "bulletList",
  "orderedList",
  "horizontalRule",
  "manuscriptSection",
  "sceneBeat",
]);

export interface ProseOptions {
  /**
   * Which nodes count: "words" for counting, "export" for export, "ai" for AI context
   * (beats never; sections unless hidden from AI, ADR-053).
   */
  purpose: "words" | "export" | "ai";
  /** Include beats regardless of their own flag (export option). */
  includeBeats?: boolean;
  /** Include sections whose own flag excludes them (export option). */
  includeExcludedSections?: boolean;
}

/** Whether a beat or section takes part, given its flags and the caller's purpose. */
export function included(node: JsonNode, options: ProseOptions): boolean {
  if (options.purpose === "ai") {
    if (node.type === "sceneBeat") return false;
    if (node.type === "manuscriptSection") return node.attrs?.aiVisible !== false;
    return true;
  }
  const flag = options.purpose === "words" ? "countWords" : "export";
  if (node.type === "sceneBeat") {
    return options.includeBeats === true || node.attrs?.[flag] === true;
  }
  if (node.type === "manuscriptSection") {
    return options.includeExcludedSections === true || node.attrs?.[flag] !== false;
  }
  return true;
}

/** Plain prose text of a document for counting: one line per block. */
export function proseText(doc: unknown, options: ProseOptions = { purpose: "words" }): string {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node !== "object" || node === null) return;
    const n = node as JsonNode;
    if (!included(n, options)) return;
    if (n.type === "text" && typeof n.text === "string") out.push(n.text);
    else if (n.type === "hardBreak") out.push("\n");
    else if (n.type === "sceneBeat")
      out.push(typeof n.attrs?.instruction === "string" ? n.attrs.instruction : "");
    if (Array.isArray(n.content)) for (const child of n.content) walk(child);
    if (typeof n.type === "string" && BLOCK_BREAK.has(n.type)) out.push("\n");
  };
  walk(doc);
  return out.join("");
}

export function docWordCount(doc: unknown, locale = "en"): number {
  return countWords(proseText(doc, { purpose: "words" }), locale);
}

export interface ReadingStats {
  words: number;
  pages: number;
  minutes: number;
}

export const DEFAULT_WORDS_PER_PAGE = 250;
export const DEFAULT_WORDS_PER_MINUTE = 230;

export function readingStats(
  words: number,
  wordsPerPage = DEFAULT_WORDS_PER_PAGE,
  wordsPerMinute = DEFAULT_WORDS_PER_MINUTE,
): ReadingStats {
  return {
    words,
    pages: words === 0 ? 0 : Math.max(1, Math.round((words / wordsPerPage) * 10) / 10),
    minutes: words === 0 ? 0 : Math.max(1, Math.round(words / wordsPerMinute)),
  };
}
