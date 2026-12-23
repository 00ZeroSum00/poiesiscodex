import type { ChatRequest } from "@/server/ai/providers/types.ts";

// Pretend models for story checks (ADR-148), part of the test provider. They know one thing:
// "<Name> has <colour> eyes" in the scene against the same name with another colour in a source.
// Each answers in one of the ways real models did in the Phase 19 trial, so the program can be
// tested against all of them without a real model.

export const MOCK_CHECK_MODELS = [
  /** Answers as asked. */
  "check-good",
  /** Good, after a second and a half. */
  "check-slow",
  /** Finds nothing. */
  "check-none",
  /** Thinks until the answer limit when thinking is on; otherwise good. */
  "check-thinker",
  /** Stops in the middle of the list. */
  "check-cut",
  /** Talks around the answer and names things its own way. */
  "check-chatty",
  /** Never answers in the form asked for. */
  "check-prose",
  /** Unreadable the first time, good the second. */
  "check-second-try",
  /** Ends without a word. */
  "check-silent",
  /** Quotes that aren't in the text, or are put together from two places. */
  "check-misquote",
  /** Quotes the source as if it were the scene. */
  "check-mixed-up",
  /** Reports passages that agree, and takes its own finding back. */
  "check-withdraws",
  /** The same finding three times, with other marks and longer quotes. */
  "check-repeats",
  /** The provider fails. */
  "check-fails",
] as const;

export interface MockAnswer {
  reasoning: string;
  text: string;
  delayMs: number;
  finishReason: "stop" | "length";
  fails: boolean;
}

interface Pair {
  scene: string;
  mark: string;
  source: string;
}

const EYES = /(\p{Lu}\p{L}+) (?:has|had) (\p{L}+) eyes/gu;

function pairsIn(prompt: string): Pair[] {
  const scene = /\[\[begin scene[^\]]*\]\]\n([\s\S]*?)\n\[\[end scene\]\]/.exec(prompt)?.[1] ?? "";
  const pairs: Pair[] = [];
  for (const block of prompt.matchAll(
    /\[\[begin source ([CS]\d+)[^\]]*\]\]\n([\s\S]*?)\n\[\[end source/g,
  )) {
    for (const there of (block[2] ?? "").matchAll(EYES)) {
      for (const here of scene.matchAll(EYES)) {
        if (here[1] === there[1] && here[2] !== there[2]) {
          pairs.push({ scene: here[0], mark: block[1] ?? "", source: there[0] });
        }
      }
    }
  }
  return pairs;
}

const asked = new Set<string>();

export function mockCheckAnswer(chat: ChatRequest): MockAnswer {
  const prompt = chat.messages.map((m) => m.content).join("\n");
  const pairs = pairsIn(prompt);
  const item = (p: Pair, changes: object = {}) => ({
    scene_quote: p.scene,
    source: p.mark,
    source_quote: p.source,
    explanation: "The colour of the eyes is not the same.",
    conflict: true,
    certainty: "likely",
    ...changes,
  });
  const list = (findings: object[]) => JSON.stringify({ findings });
  const good = list(pairs.map((p) => item(p)));
  const answer: MockAnswer = {
    reasoning: "",
    text: good,
    delayMs: 0,
    finishReason: "stop",
    fails: false,
  };
  switch (chat.model) {
    case "check-slow":
      return { ...answer, delayMs: 1500 };
    case "check-none":
      return { ...answer, text: list([]) };
    case "check-thinker":
      return chat.parameters.reasoning
        ? {
            ...answer,
            reasoning: "Is that so? Let me look again. ".repeat(20),
            text: "",
            finishReason: "length",
          }
        : answer;
    case "check-cut":
      return { ...answer, text: good.slice(0, -20), finishReason: "length" };
    case "check-chatty":
      return {
        ...answer,
        text: `<think>The form is {"findings": []}, I believe.</think>Of course! Here is what I found:\n\n\`\`\`json\n${JSON.stringify(
          pairs.map((p) => ({
            sceneQuote: `“${p.scene.toUpperCase()}.”`,
            Source: `[${p.mark}]`,
            "source quote": `'${p.source}'`,
            Explanation: "Different\ncolours.",
            Certainty: "Certain",
          })),
          null,
          2,
        )}\n\`\`\`\n\nLet me know if you need anything else {or not}.`,
      };
    case "check-prose":
      return { ...answer, text: "I read the scene and everything seems fine to me." };
    case "check-second-try": {
      const first = !asked.delete(prompt);
      if (first) asked.add(prompt);
      return first ? { ...answer, text: "Let me see." } : answer;
    }
    case "check-silent":
      return { ...answer, text: "" };
    case "check-misquote":
      return {
        ...answer,
        text: list(
          pairs.flatMap((p) => [
            item(p, { scene_quote: `${p.scene} and a wooden leg` }),
            item(p, { source_quote: `${p.source} … and she was tall` }),
          ]),
        ),
      };
    case "check-mixed-up":
      return { ...answer, text: list(pairs.map((p) => item(p, { scene_quote: p.source }))) };
    case "check-withdraws":
      return {
        ...answer,
        text: list(
          pairs.flatMap((p) => [
            item(p, { explanation: "On reflection both can be true.", conflict: false }),
            item(p, { source_quote: p.source, scene_quote: p.source }),
          ]),
        ),
      };
    case "check-repeats":
      return {
        ...answer,
        text: list(
          pairs.flatMap((p) => [
            item(p),
            item(p, { source: "S9", explanation: "Again." }),
            item(p, { scene_quote: p.scene.slice(0, -5), certainty: "certain" }),
          ]),
        ),
      };
    case "check-fails":
      return { ...answer, fails: true };
    default:
      return answer;
  }
}
