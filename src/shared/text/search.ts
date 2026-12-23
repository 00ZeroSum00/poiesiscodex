import { proseText } from "@/shared/text/word-count.ts";

// Search text (ADR-073): everything an author wrote in a scene, beats and every section
// included, lower-cased with runs of white space collapsed. Matching is a plain substring
// test on this text, so the same function also places excerpts.

export const SEARCH_TEXT_MAX = 2_000_000;

export function normalizeForSearch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function docSearchText(doc: unknown): string {
  return normalizeForSearch(
    proseText(doc, { purpose: "export", includeBeats: true, includeExcludedSections: true }),
  ).slice(0, SEARCH_TEXT_MAX);
}
