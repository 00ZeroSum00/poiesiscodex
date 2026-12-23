import "server-only";
import { hostname } from "node:os";
import type { Db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import { JOB_HANDLERS, scheduleMaintenance } from "@/server/jobs/handlers.ts";
import type { JobType } from "@/server/jobs/queue.ts";
import { logger } from "@/server/logging/logger.ts";

// Job runner (FND-018, ADR-010). Claims one queued job at a time with
// `FOR UPDATE SKIP LOCKED`, so several runners (or an app restart overlapping with the old
// process) never take the same job. Failures retry with exponential backoff up to
// `maxAttempts`; a job whose runner died is re-queued after `STALE_AFTER_MS`. Errors are
// stored as a short class + message only: never stack traces, paths or content.

export const STALE_AFTER_MS = 10 * 60 * 1000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;

export interface ClaimedJob {
  id: string;
  type: string;
  scope: Record<string, unknown>;
  workspaceId: string | null;
  attempts: number;
  maxAttempts: number;
}

/** Thrown by a handler for a failure that retrying cannot fix. */
export class PermanentJobError extends Error {
  override name = "PermanentJobError";
}

export function backoffMs(attempt: number): number {
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, attempt - 1));
}

export function sanitizeJobError(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  // Drop anything that looks like a filesystem path and cap the length.
  return `${name}: ${message.replace(/([A-Za-z]:)?[\\/][^\s'"]+/g, "[path]")}`.slice(0, 300);
}

export async function claimNextJob(
  client: Db,
  workerId: string,
  now = new Date(),
): Promise<ClaimedJob | null> {
  const rows = await client.$queryRaw<ClaimedJob[]>`
    UPDATE "Job" SET "state" = 'running', "lockedBy" = ${workerId}, "lockedAt" = ${now},
                     "attempts" = "attempts" + 1, "updatedAt" = ${now}
    WHERE "id" = (
      SELECT "id" FROM "Job"
      WHERE "state" = 'queued' AND "runAfter" <= ${now}
      ORDER BY "runAfter", "id"
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING "id", "type", "scope", "workspaceId", "attempts", "maxAttempts"`;
  return rows[0] ?? null;
}

/** Re-queues running jobs whose runner stopped heartbeating (crash or restart). */
export async function requeueStaleJobs(client: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS);
  return client.$executeRaw`
    UPDATE "Job" SET "state" = 'queued', "lockedBy" = NULL, "lockedAt" = NULL, "updatedAt" = ${now}
    WHERE "state" = 'running' AND "lockedAt" < ${cutoff}`;
}

async function finish(
  client: Db,
  job: ClaimedJob,
  outcome: { error?: unknown; result?: unknown },
  now: Date,
) {
  if (outcome.error === undefined) {
    await client.job.update({
      where: { id: job.id },
      data: {
        state: "succeeded",
        progress: 100,
        lockedBy: null,
        lockedAt: null,
        error: null,
        finishedAt: now,
        ...(outcome.result === undefined ? {} : { result: outcome.result as object }),
      },
    });
    return;
  }
  const permanent = outcome.error instanceof PermanentJobError;
  const exhausted = job.attempts >= job.maxAttempts;
  await client.job.update({
    where: { id: job.id },
    data:
      permanent || exhausted
        ? {
            state: "failed",
            lockedBy: null,
            lockedAt: null,
            error: sanitizeJobError(outcome.error),
            finishedAt: now,
          }
        : {
            state: "queued",
            lockedBy: null,
            lockedAt: null,
            error: sanitizeJobError(outcome.error),
            runAfter: new Date(now.getTime() + backoffMs(job.attempts)),
          },
  });
}

/** Runs at most one due job. Returns the job's id and final state, or null when idle. */
export async function runOnce(
  client: Db,
  options: { workerId?: string; now?: Date } = {},
): Promise<{ id: string; type: string; state: "succeeded" | "retry" | "failed" } | null> {
  const now = options.now ?? new Date();
  const job = await claimNextJob(client, options.workerId ?? "inline", now);
  if (!job) return null;
  const handler = JOB_HANDLERS[job.type as JobType] as
    ((client: Db, job: ClaimedJob, now: Date) => Promise<unknown>) | undefined;
  try {
    if (!handler) throw new PermanentJobError(`No handler for job type ${job.type}.`);
    const result = await handler(client, job, now);
    await finish(client, job, { result }, now);
    return { id: job.id, type: job.type, state: "succeeded" };
  } catch (error) {
    logger.warn({ jobId: job.id, type: job.type, err: sanitizeJobError(error) }, "job failed");
    await finish(client, job, { error }, now);
    const final = error instanceof PermanentJobError || job.attempts >= job.maxAttempts;
    return { id: job.id, type: job.type, state: final ? "failed" : "retry" };
  }
}

const POLL_MS = 2_000;
const MAINTENANCE_EVERY_MS = 15 * 60 * 1000;

/**
 * In-process runner started by `instrumentation.ts` (ADR-035). Polls for due jobs, drains
 * them one by one, and enqueues the maintenance sweep periodically. Errors in the loop are
 * logged and the loop continues.
 */
export function startWorker(client: Db): { stop: () => Promise<void> } {
  const workerId = `${hostname()}:${String(process.pid)}:${newId().slice(-8)}`;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  let lastMaintenance = 0;

  const tick = async () => {
    try {
      if (Date.now() - lastMaintenance > MAINTENANCE_EVERY_MS) {
        lastMaintenance = Date.now();
        await requeueStaleJobs(client);
        await scheduleMaintenance(client);
      }
      while (!stopped && (await runOnce(client, { workerId })) !== null) {
        // Keep draining due jobs.
      }
    } catch (error) {
      logger.error({ err: sanitizeJobError(error) }, "job worker loop error");
    }
  };

  const loop = () => {
    if (stopped) return;
    running = tick().finally(() => {
      if (!stopped) timer = setTimeout(loop, POLL_MS);
    });
  };
  timer = setTimeout(loop, POLL_MS);
  logger.info({ workerId }, "job worker started");

  return {
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      await running;
    },
  };
}
