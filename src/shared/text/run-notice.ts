import type { RunDto } from "@/shared/schemas/ai.ts";

// What to tell the author when a finished answer is not whole (ADR-140). Providers report
// "length" when the answer limit (or the model's context) ended the answer.

type Finished = Pick<
  RunDto,
  "status" | "finishReason" | "output" | "reasoning" | "usage" | "parameters"
>;

/** The answer has text but was cut at the limit, so it can be continued. */
export function cutShort(run: Finished): boolean {
  return run.status === "completed" && run.finishReason === "length" && run.output.trim() !== "";
}

export function runNotice(run: Finished): string | null {
  if (run.status !== "completed") return null;
  const tokens = run.usage?.outputTokens ?? run.parameters.maxOutput ?? null;
  const limit = tokens === null ? "" : ` (${tokens.toLocaleString("en-US")} tokens)`;
  if (cutShort(run)) return `The model reached its length limit${limit} and stopped mid-answer.`;
  if (run.output.trim() !== "") return null;
  if (run.finishReason === "length") {
    return run.reasoning.trim() === ""
      ? `The model reached its length limit${limit} before writing an answer.`
      : `The model used its whole length limit${limit} thinking and wrote no answer. Try again, choose another model, or raise its answer length in Settings → AI.`;
  }
  return "The model finished without writing an answer. Try again, or choose another model.";
}
