import "server-only";
import type { ModelConnection, Prisma } from "@/generated/prisma/client.ts";
import { cancelConnectionRuns } from "@/server/ai/executor.ts";
import { ProviderError } from "@/server/ai/errors.ts";
import { normaliseBaseUrl, policyFromEnv, resolveTarget } from "@/server/ai/net/safe-fetch.ts";
import { adapterFor } from "@/server/ai/providers/index.ts";
import type { DiscoveredModel } from "@/server/ai/providers/types.ts";
import { sealSecret, SecretKeyMissing } from "@/server/ai/secret-box.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import { db, type Db } from "@/server/db/client.ts";
import { serverEnv } from "@/server/env.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  aiWorkspace,
  cloudAllowed,
  connectionDto,
  MOCK_BASE_URL,
  mockEnabled,
  modelDto,
  providerApiError,
  targetFor,
} from "@/server/services/ai/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import type {
  AiStatusDto,
  ConnectionCreate,
  ConnectionDto,
  ConnectionTestDto,
  ConnectionUpdate,
  DiscoveryDto,
} from "@/shared/schemas/ai.ts";
import { connectionCreateSchema, connectionUpdateSchema } from "@/shared/schemas/ai.ts";

// AI connections (AI-005…009, ADR-079…081, ADR-084): owner-managed, write-only keys,
// location decided by the server from the resolved address, cloud only with the master
// switch and explicit per-connection consent.

export function aiStatus(actor: Actor): AiStatusDto {
  aiWorkspace(actor, "ai.use");
  const env = serverEnv();
  return {
    cloudAllowed: cloudAllowed(),
    mockAvailable: mockEnabled(),
    encryptionKey: env.DATA_ENCRYPTION_KEY !== undefined,
    suggestedOllamaUrl: env.OLLAMA_BASE_URL ?? null,
    localEndpoints: [...policyFromEnv().localEndpoints],
  };
}

async function counts(client: Db, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await client.modelDefinition.groupBy({
    by: ["connectionId"],
    where: { connectionId: { in: ids } },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.connectionId, row._count._all]));
}

export async function listConnections(actor: Actor): Promise<ConnectionDto[]> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const rows = await db.modelConnection.findMany({
    where: { workspaceId, archivedAt: null },
    orderBy: [{ createdAt: "asc" }],
  });
  const n = await counts(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => connectionDto(row, n.get(row.id) ?? 0));
}

async function loadConnection(workspaceId: string, id: string): Promise<ModelConnection> {
  const row = await db.modelConnection.findFirst({ where: { id, workspaceId, archivedAt: null } });
  if (!row) throw notFound();
  return row;
}

/** Where an address would connect; setup problems become 400s. */
async function locate(baseUrl: string, consent: boolean): Promise<"local" | "cloud"> {
  try {
    return (await resolveTarget(baseUrl, { cloudConsent: consent })).location;
  } catch (error) {
    if (error instanceof ProviderError) throw providerApiError(error);
    throw error;
  }
}

function seal(apiKey: string, workspaceId: string, connectionId: string): string {
  try {
    return sealSecret(apiKey, { workspaceId, connectionId });
  } catch (error) {
    if (error instanceof SecretKeyMissing) {
      throw new ApiError(
        "invalid_request",
        "API keys cannot be saved: DATA_ENCRYPTION_KEY is not set on this server (run pnpm setup:env).",
        { details: { category: "not_configured" } },
      );
    }
    throw error;
  }
}

export async function createConnection(
  actor: Actor,
  raw: ConnectionCreate,
  ctx: ServiceContext = {},
): Promise<ConnectionDto> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const input = connectionCreateSchema.parse(raw);
  const id = newId();
  let baseUrl = MOCK_BASE_URL;
  let location: "local" | "cloud" = "local";
  if (input.type === "mock") {
    if (!mockEnabled()) {
      throw new ApiError("invalid_request", "The test provider is not available on this server.");
    }
  } else {
    try {
      baseUrl = normaliseBaseUrl(input.baseUrl);
    } catch (error) {
      if (error instanceof ProviderError) throw providerApiError(error);
      throw error;
    }
    // A cloud address is accepted only with consent given in the same request.
    location = await locate(baseUrl, input.cloudConsent);
  }
  const now = ctx.now ?? new Date();
  const row = await db.$transaction(async (tx) => {
    const created = await tx.modelConnection.create({
      data: {
        id,
        workspaceId,
        name: input.name,
        type: input.type,
        baseUrl,
        location,
        secret: input.apiKey ? seal(input.apiKey, workspaceId, id) : null,
        cloudConsentAt: location === "cloud" && input.cloudConsent ? now : null,
        timeoutMs: input.timeoutSeconds * 1000,
        maxConcurrency:
          input.maxConcurrency ?? (location === "local" ? serverEnv().LOCAL_AI_CONCURRENCY : 2),
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "ai.connection_create",
      objectType: "model_connection",
      objectId: id,
      requestId: ctx.requestId,
      metadata: { type: input.type, location, credentialSet: input.apiKey !== undefined },
    });
    return created;
  });
  return connectionDto(row, 0);
}

export async function updateConnection(
  actor: Actor,
  id: string,
  raw: ConnectionUpdate,
  ctx: ServiceContext = {},
): Promise<ConnectionDto> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const input = connectionUpdateSchema.parse(raw);
  const current = await loadConnection(workspaceId, id);
  if (current.version !== input.expectedVersion) throw versionConflict(current.version);
  const now = ctx.now ?? new Date();
  const data: Prisma.ModelConnectionUpdateManyMutationInput = { version: { increment: 1 } };
  const changed: string[] = [];

  let consent = current.cloudConsentAt !== null;
  if (input.cloudConsent !== undefined && input.cloudConsent !== consent) {
    consent = input.cloudConsent;
    data.cloudConsentAt = consent ? now : null;
    changed.push("consent");
  }
  let location = current.location;
  if (input.baseUrl !== undefined && current.type !== "mock") {
    let baseUrl: string;
    try {
      baseUrl = normaliseBaseUrl(input.baseUrl);
    } catch (error) {
      if (error instanceof ProviderError) throw providerApiError(error);
      throw error;
    }
    if (baseUrl !== current.baseUrl) {
      location = await locate(baseUrl, consent);
      data.baseUrl = baseUrl;
      data.location = location;
      changed.push("baseUrl");
    }
  }
  if (input.name !== undefined && input.name !== current.name) {
    data.name = input.name;
    changed.push("name");
  }
  if (input.apiKey !== undefined) {
    data.secret = input.apiKey === null ? null : seal(input.apiKey, workspaceId, id);
    changed.push(input.apiKey === null ? "secretRemoved" : "secretSet");
  }
  if (input.timeoutSeconds !== undefined) {
    data.timeoutMs = input.timeoutSeconds * 1000;
    changed.push("timeout");
  }
  if (input.maxConcurrency !== undefined) {
    data.maxConcurrency = input.maxConcurrency;
    changed.push("concurrency");
  }
  let enabled = input.enabled ?? current.enabled;
  if (location === "cloud" && !consent) {
    // Without consent a cloud connection cannot stay switched on (AI-008).
    if (input.enabled === true) {
      throw new ApiError(
        "invalid_request",
        "Confirm that text may be sent to this cloud provider before switching it on.",
        { details: { category: "consent_required" } },
      );
    }
    enabled = false;
  }
  if (location === "cloud" && enabled && !cloudAllowed()) {
    throw new ApiError("invalid_request", "Cloud AI is switched off on this server.", {
      details: { category: "cloud_disabled" },
    });
  }
  if (enabled !== current.enabled) {
    data.enabled = enabled;
    changed.push("enabled");
  }

  const row = await db.$transaction(async (tx) => {
    const result = await tx.modelConnection.updateMany({
      where: { id, workspaceId, version: input.expectedVersion, archivedAt: null },
      data,
    });
    if (result.count !== 1) {
      const latest = await tx.modelConnection.findFirst({ where: { id, workspaceId } });
      if (!latest || latest.archivedAt) throw notFound();
      throw versionConflict(latest.version);
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "ai.connection_update",
      objectType: "model_connection",
      objectId: id,
      requestId: ctx.requestId,
      metadata: { changed: changed.join(",") || "none" },
    });
    return tx.modelConnection.findUniqueOrThrow({ where: { id } });
  });
  if (!row.enabled) await cancelConnectionRuns(db, id);
  const n = await counts(db, [id]);
  return connectionDto(row, n.get(id) ?? 0);
}

export async function archiveConnection(
  actor: Actor,
  id: string,
  expectedVersion: number,
  ctx: ServiceContext = {},
): Promise<void> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  await db.$transaction(async (tx) => {
    const result = await tx.modelConnection.updateMany({
      where: { id, workspaceId, version: expectedVersion, archivedAt: null },
      data: { archivedAt: ctx.now ?? new Date(), enabled: false, version: { increment: 1 } },
    });
    if (result.count !== 1) {
      const latest = await tx.modelConnection.findFirst({ where: { id, workspaceId } });
      if (!latest || latest.archivedAt) throw notFound();
      throw versionConflict(latest.version);
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "ai.connection_archive",
      objectType: "model_connection",
      objectId: id,
      requestId: ctx.requestId,
    });
  });
  await cancelConnectionRuns(db, id);
}

export async function testConnection(
  actor: Actor,
  id: string,
  ctx: ServiceContext = {},
): Promise<ConnectionTestDto> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const row = await loadConnection(workspaceId, id);
  let result: ConnectionTestDto;
  try {
    if (row.type === "mock" && !mockEnabled()) {
      throw new ProviderError("not_configured", "The test provider is not available.");
    }
    const check = await adapterFor(row.type).testConnection(targetFor(row));
    result = {
      ok: true,
      location: check.location,
      detail: check.detail,
      category: null,
      message: null,
    };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    result = {
      ok: false,
      location: null,
      detail: null,
      category: error.category,
      message: error.message,
    };
  }
  await db.modelConnection.updateMany({
    where: { id, workspaceId },
    data: {
      lastTestAt: ctx.now ?? new Date(),
      lastTestOk: result.ok,
      lastTestError: result.ok ? null : result.message,
    },
  });
  return result;
}

/** Discovery may retry once: listing models is safe to repeat (MP§9.2). */
async function discover(row: ModelConnection): Promise<DiscoveredModel[]> {
  const adapter = adapterFor(row.type);
  try {
    return await adapter.listModels(targetFor(row));
  } catch (error) {
    if (error instanceof ProviderError && ["unreachable", "timeout"].includes(error.category)) {
      return adapter.listModels(targetFor(row));
    }
    throw error;
  }
}

export async function refreshModels(
  actor: Actor,
  id: string,
  ctx: ServiceContext = {},
): Promise<DiscoveryDto> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const row = await loadConnection(workspaceId, id);
  if (row.type === "mock" && !mockEnabled()) {
    throw providerApiError(
      new ProviderError("not_configured", "The test provider is not available."),
    );
  }
  let found: DiscoveredModel[];
  try {
    found = await discover(row);
  } catch (error) {
    if (error instanceof ProviderError) throw providerApiError(error);
    throw error;
  }
  const now = ctx.now ?? new Date();
  const result = await db.$transaction(async (tx) => {
    const existing = await tx.modelDefinition.findMany({
      where: { connectionId: id, workspaceId },
    });
    const byModel = new Map(existing.map((model) => [model.modelId, model]));
    let added = 0;
    let updated = 0;
    for (const model of found) {
      const discovered = { ...model.capabilities } as Prisma.InputJsonValue;
      const known = byModel.get(model.modelId);
      if (known) {
        await tx.modelDefinition.update({
          where: { id: known.id },
          data: { discovered, available: true, lastSeenAt: now, version: { increment: 1 } },
        });
        updated++;
      } else {
        await tx.modelDefinition.create({
          data: {
            id: newId(),
            workspaceId,
            connectionId: id,
            modelId: model.modelId.slice(0, 200),
            displayName: model.displayName.slice(0, 80),
            discovered,
            lastSeenAt: now,
          },
        });
        added++;
      }
    }
    const seen = new Set(found.map((model) => model.modelId));
    const missing = existing.filter((model) => !seen.has(model.modelId) && model.available);
    if (missing.length > 0) {
      // Never deleted: the owner's settings for a model survive it being removed for a while.
      await tx.modelDefinition.updateMany({
        where: { id: { in: missing.map((model) => model.id) } },
        data: { available: false, version: { increment: 1 } },
      });
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "ai.models_refresh",
      objectType: "model_connection",
      objectId: id,
      requestId: ctx.requestId,
      metadata: { added, updated, missing: missing.length },
    });
    return { added, updated, missing: missing.length };
  });
  const models = await db.modelDefinition.findMany({
    where: { connectionId: id, workspaceId },
    orderBy: [{ available: "desc" }, { displayName: "asc" }],
  });
  const fresh = await db.modelConnection.findUniqueOrThrow({ where: { id } });
  return { ...result, models: models.map((model) => modelDto(model, fresh)) };
}
