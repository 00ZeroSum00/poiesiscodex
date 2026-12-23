// Deterministic mention detection (ADR-060, CDX-008/009). Pure: used by the server's
// indexer and by the editor's highlights, so both agree on every match.
//
// - Text and aliases are compared after NFC normalisation and, unless an entry is
//   case-sensitive, lower-casing. Runs of spaces and tabs count as one space; a line break
//   is a hard boundary (a match never crosses blocks).
// - A match must start and end on a word boundary (no letter, digit or combining mark
//   directly before or after it).
// - Optional English plurals: -s, -es, and -y → -ies on the last word.
// - An entry's exclusion phrases suppress that entry's matches inside them.
// - Where matches overlap, the longest wins (then the earliest).
// - An alias shared by several entries gives one match listing all of them: a candidate
//   for the author to resolve, never a guess.
// Offsets in the result are offsets into the original text.

export interface MatchRule {
  entryId: string;
  /** The entry's name and aliases. */
  terms: string[];
  exclusions: string[];
  caseSensitive: boolean;
  pluralize: boolean;
}

export interface FoundMention {
  start: number;
  end: number;
  /** The text as it appears in the source. */
  text: string;
  /** One entry, or several for an ambiguous alias (a candidate). */
  entryIds: string[];
}

interface Projection {
  text: string;
  /** For each code unit of `text`, the original offset where its cluster starts / ends. */
  starts: number[];
  ends: number[];
}

const CLUSTER = /\P{M}\p{M}*|\p{M}+/gu;
const HORIZONTAL_SPACE = /^[\t\p{Zs}]+$/u;
const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;

/** NFC (and lower-case when `fold`), collapsing horizontal space; keeps original offsets. */
function project(source: string, fold: boolean): Projection {
  const out: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let spacePending = -1;
  let spaceEnd = 0;
  for (const match of source.matchAll(CLUSTER)) {
    const cluster = match[0];
    const at = match.index;
    const end = at + cluster.length;
    if (HORIZONTAL_SPACE.test(cluster)) {
      if (spacePending < 0) spacePending = at;
      spaceEnd = end;
      continue;
    }
    if (spacePending >= 0) {
      out.push(" ");
      starts.push(spacePending);
      ends.push(spaceEnd);
      spacePending = -1;
    }
    let normal = cluster.normalize("NFC");
    if (fold) normal = normal.toLowerCase();
    for (let i = 0; i < normal.length; i++) {
      out.push(normal[i] ?? "");
      starts.push(at);
      ends.push(end);
    }
  }
  if (spacePending >= 0) {
    out.push(" ");
    starts.push(spacePending);
    ends.push(spaceEnd);
  }
  return { text: out.join(""), starts, ends };
}

/** How an alias is stored for matching and duplicate checks. */
export function normalizeTerm(value: string, fold = true): string {
  return project(value.trim(), fold).text.trim();
}

/** English plural forms of a term's last word (CDX-008). */
export function pluralForms(term: string): string[] {
  const last = term.at(-1) ?? "";
  if (!/\p{L}/u.test(last)) return [];
  const forms = [`${term}s`, `${term}es`];
  if (/[^aeiou]y$/i.test(term)) forms.push(`${term.slice(0, -1)}ies`);
  return forms;
}

function isBoundary(text: string, index: number): boolean {
  const char = text[index];
  return char === undefined || !WORD_CHAR.test(char);
}

/** Every boundary-respecting occurrence of `needle` in `haystack` (projected offsets). */
function occurrences(haystack: string, needle: string): [number, number][] {
  const found: [number, number][] = [];
  if (needle.length === 0) return found;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return found;
    const end = at + needle.length;
    if (isBoundary(haystack, at - 1) && isBoundary(haystack, end) && !needle.includes("\n")) {
      found.push([at, end]);
    }
    from = at + 1;
  }
}

export function detectMentions(source: string, rules: readonly MatchRule[]): FoundMention[] {
  if (source.length === 0 || rules.length === 0) return [];
  const projections = new Map<boolean, Projection>();
  const view = (fold: boolean): Projection => {
    let projection = projections.get(fold);
    if (!projection) {
      projection = project(source, fold);
      projections.set(fold, projection);
    }
    return projection;
  };
  const toOriginal = (projection: Projection, start: number, end: number): [number, number] => [
    projection.starts[start] ?? 0,
    projection.ends[end - 1] ?? source.length,
  ];

  // Original span -> entries that matched it there.
  const spans = new Map<string, { start: number; end: number; entries: Set<string> }>();
  for (const rule of rules) {
    const fold = !rule.caseSensitive;
    const projection = view(fold);
    const terms = new Set<string>();
    for (const term of rule.terms) {
      const normal = normalizeTerm(term, fold);
      if (!normal) continue;
      terms.add(normal);
      if (rule.pluralize) for (const form of pluralForms(normal)) terms.add(form);
    }
    const excluded: [number, number][] = [];
    for (const phrase of rule.exclusions) {
      const normal = normalizeTerm(phrase, fold);
      for (const [a, b] of occurrences(projection.text, normal)) {
        excluded.push(toOriginal(projection, a, b));
      }
    }
    for (const term of terms) {
      for (const [a, b] of occurrences(projection.text, term)) {
        const [start, end] = toOriginal(projection, a, b);
        if (excluded.some(([x, y]) => start >= x && end <= y)) continue;
        const key = `${String(start)}:${String(end)}`;
        const span = spans.get(key) ?? { start, end, entries: new Set<string>() };
        span.entries.add(rule.entryId);
        spans.set(key, span);
      }
    }
  }

  // Longest first, then earliest; keep those that don't overlap a kept one.
  const ordered = [...spans.values()].sort(
    (x, y) => y.end - y.start - (x.end - x.start) || x.start - y.start,
  );
  const kept: typeof ordered = [];
  for (const span of ordered) {
    if (kept.every((other) => span.end <= other.start || span.start >= other.end)) kept.push(span);
  }
  return kept
    .sort((x, y) => x.start - y.start)
    .map((span) => ({
      start: span.start,
      end: span.end,
      text: source.slice(span.start, span.end),
      entryIds: [...span.entries].sort(),
    }));
}

/** Separates the parts of a stored excerpt: before, the match, after. */
export const EXCERPT_SEPARATOR = "\u001f";
const EXCERPT_RADIUS = 80;

/** A short excerpt around a match, cut at spaces, on one line. */
export function excerptAround(source: string, start: number, end: number): string {
  let from = Math.max(0, start - EXCERPT_RADIUS);
  let to = Math.min(source.length, end + EXCERPT_RADIUS);
  if (from > 0) {
    const space = source.indexOf(" ", from);
    if (space >= 0 && space < start) from = space + 1;
  }
  if (to < source.length) {
    const space = source.lastIndexOf(" ", to);
    if (space > end) to = space;
  }
  const flat = (text: string) => text.replace(/\s+/g, " ");
  return [
    (from > 0 ? "…" : "") + flat(source.slice(from, start)),
    flat(source.slice(start, end)),
    flat(source.slice(end, to)) + (to < source.length ? "…" : ""),
  ].join(EXCERPT_SEPARATOR);
}

export function splitExcerpt(excerpt: string): { before: string; match: string; after: string } {
  const [before = "", match = "", after = ""] = excerpt.split(EXCERPT_SEPARATOR);
  return { before, match, after };
}
