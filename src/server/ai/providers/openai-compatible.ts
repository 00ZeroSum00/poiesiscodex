import "server-only";
import { ProviderError } from "@/server/ai/errors.ts";
import { assertOk, safeFetch, type SafeRequest } from "@/server/ai/net/safe-fetch.ts";
import { lines } from "@/server/ai/providers/lines.ts";
import {
  UNKNOWN_CAPABILITIES,
  type ChatDelta,
  type ConnectionTarget,
  type DiscoveredModel,
  type GenerationParameters,
  type ProviderAdapter,
} from "@/server/ai/providers/types.ts";

// Generic OpenAI-compatible endpoint (AI-003): GET {base}/models, POST {base}/chat/completions
// with Server-Sent Events. The base URL includes the version path (e.g. http://host:1234/v1).
// Limits are not part of this API, so they stay unknown until the owner sets them (ADR-082).

const DISCOVERY = { timeoutMs: 15_000, idleMs: 15_000 } as const;

function request(target: ConnectionTarget, extra: Omit<SafeRequest, "baseUrl">): SafeRequest {
  return {
    baseUrl: target.baseUrl,
    cloudConsent: target.cloudConsent,
    ...(target.policy ? { policy: target.policy } : {}),
    ...(target.resolver ? { resolver: target.resolver } : {}),
    ...(target.apiKey ? { headers: { authorization: `Bearer ${target.apiKey}` } } : {}),
    ...extra,
  };
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);
const asCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

async function fetchModels(target: ConnectionTarget, signal?: AbortSignal) {
  const response = await safeFetch(
    request(target, { path: "/models", ...DISCOVERY, ...(signal ? { signal } : {}) }),
  );
  await assertOk(response);
  const body = asRecord(await response.json());
  if (!Array.isArray(body.data)) throw new ProviderError("bad_response");
  return { location: response.location, data: body.data };
}

export const openAiCompatibleAdapter: ProviderAdapter = {
  kind: "openai_compatible",

  async testConnection(target, signal) {
    const { location, data } = await fetchModels(target, signal);
    return { ok: true, location, detail: `${String(data.length)} models listed` };
  },

  async listModels(target, signal) {
    const { data } = await fetchModels(target, signal);
    const models: DiscoveredModel[] = [];
    for (const raw of data.slice(0, 500)) {
      const id = asString(asRecord(raw).id);
      if (!id) continue;
      models.push({ modelId: id, displayName: id, capabilities: { ...UNKNOWN_CAPABILITIES } });
    }
    return models;
  },

  supportedParameters() {
    const keys: (keyof GenerationParameters)[] = ["temperature", "topP", "maxOutput", "stop"];
    return keys;
  },

  async *streamChat(target, chat, signal): AsyncIterable<ChatDelta> {
    const p = chat.parameters;
    const body: Record<string, unknown> = {
      model: chat.model,
      messages: chat.messages,
      stream: true,
      ...(p.temperature === undefined ? {} : { temperature: p.temperature }),
      ...(p.topP === undefined ? {} : { top_p: p.topP }),
      ...(p.maxOutput === undefined ? {} : { max_tokens: p.maxOutput }),
      ...(p.stop && p.stop.length > 0 ? { stop: p.stop.slice(0, 4) } : {}),
    };
    const response = await safeFetch(
      request(target, {
        path: "/chat/completions",
        method: "POST",
        body,
        signal,
        timeoutMs: target.timeoutMs,
        idleMs: target.timeoutMs,
        maxBytes: 64 << 20,
      }),
    );
    await assertOk(response);
    let finishReason: string | null = null;
    let sawDone = false;
    for await (const line of lines(response.chunks())) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        sawDone = true;
        break;
      }
      let event: Record<string, unknown>;
      try {
        event = asRecord(JSON.parse(data));
      } catch {
        throw new ProviderError("bad_response");
      }
      if (event.error !== undefined) {
        const error = asRecord(event.error);
        throw new ProviderError("provider_error", asString(error.message) ?? undefined);
      }
      const choice = asRecord(Array.isArray(event.choices) ? event.choices[0] : undefined);
      const delta = asRecord(choice.delta);
      const reasoning = asString(delta.reasoning_content) ?? asString(delta.reasoning);
      const content = asString(delta.content);
      if (reasoning) yield { type: "reasoning", text: reasoning };
      if (content) yield { type: "text", text: content };
      finishReason = asString(choice.finish_reason) ?? finishReason;
      const usage = asRecord(event.usage);
      if (event.usage !== undefined && event.usage !== null) {
        yield {
          type: "usage",
          inputTokens: asCount(usage.prompt_tokens),
          outputTokens: asCount(usage.completion_tokens),
        };
      }
    }
    if (!sawDone && finishReason === null) {
      throw new ProviderError("bad_response", "The answer ended without finishing.");
    }
    yield { type: "done", finishReason };
  },
};
