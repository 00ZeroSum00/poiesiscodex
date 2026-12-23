import { describe, expect, it } from "vitest";
import {
  ANSWER_LENGTHS,
  ANSWER_WORDS_MAX,
  ANSWER_WORDS_MIN,
  answerTokens,
  lengthRequest,
} from "@/shared/ai/answer-length.ts";
import { BUILTIN_PROMPTS } from "@/server/ai/prompts/builtins.ts";

// Answer length and the name and title starters (P18-04, ADR-144, EXN-010).

describe("answer length", () => {
  it("offers lengths a request accepts, each labelled with its own number", () => {
    for (const { label, words } of ANSWER_LENGTHS) {
      expect(words).toBeGreaterThanOrEqual(ANSWER_WORDS_MIN);
      expect(words).toBeLessThanOrEqual(ANSWER_WORDS_MAX);
      expect(label).toContain(words.toLocaleString("en-US"));
      expect(lengthRequest(words)).toContain(String(words));
    }
  });

  it("leaves the model room to finish: more tokens than the words need", () => {
    for (const words of [ANSWER_WORDS_MIN, 150, 1500, ANSWER_WORDS_MAX])
      expect(answerTokens(words)).toBeGreaterThan(words * 1.5);
  });
});

describe("name and title starters", () => {
  it("are chat prompts with the author's voice, material and request", () => {
    for (const key of ["character-names", "place-names", "titles"]) {
      const prompt = BUILTIN_PROMPTS.find((p) => p.id === `builtin:chat-${key}`);
      expect(prompt, key).toMatchObject({ type: "chat", kind: "prompt", category: "Workshop" });
      expect(prompt?.systemTemplate).toContain("{{> writing-partner}}");
      expect(prompt?.userTemplate).toContain("{{request}}");
      expect(prompt?.modelDefaults.temperature).toBe(0.9);
    }
  });
});
