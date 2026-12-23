import "server-only";
import {
  ANSWER_SCHEMA,
  NOTHING_LEFT_OUT,
  readAnswer,
  sameFinding,
  verifyClaims,
  type LeftOut,
  type Verified,
} from "@/server/ai/checks/answer.ts";
import { entryTexts } from "@/server/ai/checks/evidence.ts";
import { findQuote, plain } from "@/server/ai/checks/quotes.ts";
import type { PlannedRequest } from "@/server/ai/checks/requests.ts";
import { cancelRun, finished } from "@/server/ai/executor.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { logger } from "@/server/logging/logger.ts";
import { can, type Actor } from "@/server/permissions/index.ts";
import { launchRun } from "@/server/services/ai/runs.ts";
import { checkModel, type CheckModel } from "@/server/services/checks/model.ts";
import {
  entriesAt,
  hashText,
  loadWorld,
  planScenes,
  sceneTexts,
  textOf,
  type ScenePlan,
  type World,
} from "@/server/services/checks/world.ts";
import type {
  CheckSceneReason,
  PauseReason,
  StoryCheckDto,
} from "@/shared/schemas/story-checks.ts";

// Running story checks (ADR-148). One loop per check in the app process, separate from the job
// worker, which must stay free. One request at a time goes through the ordinary run queue, so
// chats and drafts get their turn between requests. A scene's result is saved in one step when
// all its answers are in; whatever stops the check in between, that scene is simply done again.

/** This many scenes in a row without a result: something is wrong, and going on wastes hours. */
const FAILURES_IN_A_ROW = 3;
/** App stops during one check before it waits for the author. */
const INTERRUPTIONS = 2;

interface Live {
  stopping: boolean;
  runId: string | null;
  now: NonNullable<StoryCheckDto["now"]>;
  wake: (() => void) | null;
  /** Seconds of rest due before the next request. */
  owed: number;
  done: Promise<void>;
}

const KEY = Symbol.for("poiesis.checks.runner");
const holder = globalThis as unknown as Record<symbol, Map<string, Live> | undefined>;
const live: Map<string, Live> = (holder[KEY] ??= new Map<string, Live>());

export const nowOf = (checkId: string): StoryCheckDto["now"] => live.get(checkId)?.now ?? null;

class Pause extends Error {
  readonly reason: PauseReason;
  constructor(reason: PauseReason, detail?: string) {
    super(detail ?? "");
    this.reason = reason;
  }
}

/** Starts working on a check whose state is "running". Harmless when it already is. */
export function runCheck(db: Db, checkId: string): void {
  if (live.has(checkId)) return;
  const me: Live = {
    stopping: false,
    runId: null,
    now: { sceneId: null, phase: "preparing", until: null },
    wake: null,
    owed: 0,
    done: Promise.resolve(),
  };
  live.set(checkId, me);
  me.done = loop(db, checkId, me)
    .catch(async (error: unknown) => {
      const pause = error instanceof Pause ? error : new Pause("error");
      if (!(error instanceof Pause)) {
        logger.error({ checkId, err: (error as Error).name }, "story check failed");
      }
      await db.storyCheck.updateMany({
        where: { id: checkId, state: "running" },
        data: { state: "paused", reason: pause.reason, detail: pause.message || null },
      });
    })
    .catch(() => undefined)
    .finally(() => {
      live.delete(checkId);
    });
}

/** Stops the work now: the current request is ended and its scene stays waiting. */
export async function haltCheck(db: Db, checkId: string): Promise<void> {
  const me = live.get(checkId);
  if (!me) return;
  me.stopping = true;
  me.wake?.();
  if (me.runId) await cancelRun(db, me.runId);
  await me.done;
}

/** For tests: as if the process had ended, leaving the check marked as running. */
export async function abandonChecks(db: Db): Promise<void> {
  await Promise.all([...live.keys()].map((id) => haltCheck(db, id)));
}

/** At start-up: checks that were running go on, unless this keeps happening. */
export async function resumeInterruptedChecks(db: Db): Promise<void> {
  const rows = await db.storyCheck.findMany({
    where: { state: "running", id: { notIn: [...live.keys()] } },
    select: { id: true, interruptions: true },
  });
  for (const row of rows) {
    const interruptions = row.interruptions + 1;
    const again = interruptions < INTERRUPTIONS;
    await db.storyCheck.update({
      where: { id: row.id },
      data: { interruptions, ...(again ? {} : { state: "paused", reason: "interrupted" }) },
    });
    if (again) runCheck(db, row.id);
  }
}

async function loop(db: Db, checkId: string, me: Live): Promise<void> {
  let failures = 0;
  for (;;) {
    if (me.stopping) return;
    me.now = { sceneId: null, phase: "preparing", until: null };
    const check = await db.storyCheck.findUnique({
      where: { id: checkId },
      include: {
        startedBy: {
          select: {
            id: true,
            role: true,
            memberships: { select: { workspaceId: true, role: true } },
          },
        },
        novel: { select: { deletedAt: true } },
      },
    });
    if (check?.state !== "running") return;
    const next = await db.storyCheckScene.findFirst({
      where: { checkId, state: "waiting" },
      orderBy: { position: "asc" },
    });
    if (!next) {
      await db.storyCheck.updateMany({
        where: { id: checkId, state: "running" },
        data: { state: "finished", reason: null, detail: null, finishedAt: new Date() },
      });
      return;
    }
    // Everything is asked again for each scene: a check can run for hours, and the author may
    // have moved the novel to the trash, switched the model off or hidden an entry meanwhile.
    const membership = check.startedBy.memberships.find((m) => m.workspaceId === check.workspaceId);
    const actor: Actor = {
      userId: check.startedBy.id,
      role: check.startedBy.role,
      sessionId: "story-check",
      workspace: membership ? { id: membership.workspaceId, role: membership.role } : null,
    };
    const workspace = { type: "workspace" as const, id: check.workspaceId };
    if (check.novel.deletedAt) throw new Pause("error", "The novel is in the trash.");
    if (!can(actor, "ai.use", workspace) || !can(actor, "library.write", workspace)) {
      throw new Pause("error", "The person who started it may no longer use AI here.");
    }
    const model = await availableModel(check.workspaceId, check.modelId, check.thinking);
    me.now = { sceneId: next.sceneId, phase: "preparing", until: null };
    const outcome = await checkScene(db, me, check, actor, model, next.sceneId);
    if (outcome === "stopped") return;
    failures = outcome === "failed" ? failures + 1 : outcome === "checked" ? 0 : failures;
    if (failures >= FAILURES_IN_A_ROW) throw new Pause("three_failures");
  }
}

/** The model as it is now; pauses the check, with the reason, when it can't be used. */
async function availableModel(...args: Parameters<typeof checkModel>): Promise<CheckModel> {
  try {
    return await checkModel(...args);
  } catch (error) {
    if (error instanceof ApiError) throw new Pause("model_unavailable", error.message);
    throw error;
  }
}

interface CheckRow {
  modelId: string;
  thinking: boolean;
  id: string;
  workspaceId: string;
  novelId: string;
  gentle: boolean;
}

type Asked =
  | { kind: "stopped" }
  | { kind: "failed"; reason: CheckSceneReason; detail: string | null }
  | { kind: "answered"; findings: Verified[]; quote: number; withdrawn: number; malformed: number };

async function checkScene(
  db: Db,
  me: Live,
  check: CheckRow,
  actor: Actor,
  model: CheckModel,
  sceneId: string,
): Promise<"checked" | "failed" | "skipped" | "stopped"> {
  const world = await loadWorld(db, actor, check.novelId);
  let plan: ScenePlan | null = null;
  for await (const found of planScenes(db, world, new Set([sceneId]), model.budget)) plan = found;
  const save = { db, check, sceneId, seconds: 0, requests: 0 };
  if (!plan || plan.skipped) {
    await finishScene({ ...save, state: "skipped", reason: plan?.skipped ?? "gone" });
    return "skipped";
  }
  const kept: Verified[] = [];
  const leftOut: LeftOut = { ...NOTHING_LEFT_OUT };
  let failed: Extract<Asked, { kind: "failed" }> | null = null;
  for (const request of plan.requests) {
    const spent = { seconds: 0, requests: 0 };
    const asked = await ask(db, me, check, actor, model, plan, request, spent);
    save.seconds += spent.seconds;
    save.requests += spent.requests;
    if (asked.kind === "stopped") return "stopped";
    if (asked.kind === "failed") {
      // The other requests would most likely end the same way; what was found so far is kept.
      failed = asked;
      break;
    }
    kept.push(...asked.findings);
    leftOut.quote += asked.quote;
    leftOut.withdrawn += asked.withdrawn;
    leftOut.malformed += asked.malformed;
  }
  await finishScene({
    ...save,
    state: failed ? "not_checked" : "checked",
    reason: failed?.reason ?? null,
    detail: failed?.detail ?? null,
    results: { plan, world, kept, leftOut },
  });
  return failed ? "failed" : "checked";
}

/** One request, asked once more when the answer can't be read; rests first when that is due. */
async function ask(
  db: Db,
  me: Live,
  check: CheckRow,
  actor: Actor,
  model: CheckModel,
  plan: ScenePlan,
  request: PlannedRequest,
  spent: { seconds: number; requests: number },
): Promise<Asked> {
  for (let attempt = 1; ; attempt++) {
    if (await rest(me, plan.sceneId)) return { kind: "stopped" };
    me.now = { sceneId: plan.sceneId, phase: "answering", until: null };
    let runId: string;
    try {
      const run = await launchRun(actor, check.workspaceId, {
        model: model.model,
        messages: request.messages,
        parameters: model.parameters,
        task: "check",
        ...(model.model.connection.type === "ollama"
          ? { contextLength: model.budget.contextToUse }
          : {}),
        answerSchema: ANSWER_SCHEMA,
        novelId: check.novelId,
        contextManifest: {
          checkId: check.id,
          sceneId: plan.sceneId,
          items: request.sources.map((s) => ({ type: s.kind, id: s.id, chars: s.text.length })),
        },
        inputTokensEstimate: request.estimate,
      });
      runId = run.id;
    } catch (error) {
      if (error instanceof ApiError) throw new Pause("model_unavailable", error.message);
      throw error;
    }
    me.runId = runId;
    // Stopped while the run was being recorded: nothing else would end it.
    if (halted(me)) await cancelRun(db, runId);
    await finished(runId);
    me.runId = null;
    if (halted(me)) return { kind: "stopped" };
    const run = await db.generationRun.findUniqueOrThrow({ where: { id: runId } });
    if (run.status === "canceled") {
      // Ended from outside: the connection was switched off, or the author stopped this answer.
      await availableModel(check.workspaceId, check.modelId, check.thinking);
      throw new Pause("by_you");
    }
    const seconds =
      run.startedAt && run.finishedAt
        ? (run.finishedAt.getTime() - run.startedAt.getTime()) / 1000
        : 0;
    spent.seconds += seconds;
    spent.requests++;
    me.owed = check.gentle ? seconds : 0;
    if (run.status !== "completed") {
      return { kind: "failed", reason: "provider", detail: run.errorMessage };
    }
    const answer = readAnswer(run.output);
    if (answer) {
      return {
        kind: "answered",
        ...verifyClaims(answer.claims, request.scenePart, request.sources),
        malformed: answer.malformed,
      };
    }
    // Asking again would run into the same limit.
    if (run.finishReason === "length") return { kind: "failed", reason: "cut_off", detail: null };
    if (attempt >= 2) return { kind: "failed", reason: "unreadable", detail: null };
  }
}

// Read through a function: it changes while this code waits, which the compiler can't see.
const halted = (me: Live) => me.stopping;

/** Waits for as long as the last answer took. True when the check was stopped meanwhile. */
async function rest(me: Live, sceneId: string): Promise<boolean> {
  const ms = Math.round(me.owed * 1000);
  me.owed = 0;
  if (ms > 0 && !halted(me)) {
    me.now = { sceneId, phase: "resting", until: new Date(Date.now() + ms).toISOString() };
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      me.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
  me.wake = null;
  return halted(me);
}

interface Finish {
  db: Db;
  check: CheckRow;
  sceneId: string;
  seconds: number;
  requests: number;
  state: "checked" | "not_checked" | "skipped";
  reason: CheckSceneReason | null;
  detail?: string | null;
  results?: { plan: ScenePlan; world: World; kept: Verified[]; leftOut: LeftOut };
}

/** Saves a scene's result and its findings together. */
async function finishScene(input: Finish): Promise<void> {
  const { db, check, sceneId, results } = input;
  const leftOut: LeftOut = { ...NOTHING_LEFT_OUT, ...results?.leftOut };
  const sourceText = new Map<string, string>();
  if (results && results.kept.length > 0) {
    for (const [id, text] of entryTexts(entriesAt(results.world, sceneId)))
      sourceText.set(id, text);
    const ids = results.kept.filter((f) => f.sourceKind === "scene").map((f) => f.sourceId);
    for await (const s of sceneTexts(db, results.world, [...new Set(ids)]))
      sourceText.set(s.sceneId, textOf(s.paragraphs));
  }
  await db.$transaction(async (tx) => {
    // The check may have been removed while the last answer came in.
    const held = await tx.storyCheckScene.updateMany({
      where: { checkId: check.id, sceneId, state: "waiting" },
      data: { state: input.state, reason: input.reason, finishedAt: new Date() },
    });
    if (held.count === 0) return;
    let found = 0;
    if (results && results.kept.length > 0) {
      const scene = results.plan.text;
      const known = await tx.storyFinding.findMany({ where: { sceneId, novelId: check.novelId } });
      const added: Verified[] = [];
      for (const finding of results.kept) {
        const source = sourceText.get(finding.sourceId) ?? "";
        if (!findQuote(plain(source), finding.sourceQuote)) {
          leftOut.quote++; // The source was changed or removed while the model was answering.
          continue;
        }
        if (added.some((other) => sameFinding(other, finding, scene, source))) {
          leftOut.repeated++;
          continue;
        }
        const hashes = { sceneHash: hashText(scene), sourceHash: hashText(source) };
        // Already listed, open or dismissed: the author's decision stands while the text does.
        const old = known.find((row) =>
          sameFinding(
            {
              sourceKind: row.sourceEntryId ? "entry" : "scene",
              sourceId: row.sourceEntryId ?? row.sourceSceneId ?? "",
              sceneQuote: row.sceneQuote,
              sourceQuote: row.sourceQuote,
            },
            finding,
            scene,
            source,
          ),
        );
        if (old) {
          leftOut.known++;
          await tx.storyFinding.updateMany({ where: { id: old.id }, data: hashes });
          continue;
        }
        added.push(finding);
        await tx.storyFinding.create({
          data: {
            id: newId(),
            workspaceId: check.workspaceId,
            novelId: check.novelId,
            checkId: check.id,
            sceneId,
            sceneQuote: finding.sceneQuote,
            ...(finding.sourceKind === "entry"
              ? { sourceEntryId: finding.sourceId }
              : { sourceSceneId: finding.sourceId }),
            sourceQuote: finding.sourceQuote,
            explanation: finding.explanation,
            certainty: finding.certainty,
            ...hashes,
          },
        });
      }
      found = added.length;
    }
    await tx.storyCheckScene.update({
      where: { checkId_sceneId: { checkId: check.id, sceneId } },
      data: {
        detail: input.detail ?? null,
        requests: input.requests,
        seconds: Math.round(input.seconds),
        found,
        leftOut: { ...leftOut },
      },
    });
  });
}
