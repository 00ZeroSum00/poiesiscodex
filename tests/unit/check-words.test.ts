import { describe, expect, it } from "vitest";
import {
  checkOutcome,
  findable,
  leftOutLines,
  pauseText,
  sceneOutcome,
  timeLeft,
} from "@/shared/review/check-words.ts";
import type { StoryCheckDto, StoryCheckSceneDto } from "@/shared/schemas/story-checks.ts";

// What the Checks screen may and may not say (ADR-149).

const none = { quote: 0, withdrawn: 0, malformed: 0, repeated: 0, known: 0 };
const scene = (over: Partial<StoryCheckSceneDto>): StoryCheckSceneDto => ({
  sceneId: "s",
  label: "Dock",
  state: "checked",
  reason: null,
  detail: null,
  found: 0,
  leftOut: none,
  seconds: 1,
  ...over,
});
const check = (over: Partial<StoryCheckDto>, counts = {}): StoryCheckDto => ({
  id: "c",
  novelId: "n",
  state: "finished",
  reason: null,
  detail: null,
  modelId: "m",
  modelName: "Any model",
  thinking: false,
  gentle: true,
  counts: { total: 4, waiting: 0, checked: 4, notChecked: 0, skipped: 0, ...counts },
  found: 0,
  leftOut: none,
  now: null,
  secondsLeft: null,
  createdAt: "",
  finishedAt: null,
  ...over,
});

describe("what a result is called", () => {
  it("never calls a scene free of contradictions, whatever became of the answer", () => {
    const said = [
      scene({}),
      scene({ leftOut: { ...none, quote: 2 } }),
      scene({ found: 1 }),
      scene({ state: "not_checked", reason: "cut_off" }),
      scene({ state: "not_checked", reason: "unreadable", found: 1 }),
      scene({ state: "not_checked", reason: "provider" }),
      scene({ state: "skipped", reason: "excluded" }),
    ].map(sceneOutcome);
    for (const line of said) expect(line).not.toMatch(/\bno (possible )?contradiction/i);
    expect(said).toEqual([
      "Checked; the model reported nothing",
      "2 reports left out",
      "1 possible contradiction",
      "Not checked: the model’s answer was cut off",
      "Not checked: the model’s answer could not be read; 1 possible contradiction before that",
      "Not checked: the model stopped with an error",
      "Skipped: set to never be sent to AI",
    ]);
  });

  it("a whole check says what it could not do", () => {
    expect(checkOutcome(check({}))).toBe(
      "The model reported nothing in 4 checked scenes. It can miss things.",
    );
    expect(checkOutcome(check({}, { checked: 0, notChecked: 4 }))).toMatch(/says nothing about/);
    expect(checkOutcome(check({ found: 2 }, { checked: 3, notChecked: 1 }))).toBe(
      "2 possible contradictions added to your list. 1 scene could not be checked completely.",
    );
    expect(checkOutcome(check({ leftOut: { ...none, known: 1 } }))).toMatch(/1 report left out/);
  });

  it("gives the reasons for what was left out and for a stop", () => {
    expect(leftOutLines({ ...none, quote: 3, known: 1 })).toEqual([
      "3 quoted words that are not in your text",
      "1 already in your list",
    ]);
    expect(pauseText({ reason: "model_unavailable", detail: "It is off." })).toBe(
      "The model can’t be used now. It is off.",
    );
  });

  it("says roughly how long", () => {
    expect([20, 60, 600, 3600, 7100, 5400].map(timeLeft)).toEqual([
      "less than a minute left",
      "about 1 minute left",
      "about 10 minutes left",
      "about 1 hour left",
      "about 2 hours left",
      "about 1 hour 30 minutes left",
    ]);
  });
});

describe("finding a quote in the editor", () => {
  it("uses its longest paragraph, cut at a word", () => {
    expect(findable("Yes.\n\nShe had grey eyes.")).toBe("She had grey eyes.");
    const long = findable("word ".repeat(100));
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("word")).toBe(true);
    expect(findable("𠮷".repeat(200)).isWellFormed()).toBe(true);
    expect(findable(`a${"𠮷".repeat(200)}`).isWellFormed()).toBe(true);
  });
});
