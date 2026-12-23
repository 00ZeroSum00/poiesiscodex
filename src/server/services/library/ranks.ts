import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

// Manual ordering with fractional-index keys (ADR-009). Keys compare byte-wise
// (COLLATE "C"), so the database and this code agree on order. Moving one item rewrites
// only its key; when keys grow long, the whole sibling list is rebalanced in the same
// transaction.

export const REBALANCE_AT = 32;

export function rankBetween(before: string | null, after: string | null): string {
  return generateKeyBetween(before, after);
}

export function evenRanks(count: number): string[] {
  return generateNKeysBetween(null, null, count);
}

export function needsRebalance(rank: string): boolean {
  return rank.length > REBALANCE_AT;
}

/**
 * Placeholder key for the first pass of a two-pass rewrite of a whole sibling list. Every
 * row in the unique scope is moved to its placeholder before any final key is written, so
 * placeholders only ever meet each other (unique per row id) and the final keys (distinct
 * by construction). Alphanumeric, so it passes the CHECK constraint.
 */
export function placeholderRank(id: string): string {
  return `Z${id.replaceAll("-", "")}`;
}
