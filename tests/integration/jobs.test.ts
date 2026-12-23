import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db/client.ts";
import {
  IDEMPOTENCY_TTL_MS,
  STALE_STAGED_MS,
  scheduleMaintenance,
} from "@/server/jobs/handlers.ts";
import { enqueueJob } from "@/server/jobs/queue.ts";
import {
  STALE_AFTER_MS,
  backoffMs,
  claimNextJob,
  requeueStaleJobs,
  runOnce,
  sanitizeJobError,
} from "@/server/jobs/worker.ts";
import { newId } from "@/server/ids.ts";
import { createOwner, resetDb } from "./helpers.ts";

// Durable job queue and worker (FND-018, ADR-010) against real PostgreSQL.

let workspaceId = "";
let userId = "";

beforeEach(async () => {
  await resetDb();
  ({ workspaceId, userId } = await createOwner());
});

afterAll(async () => {
  await db.$disconnect();
});

describe("queue", () => {
  it("an idempotency key makes enqueueing the same work twice a no-op", async () => {
    expect(await enqueueJob(db, { type: "maintenance.sweep", idempotencyKey: "same-work" })).toBe(
      true,
    );
    expect(await enqueueJob(db, { type: "maintenance.sweep", idempotencyKey: "same-work" })).toBe(
      false,
    );
    expect(await db.job.count()).toBe(1);
  });

  it("two runners never claim the same job (SKIP LOCKED)", async () => {
    for (let index = 0; index < 6; index += 1) {
      await enqueueJob(db, { type: "maintenance.sweep" });
    }
    const claims = await Promise.all(
      Array.from({ length: 8 }, (_, index) => claimNextJob(db, `runner-${String(index)}`)),
    );
    const ids = claims.flatMap((job) => (job ? [job.id] : []));
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it("jobs wait for their runAfter time", async () => {
    await enqueueJob(db, { type: "maintenance.sweep", runAfter: new Date(Date.now() + 60_000) });
    expect(await runOnce(db)).toBeNull();
    expect(await runOnce(db, { now: new Date(Date.now() + 61_000) })).not.toBeNull();
  });
});

describe("worker", () => {
  it("an unknown job type fails permanently with a sanitized error", async () => {
    await db.job.create({ data: { id: newId(), type: "no.such.job", maxAttempts: 5 } });
    const result = await runOnce(db);
    expect(result?.state).toBe("failed");
    const job = await db.job.findFirstOrThrow();
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/PermanentJobError: No handler/);
    expect(job.finishedAt).not.toBeNull();
  });

  it("a crashed runner's job is re-queued after the stale timeout", async () => {
    const crashedAt = new Date(Date.now() - STALE_AFTER_MS - 1000);
    await enqueueJob(db, { type: "maintenance.sweep", runAfter: crashedAt });
    const claimed = await claimNextJob(db, "runner-that-dies", crashedAt);
    expect(claimed).not.toBeNull();
    expect(await requeueStaleJobs(db)).toBe(1);
    const job = await db.job.findFirstOrThrow();
    expect(job).toMatchObject({ state: "queued", lockedBy: null, attempts: 1 });
    expect((await runOnce(db))?.state).toBe("succeeded");
  });

  it("retries back off exponentially, capped at an hour", () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(backoffMs(30)).toBe(60 * 60 * 1000);
  });

  it("stored errors never contain filesystem paths", () => {
    const error = new Error(
      "ENOENT: no such file, open 'C:\\data\\assets\\abc\\cover.webp' and /srv/x/y",
    );
    const text = sanitizeJobError(error);
    expect(text).not.toMatch(/data|srv/);
    expect(text).toContain("[path]");
  });
});

describe("maintenance sweep", () => {
  it("orphans interrupted uploads and drops expired idempotency records", async () => {
    const now = new Date();
    const old = new Date(now.getTime() - STALE_STAGED_MS - 60_000);
    const assetId = newId();
    await db.asset.create({
      data: {
        id: assetId,
        workspaceId,
        kind: "cover",
        status: "staged",
        storageKey: newId(),
        originalName: "interrupted.png",
        mime: "image/webp",
        bytes: 10,
        sha256: "0".repeat(64),
        width: 600,
        height: 900,
        createdAt: old,
      },
    });
    await db.idempotencyRecord.create({
      data: {
        id: newId(),
        userId,
        key: "old-key-000",
        route: "/api/v1/novels",
        requestHash: "x",
        status: 201,
        body: {},
        createdAt: new Date(now.getTime() - IDEMPOTENCY_TTL_MS - 60_000),
      },
    });
    await scheduleMaintenance(db, now);
    await scheduleMaintenance(db, now); // same window: still one job
    expect(await db.job.count({ where: { type: "maintenance.sweep" } })).toBe(1);

    const result = await runOnce(db, { now });
    expect(result?.state).toBe("succeeded");
    expect((await db.asset.findUniqueOrThrow({ where: { id: assetId } })).status).toBe("orphaned");
    expect(await db.idempotencyRecord.count()).toBe(0);
    expect(await db.job.count({ where: { type: "asset.delete_files" } })).toBe(1);
  });
});
