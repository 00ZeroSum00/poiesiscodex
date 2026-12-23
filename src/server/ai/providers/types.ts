import "server-only";
import type { NetworkPolicy, Resolver } from "@/server/ai/net/safe-fetch.ts";

// One interface for every provider (MP§9.1, ADR-082). Adapters translate to and from the
// provider's wire format; everything above them sees only these shapes.

export type ProviderKind = "mock" | "ollama" | "openai_compatible";

export interface ConnectionTarget {
  type: ProviderKind;
  baseUrl: string;
  /** Decrypted API key, if any. Only adapters see it, only as a request header. */
  apiKey: string | null;
  timeoutMs: number;
  cloudConsent: boolean;
  /** Tests inject these; production uses the environment policy and system DNS. */
  policy?: NetworkPolicy;
  resolver?: Resolver;
}

/** What a provider says about a model. `null` means unknown — never guessed. */
export interface ModelCapabilities {
  contextWindow: number | null;
  maxOutput: number | null;
  streaming: boolean;
  reasoning: boolean;
  vision: boolean;
  tools: boolean;
  embeddings: boolean;
  structured: boolean;
  family: string | null;
  parameterSize: string | null;
  quantization: string | null;
}

export interface DiscoveredModel {
  modelId: string;
  displayName: string;
  capabilities: ModelCapabilities;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Normalised generation parameters; adapters send only what the provider supports. */
export interface GenerationParameters {
  temperature?: number;
  topP?: number;
  maxOutput?: number;
  stop?: string[];
  reasoning?: boolean;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  parameters: GenerationParameters;
  capabilities: ModelCapabilities;
  /** Context to allocate, where the provider takes one (Ollama num_ctx, ADR-091). */
  contextLength?: number;
  /** JSON schema the answer should follow; sent only to models that can be held to one (ADR-148). */
  answerSchema?: object;
}

export type ChatDelta =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "usage"; inputTokens: number | null; outputTokens: number | null }
  | { type: "done"; finishReason: string | null };

export interface ConnectionCheck {
  ok: true;
  location: "local" | "cloud";
  /** Provider version or name when it reports one. */
  detail: string | null;
}

export interface ProviderAdapter {
  readonly kind: ProviderKind;
  testConnection(target: ConnectionTarget, signal?: AbortSignal): Promise<ConnectionCheck>;
  listModels(target: ConnectionTarget, signal?: AbortSignal): Promise<DiscoveredModel[]>;
  /** Parameters this adapter can pass on; others are dropped and reported. */
  supportedParameters(capabilities: ModelCapabilities): (keyof GenerationParameters)[];
  streamChat(
    target: ConnectionTarget,
    request: ChatRequest,
    signal: AbortSignal,
  ): AsyncIterable<ChatDelta>;
  /** One vector per text, in order (search by meaning, ADR-150). Absent: the provider can't. */
  embed?(
    target: ConnectionTarget,
    request: { model: string; texts: string[] },
    signal?: AbortSignal,
  ): Promise<number[][]>;
}

export const UNKNOWN_CAPABILITIES: ModelCapabilities = {
  contextWindow: null,
  maxOutput: null,
  streaming: true,
  reasoning: false,
  vision: false,
  tools: false,
  embeddings: false,
  structured: false,
  family: null,
  parameterSize: null,
  quantization: null,
};
