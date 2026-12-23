// Finding a model's quote in the author's text (ADR-148). Models change quotation marks, dashes,
// spaces and capitals when they copy, so both sides are compared in a plain form that remembers
// where each character came from: the quote shown to the author is always cut from their own text.

interface Plain {
  text: string;
  /** For each character of `text`, where it starts and ends in the original. */
  starts: number[];
  ends: number[];
}

const SAME: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "′": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "‟": '"',
  "″": '"',
  "«": '"',
  "»": '"',
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "–": "-",
  "—": "-",
  "―": "-",
  "−": "-",
  "…": "...",
};
// Zero-width characters: neutralised delimiters (template.ts) and pasted text have them.
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff\u00ad]/;

export function plain(source: string): Plain {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (const char of source) {
    const start = at;
    at += char.length;
    if (INVISIBLE.test(char)) continue;
    let out = SAME[char] ?? char.normalize("NFKC").toLowerCase();
    if (/\s/.test(char)) out = " ";
    // Runs of spaces and of hyphens count as one ("--" is a typed dash).
    if ((out === " " || out === "-") && text.endsWith(out)) {
      ends[ends.length - 1] = at;
      continue;
    }
    for (let i = 0; i < out.length; i++) {
      starts.push(start);
      ends.push(at);
    }
    text += out;
  }
  return { text, starts, ends };
}

export interface Range {
  start: number;
  end: number;
}

/** Shorter than this, a quote could be found anywhere. Scripts without spaces say more per letter. */
const longEnough = (text: string) =>
  text.length >= 8 || (/[\u0250-\uffff]/.test(text) && text.length >= 4);

const EDGES = /^[\s"'.,;:!?()[\]-]+|[\s"'.,;:!?()[\]-]+$/g;

/** Where the quote stands in the text, or null when it is not there word for word. */
export function findQuote(source: Plain, quote: string): Range | null {
  const whole = plain(quote).text.trim();
  for (const needle of [whole, whole.replace(EDGES, "")]) {
    if (!longEnough(needle)) continue;
    const at = source.text.indexOf(needle);
    if (at >= 0) {
      return {
        start: source.starts[at] ?? 0,
        end: source.ends[at + needle.length - 1] ?? 0,
      };
    }
  }
  return null;
}

export const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end;
