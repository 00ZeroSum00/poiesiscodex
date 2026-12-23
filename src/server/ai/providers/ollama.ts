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
  type ModelCapabilities,
  type ProviderAdapter,
} from "@/server/ai/providers/types.ts";

// Native Ollama REST API (AI-002): /api/version, /api/tags, /api/show, /api/chat (NDJSON).
// Ollama stops generating when the client disconnects, which is how a run is cancelled.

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
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

/** Reads /api/show: context length from model_info "<arch>.context_length", capabilities. */
export function capabilitiesFromShow(show: unknown, tagDetails: unknown): ModelCapabilities {
  const body = asRecord(show);
  const info = asRecord(body.model_info);
  const details = { ...asRecord(tagDetails), ...asRecord(body.details) };
  const arch = asString(info["general.architecture"]);
  const contextWindow = arch ? asCount(info[`${arch}.context_length`]) : null;
  const caps = Array.isArray(body.capabilities)
    ? body.capabilities.filter((c): c is string => typeof c === "string")
    : [];
  return {
    ...UNKNOWN_CAPABILITIES,
    contextWindow,
    streaming: true,
    reasoning: caps.includes("thinking"),
    vision: caps.includes("vision"),
    tools: caps.includes("tools"),
    embeddings: caps.includes("embedding"),
    // Ollama accepts a JSON schema in `format` for completion models.
    structured: caps.includes("completion"),
    family: asString(details.family),
    parameterSize: asString(details.parameter_size),
    quantization: asString(details.quantization_level),
  };
}

export const ollamaAdapter: ProviderAdapter = {
  kind: "ollama",

  async testConnection(target, signal) {
    const response = await safeFetch(
      request(target, { path: "/api/version", ...DISCOVERY, ...(signal ? { signal } : {}) }),
    );
    await assertOk(response);
    const body = asRecord(await response.json());
    const version = asString(body.version);
    return { ok: true, location: response.location, detail: version ? `Ollama ${version}` : null };
  },

  async listModels(target, signal) {
    const tagsResponse = await safeFetch(
      request(target, { path: "/api/tags", ...DISCOVERY, ...(signal ? { signal } : {}) }),
    );
    await assertOk(tagsResponse);
    const tags = asRecord(await tagsResponse.json());
    const list = Array.isArray(tags.models) ? tags.models : [];
    const models: DiscoveredModel[] = [];
    for (const raw of list.slice(0, 500)) {
      const tag = asRecord(raw);
      const name = asString(tag.name) ?? asString(tag.model);
      if (!name) continue;
      const showResponse = await safeFetch(
        request(target, {
          path: "/api/show",
          method: "POST",
          body: { model: name },
          ...DISCOVERY,
          maxBytes: 4 << 20,
          ...(signal ? { signal } : {}),
        }),
      );
      let capabilities: ModelCapabilities;
      if (showResponse.status >= 200 && showResponse.status < 300) {
        capabilities = capabilitiesFromShow(await showResponse.json(), tag.details);
      } else {
        await showResponse.text().catch(() => "");
        capabilities = capabilitiesFromShow({}, tag.details);
      }
      models.push({ modelId: name, displayName: name, capabilities });
    }
    return models;
  },

  supportedParameters(capabilities) {
    const keys: (keyof GenerationParameters)[] = ["temperature", "topP", "maxOutput", "stop"];
    if (capabilities.reasoning) keys.push("reasoning");
    return keys;
  },

  async *streamChat(target, chat, signal): AsyncIterable<ChatDelta> {
    const p = chat.parameters;
    const options: Record<string, unknown> = {};
    if (p.temperature !== undefined) options.temperature = p.temperature;
    if (p.topP !== undefined) options.top_p = p.topP;
    if (p.maxOutput !== undefined) options.num_predict = p.maxOutput;
    if (p.stop && p.stop.length > 0) options.stop = p.stop;
    // Without num_ctx Ollama uses its own (often 4096) and silently cuts longer prompts.
    if (chat.contextLength !== undefined) options.num_ctx = chat.contextLength;
    const body: Record<string, unknown> = {
      model: chat.model,
      messages: chat.messages,
      stream: true,
      ...(Object.keys(options).length > 0 ? { options } : {}),
      ...(chat.answerSchema && chat.capabilities.structured ? { format: chat.answerSchema } : {}),
      ...(chat.capabilities.reasoning && p.reasoning !== undefined ? { think: p.reasoning } : {}),
    };
    const response = await safeFetch(
      request(target, {
        path: "/api/chat",
        method: "POST",
        body,
        signal,
        timeoutMs: target.timeoutMs,
        idleMs: target.timeoutMs,
        maxBytes: 64 << 20,
      }),
    );
    await assertOk(response);
    let finished = false;
    for await (const line of lines(response.chunks())) {
      if (!line.trim()) continue;
      let event: Record<string, unknown>;
      try {
        event = asRecord(JSON.parse(line));
      } catch {
        throw new ProviderError("bad_response");
      }
      if (typeof event.error === "string") throw new ProviderError("provider_error", event.error);
      const message = asRecord(event.message);
      const thinking = asString(message.thinking);
      const content = asString(message.content);
      if (thinking) yield { type: "reasoning", text: thinking };
      if (content) yield { type: "text", text: content };
      if (event.done === true) {
        yield {
          type: "usage",
          inputTokens: asCount(event.prompt_eval_count),
          outputTokens: asCount(event.eval_count),
        };
        yield { type: "done", finishReason: asString(event.done_reason) };
        finished = true;
      }
    }
    if (!finished) throw new ProviderError("bad_response", "The answer ended without finishing.");
  },

  async embed(target, { model, texts }, signal) {
    const response = await safeFetch(
      request(target, {
        path: "/api/embed",
        method: "POST",
        body: { model, input: texts, truncate: true },
        ...(signal ? { signal } : {}),
        timeoutMs: target.timeoutMs,
        idleMs: target.timeoutMs,
        maxBytes: 32 << 20,
      }),
    );
    await assertOk(response);
    const { embeddings } = asRecord(await response.json());
    // The caller checks the numbers themselves, for every provider alike.
    if (!Array.isArray(embeddings)) throw new ProviderError("bad_response");
    return embeddings as number[][];
  },
};
