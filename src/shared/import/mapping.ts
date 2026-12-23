import { inlineText, type Block, type Inline } from "@/shared/import/blocks.ts";
import { TEMPLATE_LIMITS } from "@/shared/schemas/structure.ts";
import { countWords } from "@/shared/text/word-count.ts";

// Import mapping (ADR-108): one pure function turns the reader's blocks and the author's
// choices into acts, chapters and scenes. The preview in the browser and the commit on the
// server both call it, so what is shown is what is saved.

export const LEVEL_ROLES = ["act", "chapter", "scene", "text", "omit"] as const;
export type LevelRole = (typeof LEVEL_ROLES)[number];

export const LEVEL_ROLE_LABEL: Record<LevelRole, string> = {
  act: "Act",
  chapter: "Chapter",
  scene: "Scene title",
  text: "Heading in the text",
  omit: "Leave out",
};

export interface ImportMapping {
  /** Role of each heading level present, keyed "1"…"9". Missing levels stay in the text. */
  levels: Partial<Record<string, LevelRole>>;
  breaks: {
    /** Horizontal rules (and Markdown `---`) start a new scene. */
    rules: boolean;
    /** Page breaks start a new scene. */
    pageBreaks: boolean;
    /** Paragraphs that are only ornaments (`***`, `* * *`, `#`, `§`, `~`…) start a new scene. */
    markers: boolean;
    /** A paragraph with exactly this text also starts a new scene (empty = none). */
    custom: string;
  };
}

export const TITLE_MAX = 200;
/** Stored scene documents must stay well under the database limit (2 MB). */
export const SCENE_DOC_MAX_BYTES = 1_500_000;

export interface MappedScene {
  title: string;
  blocks: Block[];
  words: number;
}

export interface MappedChapter {
  title: string;
  scenes: MappedScene[];
}

export interface MappedAct {
  title: string;
  chapters: MappedChapter[];
}

export interface MappedImport {
  acts: MappedAct[];
  /** True when the mapping created acts; otherwise everything is in one act without a title. */
  hasActs: boolean;
  counts: { acts: number; chapters: number; scenes: number; words: number };
  /** Reasons the import cannot go ahead. */
  errors: string[];
  /** Things changed to make it fit (e.g. long titles shortened). */
  warnings: string[];
}

const ORNAMENT = /^(?:[*#~§•·◆◇❖⁂✱✻✳❦❧◊○●_=+-]\s*){1,7}$/u;

export function isSceneMarker(text: string, custom = ""): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return false;
  if (custom.trim() !== "" && trimmed === custom.trim()) return true;
  return ORNAMENT.test(trimmed);
}

/** Heading levels at the top level of the document, with how often each occurs. */
export function headingLevels(blocks: Block[]): { level: number; count: number; first: string }[] {
  const found = new Map<number, { count: number; first: string }>();
  for (const block of blocks) {
    if (block.kind !== "heading") continue;
    const entry = found.get(block.level) ?? { count: 0, first: inlineText(block.inlines).trim() };
    entry.count++;
    found.set(block.level, entry);
  }
  return [...found.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([level, entry]) => ({ level, ...entry }));
}

/**
 * A starting mapping: one level → chapters; two or more → acts and chapters when the top level
 * is clearly coarser, otherwise chapters and scene titles. A single top heading (a book title)
 * above other levels is left out. Deeper levels stay in the text.
 */
export function suggestMapping(blocks: Block[]): ImportMapping {
  const levels = headingLevels(blocks);
  const roles: Partial<Record<string, LevelRole>> = {};
  let rest = levels;
  const top = levels[0];
  if (top && top.count === 1 && levels.length > 1) {
    roles[String(top.level)] = "omit";
    rest = levels.slice(1);
  }
  const [a, b, c] = rest;
  if (a && b && a.count >= 2 && a.count * 2 <= b.count) {
    roles[String(a.level)] = "act";
    roles[String(b.level)] = "chapter";
    if (c) roles[String(c.level)] = "scene";
  } else if (a) {
    roles[String(a.level)] = "chapter";
    if (b) roles[String(b.level)] = "scene";
  }
  for (const level of rest) roles[String(level.level)] ??= "text";
  return {
    levels: roles,
    breaks: {
      rules: true,
      pageBreaks: false,
      markers: true,
      custom: "",
    },
  };
}

function blockWords(block: Block): number {
  switch (block.kind) {
    case "heading":
    case "paragraph":
      return countWords(inlineText(block.inlines));
    case "list":
      return block.items.reduce(
        (sum, item) => sum + item.reduce((s, b) => s + blockWords(b), 0),
        0,
      );
    case "quote":
      return block.blocks.reduce((sum, b) => sum + blockWords(b), 0);
    default:
      return 0;
  }
}

function title(inlines: Inline[], warnings: string[]): string {
  const text = inlineText(inlines).replace(/\s+/g, " ").trim();
  if (text.length <= TITLE_MAX) return text;
  warnings.push(
    `A title longer than ${String(TITLE_MAX)} characters was shortened: “${text.slice(0, 40)}…”`,
  );
  return `${text.slice(0, TITLE_MAX - 1)}…`;
}

export function applyMapping(blocks: Block[], mapping: ImportMapping): MappedImport {
  const acts: MappedAct[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  let act: MappedAct | null = null;
  let chapter: MappedChapter | null = null;
  let scene: MappedScene | null = null;
  let usedActs = false;

  const ensureAct = (): MappedAct => {
    if (!act) {
      act = { title: "", chapters: [] };
      acts.push(act);
    }
    return act;
  };
  const ensureChapter = (): MappedChapter => {
    if (!chapter) {
      chapter = { title: "", scenes: [] };
      ensureAct().chapters.push(chapter);
    }
    return chapter;
  };
  const ensureScene = (): MappedScene => {
    if (!scene) {
      scene = { title: "", blocks: [], words: 0 };
      ensureChapter().scenes.push(scene);
    }
    return scene;
  };
  const breakScene = () => {
    if (scene && scene.blocks.length > 0) scene = null;
  };

  for (const block of blocks) {
    if (block.kind === "heading") {
      const role = mapping.levels[String(block.level)] ?? "text";
      if (role === "omit") continue;
      if (role === "act") {
        usedActs = true;
        act = { title: title(block.inlines, warnings), chapters: [] };
        acts.push(act);
        chapter = null;
        scene = null;
        continue;
      }
      if (role === "chapter") {
        chapter = { title: title(block.inlines, warnings), scenes: [] };
        ensureAct().chapters.push(chapter);
        scene = null;
        continue;
      }
      if (role === "scene") {
        scene = { title: title(block.inlines, warnings), blocks: [], words: 0 };
        ensureChapter().scenes.push(scene);
        continue;
      }
      const current = ensureScene();
      current.blocks.push(block);
      current.words += blockWords(block);
      continue;
    }
    if (block.kind === "pageBreak") {
      if (mapping.breaks.pageBreaks) breakScene();
      continue;
    }
    if (block.kind === "rule" && mapping.breaks.rules) {
      breakScene();
      continue;
    }
    if (block.kind === "paragraph") {
      const text = inlineText(block.inlines);
      const custom = mapping.breaks.custom.trim();
      if (
        (custom !== "" && text.trim() === custom) ||
        (mapping.breaks.markers && isSceneMarker(text))
      ) {
        breakScene();
        continue;
      }
    }
    const current = ensureScene();
    current.blocks.push(block);
    current.words += blockWords(block);
  }

  // Scenes with neither a title nor text are dropped (they come from breaks in a row).
  for (const a of acts) {
    for (const c of a.chapters)
      c.scenes = c.scenes.filter((s) => s.title !== "" || s.blocks.length > 0);
  }

  const counts = {
    acts: acts.length,
    chapters: acts.reduce((sum, a) => sum + a.chapters.length, 0),
    scenes: acts.reduce((sum, a) => sum + a.chapters.reduce((s, c) => s + c.scenes.length, 0), 0),
    words: acts.reduce(
      (sum, a) =>
        sum + a.chapters.reduce((s, c) => s + c.scenes.reduce((w, x) => w + x.words, 0), 0),
      0,
    ),
  };
  if (counts.scenes === 0 && counts.chapters === 0)
    errors.push("Nothing to import: the file has no text.");
  if (counts.acts > TEMPLATE_LIMITS.acts) {
    errors.push(
      `At most ${String(TEMPLATE_LIMITS.acts)} acts can be imported at once (this would make ${String(counts.acts)}).`,
    );
  }
  if (counts.scenes > TEMPLATE_LIMITS.scenes) {
    errors.push(
      `At most ${String(TEMPLATE_LIMITS.scenes)} scenes can be imported at once (this would make ${String(counts.scenes)}).`,
    );
  }
  for (const a of acts) {
    if (a.chapters.length > TEMPLATE_LIMITS.chaptersPerAct) {
      errors.push(
        `An act can hold at most ${String(TEMPLATE_LIMITS.chaptersPerAct)} chapters (${a.title || "the first act"} would have ${String(a.chapters.length)}).`,
      );
    }
    for (const c of a.chapters) {
      if (c.scenes.length > TEMPLATE_LIMITS.scenesPerChapter) {
        errors.push(
          `A chapter can hold at most ${String(TEMPLATE_LIMITS.scenesPerChapter)} scenes (${c.title || "an untitled chapter"} would have ${String(c.scenes.length)}).`,
        );
      }
      for (const s of c.scenes) {
        if (JSON.stringify(sceneDoc(s.blocks)).length > SCENE_DOC_MAX_BYTES) {
          errors.push(
            `The scene “${s.title || "untitled"}” in ${c.title || "an untitled chapter"} is too long for one scene; split it with a heading or scene break.`,
          );
        }
      }
    }
  }
  return { acts, hasActs: usedActs, counts, errors, warnings };
}

// ----- Editor documents ---------------------------------------------------------------------

type JsonNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
};

function inlineNodes(inlines: Inline[]): JsonNode[] {
  return inlines.flatMap((inline): JsonNode[] => {
    if ("break" in inline) return [{ type: "hardBreak" }];
    if (inline.text === "") return [];
    const marks = inline.marks.map((type) => ({ type }));
    const all = inline.href ? [...marks, { type: "link", attrs: { href: inline.href } }] : marks;
    return [
      all.length > 0
        ? { type: "text", text: inline.text, marks: all }
        : { type: "text", text: inline.text },
    ];
  });
}

function paragraph(inlines: Inline[]): JsonNode {
  const content = inlineNodes(inlines);
  return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
}

function blockNodes(block: Block): JsonNode[] {
  switch (block.kind) {
    case "heading": {
      const content = inlineNodes(block.inlines);
      if (content.length === 0) return [];
      return [
        { type: "heading", attrs: { level: Math.max(2, Math.min(4, block.level)) }, content },
      ];
    }
    case "paragraph":
      return [paragraph(block.inlines)];
    case "list": {
      const items = block.items.map((item): JsonNode => {
        const content = item.flatMap(blockNodes);
        // A list item must start with a paragraph.
        if (content[0]?.type !== "paragraph") content.unshift({ type: "paragraph" });
        return { type: "listItem", content };
      });
      if (items.length === 0) return [];
      return [{ type: block.ordered ? "orderedList" : "bulletList", content: items }];
    }
    case "quote": {
      const content = block.blocks.flatMap(blockNodes);
      return content.length > 0 ? [{ type: "blockquote", content }] : [];
    }
    case "rule":
      return [{ type: "horizontalRule" }];
    case "pageBreak":
      return [];
  }
}

/** The editor document for a scene's blocks (always a valid, non-empty document). */
export function sceneDoc(blocks: Block[]): { type: "doc"; content: JsonNode[] } {
  const content = blocks.flatMap(blockNodes);
  return { type: "doc", content: content.length > 0 ? content : [{ type: "paragraph" }] };
}
