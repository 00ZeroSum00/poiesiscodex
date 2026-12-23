import { detectMentions, normalizeTerm, type MatchRule } from "@/shared/codex/mentions.ts";

// Entry proposals (AIW-007): names in AI text that match no Codex entry, offered to the author.
// A plain heuristic (capitalised words), no AI; nothing is created without the author's review.

const NOT_NAMES = new Set(
  (
    "a an the and but or so yet for nor if then when while after before because as at by in on " +
    "of to with from into over under he she it they we you i me him her them us his hers its " +
    "their our your my this that these those there here what which who whom whose why how " +
    "yes no not all some any each every one two three first last next now later soon still " +
    "even just only also again once never always maybe perhaps chapter scene act echo " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april " +
    "may june july august september october november december mr mrs ms dr sir lady lord"
  ).split(" "),
);

const NAME = /\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*){0,2}/gu;

export interface NameProposal {
  name: string;
  /** The first sentence it appears in, as a starting description. */
  sentence: string;
}

export function proposeNames(text: string, rules: readonly MatchRule[], max = 10): NameProposal[] {
  const known = detectMentions(text, rules);
  const covered = (start: number, end: number) => known.some((m) => start < m.end && end > m.start);
  const seen = new Set<string>();
  const out: NameProposal[] = [];
  for (const match of text.matchAll(NAME)) {
    const start = match.index;
    // Trim leading words that are not names ("The Harbour" → "Harbour", "When Nell" → "Nell").
    const words = match[0].split(/\s+/);
    let offset = 0;
    while (
      words.length > 0 &&
      NOT_NAMES.has((words[0] ?? "").toLowerCase().replace(/['’]s$/, ""))
    ) {
      offset += (words[0] ?? "").length;
      offset += /\s+/.exec(match[0].slice(offset))?.[0].length ?? 0;
      words.shift();
    }
    if (words.length === 0) continue;
    const name = words.join(" ").replace(/['’]s$/, "");
    if (name.length < 2) continue;
    const from = start + offset;
    if (covered(from, from + name.length)) continue;
    const key = normalizeTerm(name);
    if (seen.has(key)) continue;
    seen.add(key);
    const before = text.lastIndexOf(".", from) + 1;
    const afterDot = text.slice(from).search(/[.!?](\s|$)/);
    const end = afterDot < 0 ? text.length : from + afterDot + 1;
    out.push({ name, sentence: text.slice(before, end).replace(/\s+/g, " ").trim() });
    if (out.length >= max) break;
  }
  return out;
}
