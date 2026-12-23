// How long a chat answer should be (P18-04, ADR-144), in words, because that is how writers
// measure text. The model is told the length, and the token limit leaves it room to finish.

export const ANSWER_WORDS_MIN = 20;
export const ANSWER_WORDS_MAX = 10_000;

export const ANSWER_LENGTHS = [
  { value: "short", label: "Short (about 150 words)", words: 150 },
  { value: "medium", label: "Medium (about 500 words)", words: 500 },
  { value: "long", label: "Long (about 1,500 words)", words: 1500 },
] as const;

/**
 * The token limit for an answer of so many words. English takes about 1.4 tokens a word, other
 * languages more; models also overshoot, and some think first. A limit reached is a cut answer.
 */
export function answerTokens(words: number): number {
  return words * 2 + 512;
}

/** Added after the author's message, and shown in the preview like everything that is sent. */
export function lengthRequest(words: number): string {
  return `(Answer in about ${String(words)} words.)`;
}
