import "server-only";
import { ProviderError } from "@/server/ai/errors.ts";
import { passageHash, passagesOf } from "@/server/ai/meaning/passages.ts";
import { joinVectors, splitVectors } from "@/server/ai/meaning/vectors.ts";
import { wordingFor } from "@/server/ai/meaning/wording.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { logger } from "@/server/logging/logger.ts";
import { embed, meaningModel } from "@/server/services/meaning/model.ts";
import {
  currentItem,
  nextDue,
  removeObsolete,
  sourceTexts,
  type Item,
} from "@/server/services/meaning/sources.ts";

// Background indexing for search by meaning (ADR-150). A loop of its own, so the job worker stays
// free. One source at a time, resting as long as the work took; it steps aside while any other
// AI task runs. A source is saved only if neither it nor the model changed meanwhile.

/** A text is indexed when it has been left alone for this long. */
export const SETTLE_MS = 20_000;
/** Passages sent in one request. */
const BATCH = 16;
const FAILURES_IN_A_ROW = 3;
const RETRY_MS = 5 * 60_000;
const RETRY_FAILING_MS = 60 * 60_000;
/** Longer than any request may take: work older than this was cut off. */
const STALE_MS = 30 * 60_000;
/** App stops during indexing before it waits for the author. */
const INTERRUPTIONS = 2;

export type StepOutcome = "worked" | "idle";

/** Whether another AI task has the computer. */
export async function aiBusy(client: Db, workspaceId: string): Promise<boolean> {
  const [run, check] = await Promise.all([
    client.generationRun.findFirst({
      where: { workspaceId, status: { in: ["queued", "running"] } },
      select: { id: true },
    }),
    client.storyCheck.findFirst({ where: { workspaceId, state: "running" }, select: { id: true } }),
  ]);
  return run !== null || check !== null;
}

/** Indexes at most one source of a workspace. */
export async function indexNext(
  db: Db,
  workspaceId: string,
  now = new Date(),
  rest: (ms: number) => Promise<void> = () => Promise.resolve(),
): Promise<StepOutcome> {
  await removeObsolete(db, workspaceId);
  const index = await db.meaningIndex.findUnique({ where: { workspaceId } });
  if (!index || index.paused || (index.retryAt && index.retryAt > now)) return "idle";
  const item = await nextDue(db, workspaceId, new Date(now.getTime() - SETTLE_MS));
  if (!item) {
    await finishRound(db, workspaceId, now);
    return "idle";
  }
  if (await aiBusy(db, workspaceId)) return "idle";
  const taken = await db.meaningIndex.updateMany({
    where: {
      workspaceId,
      modelId: index.modelId,
      paused: null,
      OR: [{ workingSince: null }, { workingSince: { lt: new Date(now.getTime() - STALE_MS) } }],
    },
    data: { workingSince: now },
  });
  if (taken.count === 0) return "idle";
  try {
    await indexItem(db, workspaceId, index.modelId, item, rest);
    await db.meaningIndex.updateMany({
      where: { workspaceId },
      data: { workingSince: null, failures: 0, problem: null, retryAt: null },
    });
    return "worked";
  } catch (error) {
    return await recordFailure(db, workspaceId, index.modelId, item, index.failures, error, now);
  }
}

/** Everything settled is indexed: novels all of whose texts are done count as ready. */
async function finishRound(db: Db, workspaceId: string, now: Date): Promise<void> {
  const waiting = await db.meaningNovel.findMany({ where: { workspaceId, readyAt: null } });
  // Text still being typed keeps a novel waiting only the first time.
  if (waiting.length > 0 && !(await nextDue(db, workspaceId, now))) {
    await db.meaningNovel.updateMany({
      where: { workspaceId, readyAt: null, novelId: { in: waiting.map((n) => n.novelId) } },
      data: { readyAt: now },
    });
  }
  await db.meaningIndex.updateMany({
    where: { workspaceId, interruptions: { gt: 0 }, workingSince: null },
    data: { interruptions: 0 },
  });
}

const keyOf = (item: Pick<Item, "kind" | "id">) =>
  item.kind === "scene"
    ? { sceneId: item.id }
    : item.kind === "entry"
      ? { entryId: item.id }
      : { snippetId: item.id };

async function indexItem(
  db: Db,
  workspaceId: string,
  modelId: string,
  item: Item,
  rest: (ms: number) => Promise<void>,
): Promise<void> {
  const model = await meaningModel(workspaceId, modelId);
  const source = (await sourceTexts(db, [item])).get(item.id);
  if (!source) return;
  const passages = passagesOf(source.paragraphs);
  const hashes = passages.map((p) => passageHash(source.title, p.text));
  const old = await db.passageIndex.findUnique({ where: keyOf(item) });
  const known = new Map<string, Int8Array>();
  if (old) {
    const vectors = splitVectors(old.vectors, old.hashes.length);
    vectors.forEach((v, i) => known.set(old.hashes[i] ?? "", v));
  }
  const missing = passages.flatMap((p, i) => {
    const hash = hashes[i] ?? "";
    return known.has(hash) ? [] : [{ hash, text: p.text }];
  });
  const wording = wordingFor(model.modelId);
  for (let at = 0; at < missing.length; at += BATCH) {
    const some = missing.slice(at, at + BATCH);
    const started = Date.now();
    const vectors = await embed(
      model,
      some.map((m) => wording.passage(source.title, m.text)),
    );
    some.forEach((m, i) => {
      const vector = vectors[i];
      if (vector) known.set(m.hash, vector);
    });
    if (at + BATCH < missing.length) await rest(Date.now() - started);
  }
  let vectors = hashes.flatMap((h) => known.get(h) ?? []);
  const size = vectors.at(-1)?.length;
  if (vectors.some((v) => v.length !== size)) {
    // The model behind the name was replaced by one with another size: nothing old is of use.
    await db.passageIndex.deleteMany({ where: { workspaceId } });
    return;
  }
  vectors = hashes.length === vectors.length ? vectors : [];
  await save(db, workspaceId, modelId, item, {
    failed: false,
    hashes: vectors.length ? hashes : [],
    vectors: joinVectors(vectors),
  });
}

async function save(
  db: Db,
  workspaceId: string,
  modelId: string,
  item: Item,
  data: { failed: boolean; hashes: string[]; vectors: Uint8Array<ArrayBuffer> },
): Promise<void> {
  await db.$transaction(async (tx) => {
    // Switching off, starting again and changing the model take the same lock.
    const held = await tx.$queryRaw<{ modelId: string }[]>`
      SELECT "modelId" FROM "MeaningIndex" WHERE "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
    if (held[0]?.modelId !== modelId) return;
    const current = await currentItem(tx, workspaceId, item.id);
    if (current?.stamp !== item.stamp) return;
    const row = { ...data, stamp: item.stamp };
    await tx.passageIndex.upsert({
      where: keyOf(item),
      create: { id: newId(), workspaceId, ...keyOf(item), ...row },
      update: row,
    });
  });
}

/**
 * A text the model can't read is set aside until it changes; anything wrong with the model
 * itself, or several texts in a row, stops the work for a while.
 */
async function recordFailure(
  db: Db,
  workspaceId: string,
  modelId: string,
  item: Item,
  before: number,
  error: unknown,
  now: Date,
): Promise<StepOutcome> {
  if (!(error instanceof ProviderError || error instanceof ApiError)) {
    await db.meaningIndex.updateMany({ where: { workspaceId }, data: { workingSince: null } });
    throw error;
  }
  const aboutText =
    error instanceof ProviderError &&
    ["provider_error", "bad_response", "too_large"].includes(error.category);
  if (aboutText && before + 1 < FAILURES_IN_A_ROW) {
    await save(db, workspaceId, modelId, item, {
      failed: true,
      hashes: [],
      vectors: new Uint8Array(),
    });
    await db.meaningIndex.updateMany({
      where: { workspaceId },
      data: { workingSince: null, failures: before + 1 },
    });
    return "worked";
  }
  if (aboutText) {
    // It was the model after all: those texts are tried again.
    await db.passageIndex.deleteMany({ where: { workspaceId, failed: true } });
  }
  await db.meaningIndex.updateMany({
    where: { workspaceId },
    data: {
      workingSince: null,
      failures: 0,
      problem: error.message,
      retryAt: new Date(now.getTime() + (aboutText ? RETRY_FAILING_MS : RETRY_MS)),
    },
  });
  return "idle";
}

/** At start-up: work that was cut off twice waits for the author, as story checks do. */
export async function noteInterruptedIndexing(db: Db): Promise<void> {
  const rows = await db.meaningIndex.findMany({ where: { workingSince: { not: null } } });
  for (const row of rows) {
    const interruptions = row.interruptions + 1;
    await db.meaningIndex.update({
      where: { workspaceId: row.workspaceId },
      data: {
        workingSince: null,
        interruptions,
        ...(interruptions >= INTERRUPTIONS && !row.paused ? { paused: "interrupted" } : {}),
      },
    });
  }
}

const POLL_MS = 5_000;
const LEAST_REST_MS = 250;

/** The loop in the app process, started beside the job worker. */
export function startMeaningIndexer(db: Db): void {
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const rest = (ms: number) => sleep(Math.max(LEAST_REST_MS, ms));
  const loop = async () => {
    for (;;) {
      let worked = false;
      try {
        const rows = await db.meaningIndex.findMany({ select: { workspaceId: true } });
        for (const { workspaceId } of rows) {
          const started = Date.now();
          if ((await indexNext(db, workspaceId, new Date(), rest)) !== "worked") continue;
          worked = true;
          await rest(Date.now() - started);
        }
      } catch (error) {
        logger.error({ err: (error as Error).name }, "indexing for search by meaning failed");
      }
      if (!worked) await sleep(POLL_MS);
    }
  };
  void loop();
}
