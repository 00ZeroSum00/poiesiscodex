import { describe, expect, it } from "vitest";
import { cutShort, runNotice } from "@/shared/text/run-notice.ts";

const run = {
  status: "completed" as const,
  finishReason: "stop",
  output: "A whole answer.",
  reasoning: "",
  usage: { inputTokens: 10, outputTokens: 1024 },
  parameters: { maxOutput: 1024 },
};

describe("notices about answers that are not whole (ADR-140)", () => {
  it("says nothing about a whole, running, stopped or failed answer", () => {
    expect(runNotice(run)).toBeNull();
    for (const status of ["queued", "running", "canceled", "failed"] as const) {
      expect(runNotice({ ...run, status, finishReason: "length", output: "" })).toBeNull();
      expect(cutShort({ ...run, status, finishReason: "length" })).toBe(false);
    }
  });

  it("says an answer was cut at the limit, with the number of tokens", () => {
    const cut = { ...run, finishReason: "length" };
    expect(cutShort(cut)).toBe(true);
    expect(runNotice(cut)).toBe(
      "The model reached its length limit (1,024 tokens) and stopped mid-answer.",
    );
    expect(runNotice({ ...cut, usage: null, parameters: {} })).toBe(
      "The model reached its length limit and stopped mid-answer.",
    );
  });

  it("explains a blank answer: all thinking, no room, or nothing written", () => {
    const blank = { ...run, output: " ", finishReason: "length" };
    expect(cutShort(blank)).toBe(false);
    expect(runNotice({ ...blank, reasoning: "Hmm." })).toMatch(/limit \(1,024 tokens\) thinking/);
    expect(runNotice(blank)).toMatch(/before writing an answer/);
    expect(runNotice({ ...blank, finishReason: "stop" })).toMatch(/without writing an answer/);
  });
});
