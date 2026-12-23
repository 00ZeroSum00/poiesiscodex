import { CODEX_TYPES, type CodexType } from "@/shared/schemas/codex.ts";

// Codex entries from formatted text (EXT-001, ADR-100): a deterministic parser, no AI. The
// text is data only; nothing in it is run, fetched or followed.
//
// Two shapes are understood, and can be mixed:
// - One line per entry: "Name (type): description" or "- **Name** (type) — description".
//   The type is optional; "aka" / "also known as" in the brackets gives aliases:
//   "Nell Ward (character, aka the Keeper): …".
// - A heading per entry ("## Name" or "## Name (type)") with the paragraphs under it as the
//   description. "# Characters" style headings (a known type, plural or not) set the type for
//   the entries under them.

export const ENTRY_TEXT_MAX = 100_000;
export const ENTRY_NAME_MAX = 200;
export const ENTRY_DESCRIPTION_MAX = 5000;
export const ENTRY_BATCH_MAX = 100;
const NAME_WORDS_MAX = 6;

export interface ParsedEntry {
  name: string;
  type: CodexType | null;
  /** The type word as written, when it is not one we know. */
  typeWritten: string | null;
  aliases: string[];
  description: string;
}

const TYPE_WORDS: Record<string, CodexType> = {
  character: "character",
  characters: "character",
  person: "character",
  people: "character",
  location: "location",
  locations: "location",
  place: "location",
  places: "location",
  setting: "location",
  item: "item",
  items: "item",
  object: "item",
  objects: "item",
  lore: "lore",
  subplot: "subplot",
  subplots: "subplot",
  plot: "subplot",
  other: "other",
  others: "other",
};

export function typeFromWord(word: string): CodexType | null {
  const key = word.trim().toLowerCase();
  return TYPE_WORDS[key] ?? CODEX_TYPES.find((t) => t === key) ?? null;
}

function clean(raw: string): string {
  let value = raw.trim();
  const wrapped = /^(\*\*|__|\*|_|`)(.+)\1$/.exec(value);
  if (wrapped?.[2]) value = wrapped[2].trim();
  return value.replace(/\s+/g, " ");
}

/** "character, aka the Keeper; Nell" → type and aliases. */
function bracket(inside: string): {
  type: CodexType | null;
  typeWritten: string | null;
  aliases: string[];
} {
  const parts = inside
    .split(/[,;]/)
    .map((p) => p.trim())
    .filter(Boolean);
  let type: CodexType | null = null;
  let typeWritten: string | null = null;
  const aliases: string[] = [];
  for (const part of parts) {
    const aka = /^(?:aka|a\.k\.a\.|also known as|alias(?:es)?)\s*:?\s+(.+)$/i.exec(part);
    if (aka?.[1]) {
      aliases.push(clean(aka[1]));
      continue;
    }
    if (type === null && typeWritten === null) {
      type = typeFromWord(part);
      if (!type) typeWritten = part;
      continue;
    }
    aliases.push(clean(part));
  }
  return { type, typeWritten, aliases };
}

const LIST_PREFIX = /^\s*(?:[-*+]|\d{1,4}[.)])\s+/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
// Name, optional (bracket), then ":" or a dash, then the description.
const LINE = /^(.{1,300}?)\s*(?:\(([^()]{1,300})\))?\s*(?::|\s[-–—]\s)\s*(.*)$/;
const NAME_TYPE = /^(.{1,300}?)\s*(?:\(([^()]{1,300})\))?$/;

export function parseEntries(text: string): ParsedEntry[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: ParsedEntry[] = [];
  let sectionType: CodexType | null = null;
  let open: ParsedEntry | null = null;
  /** Under a heading entry every line is description; otherwise "Name: …" lines start entries. */
  let underHeading = false;
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (open && paragraph.length > 0) {
      open.description = [open.description, paragraph.join(" ")].filter(Boolean).join("\n\n");
    }
    paragraph = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      endParagraph();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      endParagraph();
      const title = clean(heading[2] ?? "");
      const section = typeFromWord(title);
      if (section && !/\(/.test(title)) {
        sectionType = section;
        open = null;
        underHeading = false;
        continue;
      }
      const match = NAME_TYPE.exec(title);
      const info = match?.[2] ? bracket(match[2]) : { type: null, typeWritten: null, aliases: [] };
      open = {
        name: clean(match?.[1] ?? title),
        type: info.type ?? (info.typeWritten ? null : sectionType),
        typeWritten: info.typeWritten,
        aliases: info.aliases,
        description: "",
      };
      out.push(open);
      underHeading = true;
      continue;
    }
    // "**Name:** text" → "**Name**: text"
    const unlisted = line.replace(LIST_PREFIX, "");
    const isList = unlisted !== line;
    const body = unlisted.replace(/^(\*\*|__)(.+?):\1/, "$1$2$1:");
    const found = underHeading ? null : LINE.exec(body);
    // A sentence with a colon is not an entry: names are short, and a plain line that only
    // introduces what follows ("Here are the people:") has no type and no text after it.
    const leadIn = found !== null && !isList && !found[2] && !(found[3] ?? "").trim();
    const match =
      found && !leadIn && clean(found[1] ?? "").split(" ").length <= NAME_WORDS_MAX ? found : null;
    if (match) {
      endParagraph();
      const info = match[2] ? bracket(match[2]) : { type: null, typeWritten: null, aliases: [] };
      const entry: ParsedEntry = {
        name: clean(match[1] ?? ""),
        type: info.type ?? (info.typeWritten ? null : sectionType),
        typeWritten: info.typeWritten,
        aliases: info.aliases,
        description: (match[3] ?? "").trim(),
      };
      out.push(entry);
      open = entry;
      continue;
    }
    if (open) paragraph.push(line);
  }
  endParagraph();
  return out;
}
