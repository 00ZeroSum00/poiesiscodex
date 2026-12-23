import "server-only";
import type { Db, Tx } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";

// Durable job queue on the Job table (ADR-010, FND-018). Enqueue inside the same
// transaction as the change that needs the job, so a job exists exactly when its cause
// was committed. An idempotency key makes enqueueing the same work twice a no-op.

export type JobType =
  | "asset.delete_files"
  | "maintenance.sweep"
  | "manuscript.pdf"
  | "mentions.index"
  | "mentions.reindex_scope"
  | "research.extract"
  | "revisions.retention";

export interface EnqueueInput {
  type: JobType;
  scope?: Record<string, string | number | boolean | null>;
  workspaceId?: string | null;
  idempotencyKey?: string;
  runAfter?: Date;
  maxAttempts?: number;
}

/** Returns true when a new job was queued, false when the idempotency key already existed. */
export async function enqueueJob(client: Db | Tx, input: EnqueueInput): Promise<boolean> {
  const result = await client.job.createMany({
    data: [
      {
        id: newId(),
        type: input.type,
        scope: input.scope ?? {},
        workspaceId: input.workspaceId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        runAfter: input.runAfter ?? new Date(),
        maxAttempts: input.maxAttempts ?? 5,
      },
    ],
    skipDuplicates: true,
  });
  return result.count === 1;
}
