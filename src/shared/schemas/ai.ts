import { z } from "zod";

// AI gateway shapes shared by the server and the browser (Phase 7, ADR-079…084).
// Secrets are write-only: no DTO ever carries one.

export const PROVIDER_TYPES = ["ollama", "openai_compatible", "mock"] as const;
export type ProviderTypeDto = (typeof PROVIDER_TYPES)[number];
export const PROVIDER_TYPE_LABEL: Record<ProviderTypeDto, string> = {
  ollama: "Ollama",
  openai_compatible: "OpenAI-compatible",
  mock: "Test provider",
};

export const GENERATION_STATUSES = [
  "queued",
  "running",
  "completed",
  "canceled",
  "failed",
  "interrupted",
] as const;
export type GenerationStatusDto = (typeof GENERATION_STATUSES)[number];
export const FINISHED_STATUSES: readonly GenerationStatusDto[] = [
  "completed",
  "canceled",
  "failed",
  "interrupted",
];

const name = z.string().trim().min(1, { error: "Enter a name." }).max(80);
const apiKey = z.string().trim().min(1).max(1000);

export const connectionCreateSchema = z.object({
  name,
  type: z.enum(PROVIDER_TYPES),
  baseUrl: z.string().trim().max(500).default(""),
  apiKey: apiKey.optional(),
  timeoutSeconds: z.number().int().min(5).max(1800).default(300),
  maxConcurrency: z.number().int().min(1).max(8).optional(),
  cloudConsent: z.boolean().default(false),
});
export type ConnectionCreate = z.input<typeof connectionCreateSchema>;

export const connectionUpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: name.optional(),
  baseUrl: z.string().trim().max(500).optional(),
  /** A string sets the key, null removes it, absent keeps it. */
  apiKey: apiKey.nullable().optional(),
  enabled: z.boolean().optional(),
  timeoutSeconds: z.number().int().min(5).max(1800).optional(),
  maxConcurrency: z.number().int().min(1).max(8).optional(),
  cloudConsent: z.boolean().optional(),
});
export type ConnectionUpdate = z.input<typeof connectionUpdateSchema>;

export interface ConnectionDto {
  id: string;
  name: string;
  type: ProviderTypeDto;
  baseUrl: string;
  location: "local" | "cloud";
  hasSecret: boolean;
  /** "unreadable": sealed with another DATA_ENCRYPTION_KEY or damaged — re-enter it. */
  secretState: "none" | "ok" | "unreadable";
  enabled: boolean;
  cloudConsent: boolean;
  timeoutSeconds: number;
  maxConcurrency: number;
  lastTest: { at: string; ok: boolean; error: string | null } | null;
  modelCount: number;
  version: number;
  archived: boolean;
}

export interface ConnectionTestDto {
  ok: boolean;
  location: "local" | "cloud" | null;
  detail: string | null;
  category: string | null;
  message: string | null;
}

export interface AiStatusDto {
  cloudAllowed: boolean;
  mockAvailable: boolean;
  encryptionKey: boolean;
  suggestedOllamaUrl: string | null;
  localEndpoints: string[];
}

/** One capability value and where it came from. Unknown values are never guessed. */
export interface Sourced<T> {
  value: T | null;
  source: "provider" | "owner" | "unknown";
}

export interface ModelCapabilitiesDto {
  contextWindow: Sourced<number>;
  maxOutput: Sourced<number>;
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

export const generationParametersSchema = z.object({
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  maxOutput: z.number().int().min(1).max(262_144).optional(),
  stop: z.array(z.string().min(1).max(50)).max(4).optional(),
  reasoning: z.boolean().optional(),
});
export type GenerationParametersDto = z.infer<typeof generationParametersSchema>;

export const modelUpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  displayName: name.optional(),
  enabled: z.boolean().optional(),
  overrides: z
    .object({
      contextWindow: z.number().int().min(256).max(10_000_000).nullable().optional(),
      maxOutput: z.number().int().min(1).max(1_000_000).nullable().optional(),
    })
    .optional(),
  defaults: generationParametersSchema.optional(),
});
export type ModelUpdate = z.input<typeof modelUpdateSchema>;

export interface ModelDto {
  id: string;
  connectionId: string;
  connectionName: string;
  providerType: ProviderTypeDto;
  location: "local" | "cloud";
  modelId: string;
  displayName: string;
  capabilities: ModelCapabilitiesDto;
  defaults: GenerationParametersDto;
  available: boolean;
  enabled: boolean;
  /** Usable now: model and connection enabled, model available, connection not archived. */
  usable: boolean;
  lastSeenAt: string | null;
  version: number;
}

export interface DiscoveryDto {
  added: number;
  updated: number;
  missing: number;
  models: ModelDto[];
}

export const collectionCreateSchema = z.object({ name });
export const collectionUpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: name.optional(),
  modelIds: z.array(z.uuid()).max(200).optional(),
});
export const collectionMoveSchema = z.object({
  expectedVersion: z.number().int().min(1),
  direction: z.enum(["up", "down"]),
});

export interface CollectionDto {
  id: string;
  name: string;
  modelIds: string[];
  version: number;
}

export const RUN_PROMPT_MAX = 20_000;
export const runCreateSchema = z.object({
  modelId: z.uuid(),
  prompt: z.string().trim().min(1, { error: "Write something to send." }).max(RUN_PROMPT_MAX),
  system: z.string().trim().max(8000).optional(),
  parameters: generationParametersSchema.optional(),
});
export type RunCreate = z.input<typeof runCreateSchema>;

export interface RunDto {
  id: string;
  status: GenerationStatusDto;
  task: string;
  modelId: string | null;
  modelName: string;
  providerName: string;
  providerType: ProviderTypeDto;
  providerLocation: "local" | "cloud";
  parameters: GenerationParametersDto;
  /** Parameters asked for that this provider cannot take (not sent). */
  droppedParameters: string[];
  inputChars: number;
  /** Characters ÷ 4: an estimate, labelled as such. */
  inputTokensEstimate: number;
  usage: { inputTokens: number | null; outputTokens: number | null } | null;
  output: string;
  reasoning: string;
  finishReason: string | null;
  errorCategory: string | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  firstTokenAt: string | null;
  finishedAt: string | null;
  /** Runs ahead of this one on the same connection, while queued. */
  queuePosition: number | null;
  /** Phase 9: the scene and place a draft is for, and what the author did with it. */
  sceneId: string | null;
  baseContentVersion: number | null;
  target: RunTargetDto | null;
  outcome: RunOutcomeDto | null;
}

export type RunTargetDto =
  | { kind: "beat"; beatId: string | null }
  | { kind: "selection"; chars: number; occurrence: number }
  | { kind: "summary" }
  | { kind: "chat"; threadId: string };

export const RUN_OUTCOMES = ["accepted", "replaced", "inserted", "dismissed"] as const;
export type RunOutcomeDto = (typeof RUN_OUTCOMES)[number];

export const runOutcomeSchema = z.strictObject({ outcome: z.enum(RUN_OUTCOMES) });

/** Server-Sent Events from GET /ai/runs/:id/stream. */
export type RunStreamEvent =
  | { type: "snapshot"; run: RunDto }
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "status"; run: RunDto };

/** False for a model that only turns text into numbers (an embedding model). */
export const writesText = (model: ModelDto): boolean =>
  !model.capabilities.embeddings || model.capabilities.structured;
