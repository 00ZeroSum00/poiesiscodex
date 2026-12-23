import { TEMPLATE_LIMITS, type TemplateBody } from "@/shared/schemas/structure.ts";

// Create from Outline (PLN-017, ADR-076): a deterministic parser, no AI. The pasted text is
// data only: nothing in it is run, fetched or interpreted beyond these rules.
//
// - Headings: "#" = act, "##" = chapter, "###" (or deeper) = scene.
// - Lists ("-", "*", "+", "1." or "1)"): with headings present, every item is a scene in the
//   current chapter. Without headings, the indent depth decides: with three depths they are
//   act / chapter / scene, with two chapter / scene, with one every item is a scene.
// - Plain lines after an item become its summary (blank lines keep paragraphs apart).
// - Scenes with no chapter get one; chapters with no act get one (untitled, so the app
//   numbers them).

export const OUTLINE_TEXT_MAX = 200_000;
const TITLE_MAX = 200;
const SUMMARY_MAX = 5000;

type Level = 1 | 2 | 3;

interface Item {
  level: Level;
  title: string;
  summary: string[];
}

export interface OutlineParse {
  body: TemplateBody | null;
  counts: { acts: number; chapters: number; scenes: number };
  warnings: string[];
  /** Why nothing can be created, when body is null. */
  error: string | null;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^(\s*)(?:[-*+]|\d{1,4}[.)])\s+(.*)$/;

function cleanTitle(raw: string): string {
  let title = raw.trim();
  // Bold or italic wrapping a whole title: **Title** / __Title__ / *Title*.
  const wrapped = /^(\*\*|__|\*|_)(.+)\1$/.exec(title);
  if (wrapped?.[2]) title = wrapped[2].trim();
  return title;
}

function indentWidth(indent: string): number {
  let width = 0;
  for (const char of indent) width += char === "\t" ? 4 : 1;
  return width;
}

export function parseOutline(text: string): OutlineParse {
  const warnings: string[] = [];
  const empty = { acts: 0, chapters: 0, scenes: 0 };
  if (text.length > OUTLINE_TEXT_MAX) {
    return {
      body: null,
      counts: empty,
      warnings,
      error: `The outline is too long. Paste at most ${OUTLINE_TEXT_MAX.toLocaleString("en")} characters at a time.`,
    };
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const hasHeadings = lines.some((line) => HEADING.test(line.trim()));

  // List nesting depth (1 = outermost) per line, from a stack of indents, so tabs and
  // spaces of any width nest the way they look.
  const nesting = new Map<number, number>();
  const stack: number[] = [];
  lines.forEach((line, index) => {
    const match = LIST.exec(line);
    if (!match) return;
    const indent = indentWidth(match[1] ?? "");
    while (stack.length > 0 && (stack[stack.length - 1] ?? 0) >= indent) stack.pop();
    stack.push(indent);
    nesting.set(index, stack.length);
  });
  const deepest = Math.min(3, Math.max(0, ...nesting.values()));
  // Without headings, the deepest list level is always a scene.
  const listLevel = (index: number): Level => {
    if (hasHeadings) return 3;
    const depth = nesting.get(index) ?? 1;
    return Math.min(3, 3 - deepest + depth) as Level;
  };

  const items: Item[] = [];
  let ignored = 0;
  let blank = false;
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!trimmed) {
      blank = true;
      continue;
    }
    const heading = HEADING.exec(trimmed);
    const list = heading ? null : LIST.exec(line);
    if (heading) {
      const hashes = heading[1]?.length ?? 1;
      items.push({
        level: Math.min(3, hashes) as Level,
        title: cleanTitle(heading[2] ?? ""),
        summary: [],
      });
    } else if (list) {
      items.push({
        level: listLevel(index),
        title: cleanTitle(list[2] ?? ""),
        summary: [],
      });
    } else {
      const last = items[items.length - 1];
      if (!last) {
        ignored++;
      } else {
        if (blank && last.summary.length > 0) last.summary.push("");
        last.summary.push(trimmed);
      }
    }
    blank = false;
  }
  if (ignored > 0) {
    warnings.push(
      `${String(ignored)} ${ignored === 1 ? "line" : "lines"} before the first heading or list item ${ignored === 1 ? "was" : "were"} left out.`,
    );
  }
  if (items.length === 0) {
    return {
      body: null,
      counts: empty,
      warnings,
      error:
        "No headings or list items were found. Start acts with #, chapters with ## and scenes with ### or a list item.",
    };
  }

  let truncated = 0;
  const title = (raw: string) => {
    if (raw.length <= TITLE_MAX) return raw;
    truncated++;
    return raw.slice(0, TITLE_MAX);
  };
  const summary = (raw: string[]) => {
    const joined = raw.join("\n").trim();
    if (joined.length <= SUMMARY_MAX) return joined;
    truncated++;
    return joined.slice(0, SUMMARY_MAX);
  };

  type Chapter = TemplateBody["acts"][number]["chapters"][number];
  type Act = TemplateBody["acts"][number];
  const acts: Act[] = [];
  let act: Act | null = null;
  let chapter: Chapter | null = null;
  const ensureAct = () => {
    if (!act) {
      act = { title: "", summary: "", chapters: [] };
      acts.push(act);
    }
    return act;
  };
  const ensureChapter = () => {
    if (!chapter) {
      chapter = { title: "", summary: "", scenes: [] };
      ensureAct().chapters.push(chapter);
    }
    return chapter;
  };
  for (const item of items) {
    if (item.level === 1) {
      act = { title: title(item.title), summary: summary(item.summary), chapters: [] };
      acts.push(act);
      chapter = null;
    } else if (item.level === 2) {
      chapter = { title: title(item.title), summary: summary(item.summary), scenes: [] };
      ensureAct().chapters.push(chapter);
    } else {
      ensureChapter().scenes.push({ title: title(item.title), summary: summary(item.summary) });
    }
  }
  if (truncated > 0) {
    warnings.push(
      `${String(truncated)} ${truncated === 1 ? "title or summary was" : "titles or summaries were"} shortened to fit.`,
    );
  }

  const counts = {
    acts: acts.length,
    chapters: acts.reduce((sum, a) => sum + a.chapters.length, 0),
    scenes: acts.reduce((sum, a) => sum + a.chapters.reduce((s, c) => s + c.scenes.length, 0), 0),
  };
  const tooMany =
    counts.acts > TEMPLATE_LIMITS.acts ||
    counts.scenes > TEMPLATE_LIMITS.scenes ||
    acts.some(
      (a) =>
        a.chapters.length > TEMPLATE_LIMITS.chaptersPerAct ||
        a.chapters.some((c) => c.scenes.length > TEMPLATE_LIMITS.scenesPerChapter),
    );
  if (tooMany) {
    return {
      body: null,
      counts,
      warnings,
      error: `This outline is larger than one paste allows (at most ${String(TEMPLATE_LIMITS.acts)} acts, ${String(TEMPLATE_LIMITS.chaptersPerAct)} chapters per act, ${String(TEMPLATE_LIMITS.scenesPerChapter)} scenes per chapter and ${String(TEMPLATE_LIMITS.scenes)} scenes). Paste it in parts.`,
    };
  }
  return { body: { acts }, counts, warnings, error: null };
}
