import "server-only";
import { ProviderError } from "@/server/ai/errors.ts";
import { MOCK_CHECK_MODELS, mockCheckAnswer } from "@/server/ai/providers/mock-checks.ts";
import { MOCK_MEANING_MODELS, mockMeaning } from "@/server/ai/providers/mock-meaning.ts";
import {
  UNKNOWN_CAPABILITIES,
  type ChatDelta,
  type GenerationParameters,
  type ModelCapabilities,
  type ProviderAdapter,
} from "@/server/ai/providers/types.ts";

// Deterministic test provider (AI-016, ADR-082). No network. Exists only with AI_MOCK=on and
// is labelled "Test provider" wherever it appears. Models:
//   echo       repeats the last user message, word by word;
//   slow       one word every 150 ms for a long time (for stop/cancel tests);
//   fail       a few words, then a provider error;
//   reasoning  reasoning text first, then the answer;
//   check-…    story checks, each answering in its own way (mock-checks.ts);
//   meaning…   search by meaning (mock-meaning.ts).

const CAPS: ModelCapabilities = {
  ...UNKNOWN_CAPABILITIES,
  contextWindow: 8192,
  maxOutput: 1024,
  family: "mock",
};

export const MOCK_MODELS = ["echo", "slow", "fail", "reasoning"] as const;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ProviderError("canceled"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ProviderError("canceled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function words(text: string): string[] {
  return text.split(/(?<=\s)/).filter((part) => part.length > 0);
}

export const mockAdapter: ProviderAdapter = {
  kind: "mock",

  testConnection() {
    return Promise.resolve({ ok: true, location: "local", detail: "Test provider" });
  },

  listModels() {
    return Promise.resolve([
      ...[...MOCK_MODELS, ...MOCK_CHECK_MODELS].map((modelId) => ({
        modelId,
        displayName: `Test ${modelId}`,
        capabilities: {
          ...CAPS,
          reasoning: modelId === "reasoning" || modelId === "check-thinker",
        },
      })),
      ...MOCK_MEANING_MODELS.map((modelId) => ({
        modelId,
        displayName: `Test ${modelId}`,
        capabilities: { ...CAPS, streaming: false, maxOutput: null, embeddings: true },
      })),
    ]);
  },

  embed(_target, { model, texts }) {
    return Promise.resolve(mockMeaning(model, texts));
  },

  supportedParameters(capabilities) {
    const keys: (keyof GenerationParameters)[] = ["temperature", "topP", "maxOutput", "stop"];
    if (capabilities.reasoning) keys.push("reasoning");
    return keys;
  },

  async *streamChat(_target, chat, signal): AsyncIterable<ChatDelta> {
    const last = [...chat.messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const limit = chat.parameters.maxOutput ?? Number.POSITIVE_INFINITY;
    let sent = 0;
    const emit = (text: string): ChatDelta | null => {
      if (sent >= limit) return null;
      sent++;
      return { type: "text", text };
    };
    if ((MOCK_CHECK_MODELS as readonly string[]).includes(chat.model)) {
      const answer = mockCheckAnswer(chat);
      await wait(answer.delayMs, signal);
      if (answer.reasoning) yield { type: "reasoning", text: answer.reasoning };
      if (answer.fails) {
        throw new ProviderError("provider_error", "The test provider failed on purpose.");
      }
      if (answer.text) yield { type: "text", text: answer.text };
      yield { type: "usage", inputTokens: Math.ceil(last.length / 4), outputTokens: null };
      yield { type: "done", finishReason: answer.finishReason };
      return;
    }
    switch (chat.model) {
      case "echo": {
        for (const word of words(`Echo: ${last}`)) {
          await wait(10, signal);
          const delta = emit(word);
          if (!delta) break;
          yield delta;
        }
        break;
      }
      case "slow": {
        for (let i = 1; i <= 2000; i++) {
          await wait(150, signal);
          const delta = emit(`word${String(i)} `);
          if (!delta) break;
          yield delta;
        }
        break;
      }
      case "fail": {
        for (const word of words("This answer will break ")) {
          await wait(10, signal);
          yield { type: "text", text: word };
        }
        throw new ProviderError("provider_error", "The test provider failed on purpose.");
      }
      case "reasoning": {
        for (const word of words("Thinking about the request. ")) {
          await wait(10, signal);
          // Thinking uses up the answer limit too, as it does in real models.
          if (sent >= limit) break;
          sent++;
          yield { type: "reasoning", text: word };
        }
        for (const word of words(`Answer: ${last}`)) {
          await wait(10, signal);
          const delta = emit(word);
          if (!delta) break;
          yield delta;
        }
        break;
      }
      default:
        throw new ProviderError("not_found", "The test provider has no such model.");
    }
    yield { type: "usage", inputTokens: Math.ceil(last.length / 4), outputTokens: sent };
    yield { type: "done", finishReason: sent >= limit ? "length" : "stop" };
  },
};
