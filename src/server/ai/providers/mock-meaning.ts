import { ProviderError } from "@/server/ai/errors.ts";

// Pretend embedding models (P19-04): texts sharing words or listed synonyms get similar vectors.
//   meaning           works; fails on a text containing CANNOTREAD;
//   meaning-other     works, with another size of vector;
//   meaning-fails     always a provider error;
//   meaning-short     leaves out the last vector;
//   meaning-nonsense  vectors that aren't numbers.

export const MOCK_MEANING_MODELS = [
  "meaning",
  "meaning-other",
  "meaning-fails",
  "meaning-short",
  "meaning-nonsense",
] as const;

const SAME = [
  ["ship", "boat", "vessel", "schooner"],
  ["afraid", "scared", "terrified", "fear"],
  ["storm", "gale", "tempest"],
  ["wept", "cried", "tears", "sobbed"],
];
const COMMON = new Set(["the", "and", "was", "were", "had", "that", "with", "her", "his", "for"]);

export function mockVector(text: string, size = 96): number[] {
  const vector = Array.from({ length: size }, () => 0.01);
  for (const word of text.toLowerCase().match(/\p{L}{3,}/gu) ?? []) {
    if (COMMON.has(word)) continue;
    const root = SAME.find((list) => list.includes(word))?.[0] ?? word;
    let hash = 7;
    for (const char of root) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003;
    vector[hash % size] = (vector[hash % size] ?? 0) + 1;
  }
  return vector;
}

export function mockMeaning(model: string, texts: string[]): number[][] {
  if (model === "meaning-fails" || texts.some((t) => t.includes("CANNOTREAD"))) {
    throw new ProviderError("provider_error", "The test provider failed on purpose.");
  }
  if (!(MOCK_MEANING_MODELS as readonly string[]).includes(model)) {
    throw new ProviderError("not_found", "The test provider has no such model.");
  }
  const vectors = texts.map((t) => mockVector(t, model === "meaning-other" ? 48 : 96));
  if (model === "meaning-short") return vectors.slice(0, -1);
  if (model === "meaning-nonsense") return vectors.map((v) => v.map(() => Number.NaN));
  return vectors;
}
