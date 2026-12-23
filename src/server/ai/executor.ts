import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import { categoryLabel, ProviderError } from "@/server/ai/errors.ts";
import { adapterFor } from "@/server/ai/providers/index.ts";
import type { ChatRequest, ConnectionTarget } from "@/server/ai/providers/types.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { logger } from "@/server/logging/logger.ts";

// Generation runs in the app process (ADR-083). Each connection has a queue and a limit on
// runs at a time; each run has an AbortController. Text goes to an in-memory hub (live
// streams) and to the database every second and at the end, so a reloaded page can pick
// up where it was. Prompts exist only here, in memory, for the life of the run.

const FLUSH_MS = 1000;
/** Generated text kept per run (ADR-081: 4 MiB). */
export const OUTPUT_MAX_CHARS = 4 * 1024 * 1024;

export type RunEvent =
  { type: "text"; text: string } | { type: "reasoning"; text: string } | { type: "status" };

export interface RunJob {
  runId: string;
  userId: string;
  connectionId: string;
  maxConcurrency: number;
  target: ConnectionTarget;
  chat: ChatRequest;
}

interface LiveRun {
  job: RunJob;
  controller: AbortController;
  output: string;
  reasoning: string;
  listeners: Set<(event: RunEvent) => void>;
  started: boolean;
  canceled: boolean;
}

interface Lane {
  running: Set<string>;
  waiting: string[];
}

interface ExecutorState {
  db: Db | null;
  live: Map<string, LiveRun>;
  lanes: Map<string, Lane>;
}

// One executor per process, even if bundling loads this module more than once.
const KEY = Symbol.for("poiesis.ai.executor");
const holder = globalThis as unknown as Record<symbol, ExecutorState | undefined>;
const state: ExecutorState = (holder[KEY] ??= { db: null, live: new Map(), lanes: new Map() });

function lane(connectionId: string): Lane {
  let found = state.lanes.get(connectionId);
  if (!found) {
    found = { running: new Set(), waiting: [] };
    state.lanes.set(connectionId, found);
  }
  return found;
}

function emit(run: LiveRun, event: RunEvent): void {
  for (const listener of run.listeners) {
    try {
      listener(event);
    } catch {
      // A broken stream must not stop the run.
    }
  }
}

/** Queues a run; it starts when its connection has a free slot. */
export function enqueueRun(db: Db, job: RunJob): void {
  state.db = db;
  state.live.set(job.runId, {
    job,
    controller: new AbortController(),
    output: "",
    reasoning: "",
    listeners: new Set(),
    started: false,
    canceled: false,
  });
  lane(job.connectionId).waiting.push(job.runId);
  pump(job.connectionId, job.maxConcurrency);
}

function pump(connectionId: string, maxConcurrency: number): void {
  const l = lane(connectionId);
  while (l.running.size < maxConcurrency && l.waiting.length > 0) {
    const runId = l.waiting.shift();
    if (!runId) break;
    const run = state.live.get(runId);
    if (!run) continue;
    l.running.add(runId);
    void execute(run).finally(() => {
      l.running.delete(runId);
      state.live.delete(runId);
      pump(connectionId, maxConcurrency);
    });
  }
  // Positions of the runs still waiting changed.
  for (const runId of l.waiting) {
    const waiting = state.live.get(runId);
    if (waiting) emit(waiting, { type: "status" });
  }
}

async function execute(run: LiveRun): Promise<void> {
  const db = state.db;
  if (!db) return;
  const { job } = run;
  const started = await db.generationRun.updateMany({
    where: { id: job.runId, status: "queued" },
    data: { status: "running", startedAt: new Date() },
  });
  if (started.count === 0) return; // Canceled while waiting.
  run.started = true;
  emit(run, { type: "status" });

  let firstTokenAt: Date | null = null;
  let finishReason: string | null = null;
  let usage: { inputTokens: number | null; outputTokens: number | null } | null = null;
  let failure: ProviderError | null = null;
  let lastFlush = Date.now();
  let flushing: Promise<unknown> = Promise.resolve();

  const flush = () => {
    const data: Prisma.GenerationRunUpdateManyMutationInput = {
      output: run.output,
      reasoning: run.reasoning,
      ...(firstTokenAt ? { firstTokenAt } : {}),
    };
    flushing = flushing
      .then(() =>
        db.generationRun.updateMany({ where: { id: job.runId, status: "running" }, data }),
      )
      .catch(() => undefined);
  };

  try {
    // Stopped while it was being marked as running: the model is never asked.
    if (run.controller.signal.aborted) throw new ProviderError("canceled");
    const adapter = adapterFor(job.target.type);
    for await (const delta of adapter.streamChat(job.target, job.chat, run.controller.signal)) {
      if (delta.type === "text" || delta.type === "reasoning") {
        firstTokenAt ??= new Date();
        const room = OUTPUT_MAX_CHARS - run.output.length - run.reasoning.length;
        const text = delta.text.slice(0, Math.max(0, room));
        if (delta.type === "text") run.output += text;
        else run.reasoning += text;
        if (text) emit(run, { type: delta.type, text });
        if (text.length < delta.text.length) {
          throw new ProviderError("too_large", "The answer was cut at 4 MiB.");
        }
      } else if (delta.type === "usage") {
        usage = { inputTokens: delta.inputTokens, outputTokens: delta.outputTokens };
      } else {
        finishReason = delta.finishReason;
      }
      if (Date.now() - lastFlush >= FLUSH_MS) {
        lastFlush = Date.now();
        flush();
      }
    }
  } catch (error) {
    failure =
      error instanceof ProviderError
        ? error
        : new ProviderError(run.controller.signal.aborted ? "canceled" : "bad_response");
    if (!(error instanceof ProviderError)) {
      logger.warn({ runId: job.runId, err: (error as Error).name }, "generation failed");
    }
  }
  await flushing;

  const canceled = run.canceled || failure?.category === "canceled";
  const status = canceled ? "canceled" : failure ? "failed" : "completed";
  const final: Prisma.GenerationRunUpdateManyArgs = {
    where: { id: job.runId, status: "running" },
    data: {
      status,
      output: run.output,
      reasoning: run.reasoning,
      finishReason,
      ...(usage ? { usage } : {}),
      ...(firstTokenAt ? { firstTokenAt } : {}),
      finishedAt: new Date(),
      ...(failure && !canceled
        ? { errorCategory: failure.category, errorMessage: failure.message }
        : {}),
      ...(canceled ? { errorCategory: "canceled", errorMessage: categoryLabel("canceled") } : {}),
    },
  };
  // The final state and its audit entry are written together, so a finished run always has
  // its record. If the audit write itself fails, the run's state is still saved.
  try {
    await db.$transaction(async (tx) => {
      const { count } = await tx.generationRun.updateMany(final);
      if (count === 0) return;
      await recordAudit(tx, {
        actorId: job.userId,
        action: "ai.run_finish",
        objectType: "generation_run",
        objectId: job.runId,
        metadata: {
          status,
          outputChars: run.output.length,
          category: failure && !canceled ? failure.category : null,
        },
      });
    });
  } catch {
    await db.generationRun.updateMany(final).catch(() => undefined);
  }
  emit(run, { type: "status" });
  run.listeners.clear();
}

/**
 * Stops a run. A waiting run is removed from its queue; a running one is aborted (the
 * provider connection is closed). Returns false when this process does not hold the run.
 */
export async function cancelRun(db: Db, runId: string): Promise<boolean> {
  const run = state.live.get(runId);
  if (!run) return false;
  run.canceled = true;
  const l = lane(run.job.connectionId);
  // Once taken from the queue, `execute` owns the run and records how it ends; until then
  // nothing else would.
  if (l.waiting.includes(runId)) {
    l.waiting = l.waiting.filter((id) => id !== runId);
    state.live.delete(runId);
    await db.generationRun.updateMany({
      where: { id: runId, status: "queued" },
      data: {
        status: "canceled",
        finishedAt: new Date(),
        errorCategory: "canceled",
        errorMessage: categoryLabel("canceled"),
      },
    });
    emit(run, { type: "status" });
    run.listeners.clear();
    pump(run.job.connectionId, run.job.maxConcurrency);
    return true;
  }
  run.controller.abort();
  return true;
}

/** Stops every run on a connection (it was disabled or archived). */
export async function cancelConnectionRuns(db: Db, connectionId: string): Promise<void> {
  const ids = [...state.live.values()]
    .filter((run) => run.job.connectionId === connectionId)
    .map((run) => run.job.runId);
  for (const id of ids) await cancelRun(db, id);
}

/** Text so far and a listener, taken in one step so no delta falls in between. */
export function attach(
  runId: string,
  listener: (event: RunEvent) => void,
): { output: string; reasoning: string; detach: () => void } | null {
  const run = state.live.get(runId);
  if (!run) return null;
  run.listeners.add(listener);
  return {
    output: run.output,
    reasoning: run.reasoning,
    detach: () => {
      run.listeners.delete(listener);
    },
  };
}

export function liveText(runId: string): { output: string; reasoning: string } | null {
  const run = state.live.get(runId);
  return run ? { output: run.output, reasoning: run.reasoning } : null;
}

/** How many runs are ahead of a waiting run on its connection (null if not waiting). */
export function queuePosition(runId: string): number | null {
  const run = state.live.get(runId);
  if (!run || run.started) return null;
  const l = lane(run.job.connectionId);
  const index = l.waiting.indexOf(runId);
  return index === -1 ? null : index + l.running.size;
}

/** At start-up: runs a previous process left unfinished are interrupted, never resent. */
export async function markInterruptedRuns(db: Db): Promise<number> {
  const live = [...state.live.keys()];
  const result = await db.generationRun.updateMany({
    where: {
      status: { in: ["queued", "running"] },
      ...(live.length ? { id: { notIn: live } } : {}),
    },
    data: {
      status: "interrupted",
      finishedAt: new Date(),
      errorCategory: "interrupted",
      errorMessage: categoryLabel("interrupted"),
    },
  });
  return result.count;
}

/** Waits until a run has ended, however long that takes; its row then holds the outcome. */
export async function finished(runId: string): Promise<void> {
  while (state.live.has(runId)) await new Promise((resolve) => setTimeout(resolve, 100));
}

/** For tests: waits until no run is queued or running in this process. */
export async function settled(timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (state.live.size > 0) {
    if (Date.now() > until) throw new Error("runs did not settle");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
