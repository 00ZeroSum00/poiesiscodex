import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import { db } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { newId } from "@/server/ids.ts";
import { aiWorkspace, modelDto, overridesOf } from "@/server/services/ai/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import type { CollectionDto, ModelDto, ModelUpdate } from "@/shared/schemas/ai.ts";
import {
  collectionCreateSchema,
  collectionMoveSchema,
  collectionUpdateSchema,
  modelUpdateSchema,
} from "@/shared/schemas/ai.ts";
import type { z } from "zod";

// Models and collections (AI-009…011, AI-018). Anyone who may use AI sees the models of
// active connections; only the workspace owner changes them.

export async function listModels(actor: Actor): Promise<ModelDto[]> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const rows = await db.modelDefinition.findMany({
    where: { workspaceId, connection: { archivedAt: null } },
    include: { connection: true },
    orderBy: [{ displayName: "asc" }],
  });
  return rows.map((row) => modelDto(row, row.connection));
}

export async function updateModel(
  actor: Actor,
  id: string,
  raw: ModelUpdate,
  ctx: ServiceContext = {},
): Promise<ModelDto> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const input = modelUpdateSchema.parse(raw);
  const current = await db.modelDefinition.findFirst({
    where: { id, workspaceId, connection: { archivedAt: null } },
  });
  if (!current) throw notFound();
  if (current.version !== input.expectedVersion) throw versionConflict(current.version);
  const data: Prisma.ModelDefinitionUpdateManyMutationInput = { version: { increment: 1 } };
  const changed: string[] = [];
  if (input.displayName !== undefined) {
    data.displayName = input.displayName;
    changed.push("name");
  }
  if (input.enabled !== undefined) {
    data.enabled = input.enabled;
    changed.push("enabled");
  }
  if (input.overrides !== undefined) {
    const next = { ...overridesOf(current.overrides) };
    if (input.overrides.contextWindow !== undefined)
      next.contextWindow = input.overrides.contextWindow;
    if (input.overrides.maxOutput !== undefined) next.maxOutput = input.overrides.maxOutput;
    data.overrides = next;
    changed.push("limits");
  }
  if (input.defaults !== undefined) {
    // Replaced as a whole, so a parameter can be cleared by leaving it out.
    data.defaults = { ...input.defaults };
    changed.push("defaults");
  }
  await db.$transaction(async (tx) => {
    const result = await tx.modelDefinition.updateMany({
      where: { id, workspaceId, version: input.expectedVersion },
      data,
    });
    if (result.count !== 1) throw versionConflict(current.version + 1);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "ai.model_update",
      objectType: "model_definition",
      objectId: id,
      requestId: ctx.requestId,
      metadata: { changed: changed.join(",") || "none" },
    });
  });
  const row = await db.modelDefinition.findUniqueOrThrow({
    where: { id },
    include: { connection: true },
  });
  return modelDto(row, row.connection);
}

// ----- Collections ----------------------------------------------------------------------

type CollectionRow = Prisma.ModelCollectionGetPayload<{ include: { items: true } }>;

function collectionDto(row: CollectionRow): CollectionDto {
  return {
    id: row.id,
    name: row.name,
    modelIds: [...row.items].sort((a, b) => a.position - b.position).map((item) => item.modelId),
    version: row.version,
  };
}

export async function listCollections(actor: Actor): Promise<CollectionDto[]> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const rows = await db.modelCollection.findMany({
    where: { workspaceId },
    include: { items: true },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
  });
  return rows.map(collectionDto);
}

function duplicateName(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002"
  );
}

async function audit(actor: Actor, id: string, change: string, ctx: ServiceContext) {
  await recordAudit(db, {
    actorId: actor.userId,
    action: "ai.collection_change",
    objectType: "model_collection",
    objectId: id,
    requestId: ctx.requestId,
    metadata: { change },
  });
}

export async function createCollection(
  actor: Actor,
  raw: z.input<typeof collectionCreateSchema>,
  ctx: ServiceContext = {},
): Promise<CollectionDto> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const input = collectionCreateSchema.parse(raw);
  const last = await db.modelCollection.aggregate({
    where: { workspaceId },
    _max: { position: true },
  });
  try {
    const row = await db.modelCollection.create({
      data: {
        id: newId(),
        workspaceId,
        name: input.name,
        position: (last._max.position ?? -1) + 1,
      },
      include: { items: true },
    });
    await audit(actor, row.id, "create", ctx);
    return collectionDto(row);
  } catch (error) {
    if (duplicateName(error)) {
      throw new ApiError("conflict", "A collection with this name already exists.", {
        details: { reason: "duplicate_name" },
      });
    }
    throw error;
  }
}

export async function updateCollection(
  actor: Actor,
  id: string,
  raw: z.input<typeof collectionUpdateSchema>,
  ctx: ServiceContext = {},
): Promise<CollectionDto> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const input = collectionUpdateSchema.parse(raw);
  try {
    await db.$transaction(async (tx) => {
      const result = await tx.modelCollection.updateMany({
        where: { id, workspaceId, version: input.expectedVersion },
        data: {
          version: { increment: 1 },
          ...(input.name === undefined ? {} : { name: input.name }),
        },
      });
      if (result.count !== 1) {
        const latest = await tx.modelCollection.findFirst({ where: { id, workspaceId } });
        if (!latest) throw notFound();
        throw versionConflict(latest.version);
      }
      if (input.modelIds !== undefined) {
        const unique = [...new Set(input.modelIds)];
        const valid = await tx.modelDefinition.count({
          where: { id: { in: unique }, workspaceId },
        });
        if (valid !== unique.length) {
          throw new ApiError("invalid_request", "Some of these models do not exist.");
        }
        await tx.modelCollectionItem.deleteMany({ where: { collectionId: id } });
        await tx.modelCollectionItem.createMany({
          data: unique.map((modelId, position) => ({
            collectionId: id,
            workspaceId,
            modelId,
            position,
          })),
        });
      }
    });
  } catch (error) {
    if (duplicateName(error)) {
      throw new ApiError("conflict", "A collection with this name already exists.", {
        details: { reason: "duplicate_name" },
      });
    }
    throw error;
  }
  await audit(actor, id, input.modelIds === undefined ? "rename" : "models", ctx);
  const row = await db.modelCollection.findUniqueOrThrow({
    where: { id },
    include: { items: true },
  });
  return collectionDto(row);
}

export async function moveCollection(
  actor: Actor,
  id: string,
  raw: z.input<typeof collectionMoveSchema>,
  ctx: ServiceContext = {},
): Promise<CollectionDto[]> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const input = collectionMoveSchema.parse(raw);
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.ai-collections:${workspaceId}`}))`;
    const rows = await tx.modelCollection.findMany({
      where: { workspaceId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
    const index = rows.findIndex((row) => row.id === id);
    const row = rows[index];
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    const swap = rows[input.direction === "up" ? index - 1 : index + 1];
    const order = rows.map((r) => r.id);
    if (swap) {
      order[index] = swap.id;
      order[input.direction === "up" ? index - 1 : index + 1] = row.id;
    }
    for (const [position, collectionId] of order.entries()) {
      await tx.modelCollection.update({
        where: { id: collectionId },
        data: {
          position,
          ...(collectionId === id ? { version: { increment: 1 } } : {}),
        },
      });
    }
  });
  await audit(actor, id, "move", ctx);
  return listCollections(actor);
}

export async function deleteCollection(
  actor: Actor,
  id: string,
  expectedVersion: number,
  ctx: ServiceContext = {},
): Promise<void> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  // A collection is only a list of models: removing it removes nothing else.
  const result = await db.modelCollection.deleteMany({
    where: { id, workspaceId, version: expectedVersion },
  });
  if (result.count !== 1) {
    const latest = await db.modelCollection.findFirst({ where: { id, workspaceId } });
    if (!latest) throw notFound();
    throw versionConflict(latest.version);
  }
  await audit(actor, id, "delete", ctx);
}
