import "server-only";
import type { Db } from "@/server/db/client.ts";
import { enqueueJob, type JobType } from "@/server/jobs/queue.ts";
import type { ClaimedJob } from "@/server/jobs/worker.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import {
  indexSource,
  markSourceFailed,
  queueUnindexed,
  reindexScope,
  scopeRulesVersion,
} from "@/server/services/codex/mention-index.ts";
import { applyRetentionPolicies } from "@/server/services/history/retention.ts";
import { removeExpiredPdfs, runPdfExport } from "@/server/services/manuscript/pdf-export.ts";
import { runResearchExtraction } from "@/server/services/research/library.ts";
import { backfillSearchText } from "@/server/services/search/backfill.ts";
import { removeAssetFiles } from "@/server/services/assets/storage.ts";

// Job handlers. Each is idempotent: running it twice has the same effect as once.

/** Staged assets older than this are leftovers from an interrupted upload. */
export const STALE_STAGED_MS = 60 * 60 * 1000;
/** Idempotency records are kept for a day (MP§7 retries happen within seconds). */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

type Handler = (
  client: Db,
  job: ClaimedJob,
  now: Date,
) => Promise<Record<string, unknown> | undefined>;

/** Removes an orphaned asset's files, then its row. Skips assets that are in use again. */
const deleteAssetFiles: Handler = async (client, job) => {
  const assetId = typeof job.scope["assetId"] === "string" ? job.scope["assetId"] : null;
  if (!assetId) return { skipped: "no asset id" };
  const asset = await client.asset.findUnique({ where: { id: assetId } });
  if (!asset) return { skipped: "already removed" };
  if (asset.status !== "orphaned") return { skipped: `asset is ${asset.status}` };
  const inUse =
    (await client.novel.count({ where: { coverAssetId: assetId } })) +
    (await client.series.count({ where: { coverAssetId: assetId } })) +
    (await client.importRecord.count({ where: { assetId } })) +
    (await client.libraryAsset.count({ where: { assetId } })) +
    (await client.researchDocument.count({ where: { assetId } }));
  if (inUse > 0) return { skipped: "asset is referenced" };
  await removeAssetFiles(asset.workspaceId, asset.storageKey);
  await client.asset.delete({ where: { id: assetId } });
  return { removed: true };
};

/**
 * Periodic housekeeping: stale staged uploads, expired idempotency records and PDFs, search
 * text for prose saved before Phase 6, and mention indexing of scenes that were never indexed.
 */
const maintenanceSweep: Handler = async (client, _job, now) => {
  const staged = await client.asset.findMany({
    where: { status: "staged", createdAt: { lt: new Date(now.getTime() - STALE_STAGED_MS) } },
    select: { id: true },
    take: 500,
  });
  for (const asset of staged) {
    await client.$transaction((tx) => orphanAsset(tx, asset.id, now));
  }
  const expired = await client.idempotencyRecord.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - IDEMPOTENCY_TTL_MS) } },
  });
  const expiredPdfs = await removeExpiredPdfs(client, now);
  const searchTextFilled = await backfillSearchText(client);
  const unindexedQueued = await queueUnindexed(client);
  return {
    staleStagedAssets: staged.length,
    expiredIdempotencyRecords: expired.count,
    expiredPdfs,
    searchTextFilled,
    unindexedQueued,
  };
};

/** Applies opted-in revision retention rules once a day (ADR-111). */
const revisionRetention: Handler = async (client, _job, now) => {
  const result = await applyRetentionPolicies(client, now);
  return { ...result };
};

const SOURCE_TYPES = new Set(["scene", "summary", "snippet", "entry"] as const);
type SourceType = typeof SOURCE_TYPES extends Set<infer T> ? T : never;
const isSourceType = (value: unknown): value is SourceType =>
  typeof value === "string" && SOURCE_TYPES.has(value as SourceType);

/** Indexes one mention source (ADR-061). Superseded work is a no-op, not a failure. */
const indexMentions: Handler = async (client, job) => {
  const type = job.scope["sourceType"];
  const sourceId = job.scope["sourceId"];
  if (!isSourceType(type) || typeof sourceId !== "string") return { skipped: "bad scope" };
  try {
    return { outcome: await indexSource(client, type, sourceId) };
  } catch (error) {
    if (job.attempts >= job.maxAttempts) {
      await markSourceFailed(client, type, sourceId, error instanceof Error ? error.name : "Error");
    }
    throw error;
  }
};

/** Queues indexing of every source that can see a scope whose matching rules changed. */
const reindexMentionScope: Handler = async (client, job) => {
  const novelId = typeof job.scope["novelId"] === "string" ? job.scope["novelId"] : null;
  const seriesId = typeof job.scope["seriesId"] === "string" ? job.scope["seriesId"] : null;
  if (!job.workspaceId || (!novelId && !seriesId)) return { skipped: "bad scope" };
  const nonce = typeof job.scope["nonce"] === "string" ? job.scope["nonce"] : "";
  const rulesVersion = job.scope["rulesVersion"];
  if (typeof rulesVersion === "number") {
    const current = await scopeRulesVersion(client, { novelId, seriesId });
    if (current !== null && current > rulesVersion) return { skipped: "superseded" };
  }
  return { queued: await reindexScope(client, { novelId, seriesId }, job.workspaceId, nonce) };
};

/** Extracts a research document's text into passages (ADR-123). */
const extractResearch: Handler = async (client, job) => {
  const documentId = typeof job.scope["documentId"] === "string" ? job.scope["documentId"] : null;
  if (!documentId) return { skipped: "no document id" };
  return runResearchExtraction(client, documentId);
};

/** Makes a PDF someone asked for (ADR-146). */
const makePdf: Handler = async (client, job) => {
  const exportId = typeof job.scope["exportId"] === "string" ? job.scope["exportId"] : null;
  if (!exportId) return { skipped: "no export id" };
  return runPdfExport(client, exportId, job.attempts >= job.maxAttempts);
};

export const JOB_HANDLERS: Record<JobType, Handler> = {
  "asset.delete_files": deleteAssetFiles,
  "maintenance.sweep": maintenanceSweep,
  "manuscript.pdf": makePdf,
  "mentions.index": indexMentions,
  "mentions.reindex_scope": reindexMentionScope,
  "research.extract": extractResearch,
  "revisions.retention": revisionRetention,
};

/**
 * Queues one sweep per 15-minute window and one retention run per day (the idempotency keys
 * dedupe across processes). The retention run does nothing unless the owner opted in.
 */
export async function scheduleMaintenance(client: Db, now = new Date()): Promise<void> {
  const window = Math.floor(now.getTime() / (15 * 60 * 1000));
  await enqueueJob(client, {
    type: "maintenance.sweep",
    idempotencyKey: `maintenance.sweep:${String(window)}`,
    runAfter: now,
    maxAttempts: 1,
  });
  await enqueueJob(client, {
    type: "revisions.retention",
    idempotencyKey: `revisions.retention:${now.toISOString().slice(0, 10)}`,
    runAfter: now,
    maxAttempts: 2,
  });
}
