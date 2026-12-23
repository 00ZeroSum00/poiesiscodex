import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { MeaningIndex } from "@/generated/prisma/client.ts";
import type { Db } from "@/server/db/client.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { aiWorkspace } from "@/server/services/ai/common.ts";
import { novelContext } from "@/server/services/codex/common.ts";
import { aiBusy } from "@/server/services/meaning/indexer.ts";
import { meaningModel } from "@/server/services/meaning/model.ts";
import { countItems, removeObsolete } from "@/server/services/meaning/sources.ts";
import { conflict } from "@/server/services/library/common.ts";
import type {
  MeaningAction,
  MeaningCoverage,
  MeaningSettings,
  MeaningStatusDto,
} from "@/shared/schemas/meaning.ts";

// The switch for search by meaning (ADR-150): on or off for a novel, one model for the library.

export async function coverageOf(
  client: Db,
  index: MeaningIndex,
  novelIds: readonly string[],
): Promise<MeaningCoverage> {
  const counts = await countItems(client, index.workspaceId, novelIds);
  const left = counts.total - counts.done - counts.unreadable;
  const state =
    left === 0
      ? "ready"
      : index.paused
        ? "paused"
        : index.retryAt && index.retryAt > new Date()
          ? "retrying"
          : (await aiBusy(client, index.workspaceId))
            ? "waiting"
            : "indexing";
  return { state, ...counts };
}

export async function meaningStatus(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<MeaningStatusDto> {
  const { workspaceId } = await novelContext(client, actor, novelId, "library.read");
  const index = await client.meaningIndex.findUnique({
    where: { workspaceId },
    include: { novels: { select: { novelId: true } } },
  });
  const on = index?.novels.some((n) => n.novelId === novelId) ?? false;
  const coverage =
    index && on
      ? await coverageOf(client, index, [novelId])
      : { state: "off" as const, total: 0, done: 0, unreadable: 0 };
  const stopped = coverage.state === "paused" || coverage.state === "retrying";
  return {
    ...coverage,
    on,
    model: index ? { id: index.modelId, name: index.modelName } : null,
    otherNovels: (index?.novels.length ?? 0) - (on ? 1 : 0),
    pausedBy: !index?.paused ? null : index.paused === "interrupted" ? "interrupted" : "you",
    problem: stopped ? (index?.problem ?? null) : null,
    retryAt: coverage.state === "retrying" ? (index?.retryAt?.toISOString() ?? null) : null,
  };
}

/** Starts from nothing: no vector and no failure is kept. */
const CLEAN = { problem: null, retryAt: null, failures: 0, interruptions: 0, paused: null };

export async function setMeaning(
  client: Db,
  actor: Actor,
  novelId: string,
  input: MeaningSettings,
  requestId?: string,
): Promise<MeaningStatusDto> {
  const { workspaceId } = await novelContext(client, actor, novelId, "library.write");
  aiWorkspace(actor, "ai.use");
  const before = await client.meaningIndex.findUnique({ where: { workspaceId } });
  const modelId = input.modelId ?? before?.modelId;
  if (input.on) {
    if (!modelId) throw conflict("Choose an embedding model first.", "no_model");
    // The one setting here that reaches beyond this novel.
    if (modelId !== before?.modelId) aiWorkspace(actor, "ai.manage");
    const model = await meaningModel(workspaceId, modelId);
    const modelName = model.displayName || model.modelId;
    await client.$transaction(async (tx) => {
      await tx.meaningIndex.upsert({
        where: { workspaceId },
        create: { workspaceId, modelId, modelName },
        update: { modelName },
      });
      const held = await tx.$queryRaw<{ modelId: string }[]>`
        SELECT "modelId" FROM "MeaningIndex" WHERE "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
      if (held[0]?.modelId !== modelId) {
        // Vectors of two models can't be compared.
        await tx.passageIndex.deleteMany({ where: { workspaceId } });
        await tx.meaningNovel.updateMany({ where: { workspaceId }, data: { readyAt: null } });
        await tx.meaningIndex.update({ where: { workspaceId }, data: { modelId, ...CLEAN } });
      }
      await tx.meaningNovel.createMany({ data: [{ novelId, workspaceId }], skipDuplicates: true });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "meaning.on",
        objectType: "novel",
        objectId: novelId,
        requestId,
        metadata: { modelId },
      });
    });
  } else {
    await client.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT 1 FROM "MeaningIndex" WHERE "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
      const removed = await tx.meaningNovel.deleteMany({ where: { novelId } });
      if (removed.count === 0) return;
      await removeObsolete(tx, workspaceId);
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "meaning.off",
        objectType: "novel",
        objectId: novelId,
        requestId,
      });
    });
  }
  return meaningStatus(client, actor, novelId);
}

export async function actOnMeaning(
  client: Db,
  actor: Actor,
  novelId: string,
  action: MeaningAction,
): Promise<MeaningStatusDto> {
  const { workspaceId } = await novelContext(client, actor, novelId, "library.write");
  aiWorkspace(actor, "ai.use");
  if (action === "pause") {
    await client.meaningIndex.updateMany({ where: { workspaceId }, data: { paused: "by_you" } });
  } else {
    await client.$transaction(async (tx) => {
      await tx.meaningIndex.updateMany({ where: { workspaceId }, data: CLEAN });
      await tx.passageIndex.deleteMany({
        where: { workspaceId, ...(action === "again" ? {} : { failed: true }) },
      });
      if (action === "again") {
        await tx.meaningNovel.updateMany({ where: { workspaceId }, data: { readyAt: null } });
      }
    });
  }
  return meaningStatus(client, actor, novelId);
}
