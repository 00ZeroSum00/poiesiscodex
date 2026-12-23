import { findQuote, overlaps, plain, type Range } from "./quotes.ts";

// Reading what a model answered to a story check (ADR-148). Any model may be used, so nothing
// about the answer is trusted: it is data, looked at for one shape and never followed. What
// can't be verified is left out and counted, and an answer that can't be read is never taken
// for "nothing found".

/** The answer's shape, for providers that can hold a model to one. */
export const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          scene_quote: { type: "string" },
          source: { type: "string" },
          source_quote: { type: "string" },
          explanation: { type: "string" },
          conflict: { type: "boolean" },
          certainty: { type: "string", enum: ["certain", "likely", "unsure"] },
        },
        required: ["scene_quote", "source", "source_quote", "explanation", "conflict", "certainty"],
      },
    },
  },
  required: ["findings"],
} as const;

export const CERTAINTIES = ["certain", "likely", "unsure"] as const;
export type Certainty = (typeof CERTAINTIES)[number];

export interface Claim {
  sceneQuote: string;
  source: string;
  sourceQuote: string;
  explanation: string;
  conflict: boolean;
  certainty: Certainty;
}

/** Findings read from one answer; more than this is a model repeating itself. */
const MAX_CLAIMS = 40;
const MAX_EXPLANATION = 600;
/** Limits on looking for JSON, so a strange answer can't keep the server busy. */
const MAX_ANSWER = 200_000;
const MAX_TRIES = 200;

/** Every complete {…} or […] in the text that is not inside another one. */
function* jsonParts(text: string): Generator {
  let at = 0;
  for (let tries = 0; at < text.length && tries < MAX_TRIES;) {
    if (text[at] !== "{" && text[at] !== "[") {
      at++;
      continue;
    }
    tries++;
    let depth = 0;
    let inString = false;
    let end = -1;
    for (let i = at; i < text.length; i++) {
      const char = text[i];
      if (inString) {
        if (char === "\\") i++;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === "{" || char === "[") depth++;
      else if ((char === "}" || char === "]") && --depth === 0) {
        end = i + 1;
        break;
      }
    }
    if (end < 0) return; // Cut off, or not JSON to the end: nothing complete follows.
    let value: unknown;
    let read = true;
    try {
      value = JSON.parse(text.slice(at, end));
    } catch {
      read = false;
    }
    if (read) yield value;
    at = read ? end : at + 1;
  }
}

/** Keys as different models write them: scene_quote, sceneQuote, "Scene quote". */
function keyed(value: unknown): Map<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return new Map(
    Object.entries(value).map(([key, item]) => [key.toLowerCase().replace(/[^a-z]/g, ""), item]),
  );
}

function listOf(value: unknown): unknown[] | null {
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items.every((item) => keyed(item) !== null) ? items : null;
  }
  const object = keyed(value);
  const findings = object?.get("findings");
  if (Array.isArray(findings)) return findings as unknown[];
  // One finding on its own, without the list around it.
  return object?.has("scenequote") ? [value] : null;
}

function claimOf(value: unknown): Claim | null {
  const item = keyed(value);
  const sceneQuote = item?.get("scenequote");
  const sourceQuote = item?.get("sourcequote");
  if (!item || typeof sceneQuote !== "string" || typeof sourceQuote !== "string") return null;
  const text = (key: string) => {
    const found = item.get(key);
    return typeof found === "string" ? found : "";
  };
  const conflict = item.get("conflict");
  const certainty = text("certainty").trim().toLowerCase();
  return {
    sceneQuote,
    sourceQuote,
    source: text("source"),
    explanation: text("explanation")
      // eslint-disable-next-line no-control-regex -- model output: no control characters kept
      .replace(/[\u0000-\u001f\u007f\s]+/g, " ")
      .trim()
      .slice(0, MAX_EXPLANATION),
    // Listed as a finding, so it is one unless the model itself says otherwise.
    conflict: !(conflict === false || /^(false|no)$/i.test(String(conflict).trim())),
    certainty: CERTAINTIES.find((c) => c === certainty) ?? "unsure",
  };
}

/**
 * The claims in an answer, or null when it can't be read. The last readable part counts: models
 * think aloud or repeat the format before answering.
 */
export function readAnswer(answer: string): { claims: Claim[]; malformed: number } | null {
  // Models without separate thinking write it into the answer.
  const said = answer
    .slice(-MAX_ANSWER)
    .replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, " ");
  let list: unknown[] | null = null;
  for (const part of jsonParts(said)) list = listOf(part) ?? list;
  if (!list) return null;
  const claims: Claim[] = [];
  let malformed = Math.max(0, list.length - MAX_CLAIMS);
  for (const item of list.slice(0, MAX_CLAIMS)) {
    const claim = claimOf(item);
    if (claim) claims.push(claim);
    else malformed++;
  }
  // Items, but not one in a shape we know: that is an unreadable answer, not an empty one.
  return claims.length === 0 && malformed > 0 ? null : { claims, malformed };
}

/** What was sent and can be quoted: the part of the scene, and each source under its mark. */
export interface QuotableSource {
  mark: string;
  kind: "entry" | "scene";
  id: string;
  text: string;
}

export interface Verified {
  sourceKind: "entry" | "scene";
  sourceId: string;
  sceneQuote: string;
  sourceQuote: string;
  explanation: string;
  certainty: Certainty;
}

export interface LeftOut {
  /** A quote that is not in the text that was sent. */
  quote: number;
  /** The model itself says it is no contradiction, or both quotes say the same. */
  withdrawn: number;
  /** Items without the parts a finding needs. */
  malformed: number;
  /** The same finding again in this check. */
  repeated: number;
  /** Already in the author's list, whatever they decided about it. */
  known: number;
}

export const NOTHING_LEFT_OUT: LeftOut = {
  quote: 0,
  withdrawn: 0,
  malformed: 0,
  repeated: 0,
  known: 0,
};

const markOf = (text: string) => /[CS]\d+/i.exec(text)?.[0].toUpperCase() ?? null;

/** Keeps the claims whose two quotes really are in the texts that were sent. */
export function verifyClaims(
  claims: readonly Claim[],
  scene: string,
  sources: readonly QuotableSource[],
): { findings: Verified[]; quote: number; withdrawn: number } {
  const sceneText = plain(scene);
  const plainSources = sources.map((source) => ({ source, text: plain(source.text) }));
  const findings: Verified[] = [];
  let quote = 0;
  let withdrawn = 0;
  for (const claim of claims) {
    if (!claim.conflict) {
      withdrawn++;
      continue;
    }
    const at = findQuote(sceneText, claim.sceneQuote);
    // The mark the model gave is tried first; the quote decides, since marks get mixed up.
    const mark = markOf(claim.source);
    const ordered = [...plainSources].sort(
      (a, b) => Number(b.source.mark === mark) - Number(a.source.mark === mark),
    );
    let found: { source: QuotableSource; range: Range } | null = null;
    for (const { source, text } of ordered) {
      const range = findQuote(text, claim.sourceQuote);
      if (range) {
        found = { source, range };
        break;
      }
    }
    if (!at || !found) {
      quote++;
      continue;
    }
    const sceneQuote = scene.slice(at.start, at.end);
    const sourceQuote = found.source.text.slice(found.range.start, found.range.end);
    if (plain(sceneQuote).text === plain(sourceQuote).text) {
      withdrawn++;
      continue;
    }
    findings.push({
      sourceKind: found.source.kind,
      sourceId: found.source.id,
      sceneQuote,
      sourceQuote,
      explanation: claim.explanation,
      certainty: claim.certainty,
    });
  }
  return { findings, quote, withdrawn };
}

export interface Placed {
  sourceKind: "entry" | "scene";
  sourceId: string;
  sceneQuote: string;
  sourceQuote: string;
}

/**
 * Whether two findings are the same one: same source, and quotes that touch in both texts.
 * False when an old quote is no longer in the text, since that text has been changed.
 */
export function sameFinding(a: Placed, b: Placed, scene: string, source: string): boolean {
  if (a.sourceKind !== b.sourceKind || a.sourceId !== b.sourceId) return false;
  const touch = (text: string, one: string, other: string) => {
    const p = plain(text);
    const x = findQuote(p, one);
    const y = findQuote(p, other);
    return x !== null && y !== null && overlaps(x, y);
  };
  return touch(scene, a.sceneQuote, b.sceneQuote) && touch(source, a.sourceQuote, b.sourceQuote);
}
