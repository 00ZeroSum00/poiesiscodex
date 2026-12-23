import "server-only";
import type { ModelConnection, ModelDefinition } from "@/generated/prisma/client.ts";
import { ProviderError } from "@/server/ai/errors.ts";
import { openSecret, SecretKeyMissing, SecretUnreadable } from "@/server/ai/secret-box.ts";
import type { ConnectionTarget, ModelCapabilities } from "@/server/ai/providers/types.ts";
import { UNKNOWN_CAPABILITIES } from "@/server/ai/providers/types.ts";
import { serverEnv } from "@/server/env.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import type {
  ConnectionDto,
  GenerationParametersDto,
  ModelCapabilitiesDto,
  ModelDto,
} from "@/shared/schemas/ai.ts";
import { generationParametersSchema } from "@/shared/schemas/ai.ts";

// Helpers shared by the AI services (Phase 7).

export const MOCK_BASE_URL = "mock://test";

export function aiWorkspace(actor: Actor, action: "ai.manage" | "ai.use"): string {
  if (!actor.workspace) throw notFound();
  assertCan(actor, action, { type: "workspace", id: actor.workspace.id });
  return actor.workspace.id;
}

export const mockEnabled = () => serverEnv().AI_MOCK === "on";
export const cloudAllowed = () => serverEnv().ALLOW_CLOUD_AI === "true";

/** A provider failure as an API error: setup problems are 400, the rest 502. */
export function providerApiError(error: ProviderError): ApiError {
  const setup = ["policy", "cloud_disabled", "consent_required", "not_configured"];
  return new ApiError(
    setup.includes(error.category) ? "invalid_request" : "provider_failed",
    error.message,
    {
      details: { category: error.category },
    },
  );
}

export function secretState(row: ModelConnection): ConnectionDto["secretState"] {
  if (!row.secret) return "none";
  try {
    openSecret(row.secret, { workspaceId: row.workspaceId, connectionId: row.id });
    return "ok";
  } catch {
    return "unreadable";
  }
}

/** What an adapter needs to reach a connection. The key is opened only here. */
export function targetFor(row: ModelConnection): ConnectionTarget {
  let apiKey: string | null = null;
  if (row.secret) {
    try {
      apiKey = openSecret(row.secret, { workspaceId: row.workspaceId, connectionId: row.id });
    } catch (error) {
      if (error instanceof SecretKeyMissing) {
        throw new ProviderError("not_configured", "DATA_ENCRYPTION_KEY is not set on this server.");
      }
      if (error instanceof SecretUnreadable) {
        throw new ProviderError("not_configured", "Re-enter the API key for this connection.");
      }
      throw error;
    }
  }
  return {
    type: row.type,
    baseUrl: row.baseUrl,
    apiKey,
    timeoutMs: row.timeoutMs,
    cloudConsent: row.cloudConsentAt !== null,
  };
}

export function connectionDto(row: ModelConnection, modelCount: number): ConnectionDto {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    baseUrl: row.type === "mock" ? "" : row.baseUrl,
    location: row.location,
    hasSecret: row.secret !== null,
    secretState: secretState(row),
    enabled: row.enabled,
    cloudConsent: row.cloudConsentAt !== null,
    timeoutSeconds: Math.round(row.timeoutMs / 1000),
    maxConcurrency: row.maxConcurrency,
    lastTest:
      row.lastTestAt === null
        ? null
        : {
            at: row.lastTestAt.toISOString(),
            ok: row.lastTestOk === true,
            error: row.lastTestError,
          },
    modelCount,
    version: row.version,
    archived: row.archivedAt !== null,
  };
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function discoveredCaps(value: unknown): ModelCapabilities {
  const raw = record(value);
  return {
    contextWindow: count(raw.contextWindow),
    maxOutput: count(raw.maxOutput),
    streaming: raw.streaming !== false,
    reasoning: raw.reasoning === true,
    vision: raw.vision === true,
    tools: raw.tools === true,
    embeddings: raw.embeddings === true,
    structured: raw.structured === true,
    family: text(raw.family),
    parameterSize: text(raw.parameterSize),
    quantization: text(raw.quantization),
  };
}

export function overridesOf(value: unknown): {
  contextWindow: number | null;
  maxOutput: number | null;
} {
  const raw = record(value);
  return { contextWindow: count(raw.contextWindow), maxOutput: count(raw.maxOutput) };
}

export function defaultsOf(value: unknown): GenerationParametersDto {
  const parsed = generationParametersSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

/** Owner values win over provider values; neither means unknown (ADR-082). */
export function effectiveCaps(model: ModelDefinition): ModelCapabilities {
  const found = discoveredCaps(model.discovered);
  const owner = overridesOf(model.overrides);
  return {
    ...UNKNOWN_CAPABILITIES,
    ...found,
    contextWindow: owner.contextWindow ?? found.contextWindow,
    maxOutput: owner.maxOutput ?? found.maxOutput,
  };
}

function capsDto(model: ModelDefinition): ModelCapabilitiesDto {
  const found = discoveredCaps(model.discovered);
  const owner = overridesOf(model.overrides);
  const sourced = (ownerValue: number | null, providerValue: number | null) =>
    ownerValue !== null
      ? { value: ownerValue, source: "owner" as const }
      : providerValue !== null
        ? { value: providerValue, source: "provider" as const }
        : { value: null, source: "unknown" as const };
  return {
    ...found,
    contextWindow: sourced(owner.contextWindow, found.contextWindow),
    maxOutput: sourced(owner.maxOutput, found.maxOutput),
  };
}

export function isUsable(model: ModelDefinition, connection: ModelConnection): boolean {
  if (connection.type === "mock" && !mockEnabled()) return false;
  if (connection.location === "cloud" && (!cloudAllowed() || connection.cloudConsentAt === null)) {
    return false;
  }
  return model.enabled && model.available && connection.enabled && connection.archivedAt === null;
}

export function modelDto(model: ModelDefinition, connection: ModelConnection): ModelDto {
  return {
    id: model.id,
    connectionId: connection.id,
    connectionName: connection.name,
    providerType: connection.type,
    location: connection.location,
    modelId: model.modelId,
    displayName: model.displayName,
    capabilities: capsDto(model),
    defaults: defaultsOf(model.defaults),
    available: model.available,
    enabled: model.enabled,
    usable: isUsable(model, connection),
    lastSeenAt: model.lastSeenAt?.toISOString() ?? null,
    version: model.version,
  };
}
