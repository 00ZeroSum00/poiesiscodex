import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client.ts";
import type { StoryCheck, StoryCheckScene } from "@/generated/prisma/client.ts";
import { NOTHING_LEFT_OUT } from "@/server/ai/checks/answer.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { aiWorkspace, effectiveCaps } from "@/server/services/ai/common.ts";
import { checkModel } from "@/server/services/checks/model.ts";
import { haltCheck, nowOf, runCheck } from "@/server/services/checks/runner.ts";
import { loadWorld, planScenes } from "@/server/services/checks/world.ts";
import { novelContext } from "@/server/services/codex/common.ts";
import { loadStory } from "@/server/services/codex/story.ts";
import { conflict } from "@/server/services/library/common.ts";
import {
  checkPreviewSchema,
  checkResumeSchema,
  checkStartSchema,
  type CheckPreviewDto,
  type CheckRequestParsed,
  type CheckSceneReason,
  type CheckSceneState,
  type CheckState,
  type LeftOutDto,
  type PauseReason,
  type StoryCheckDetailDto,
  type StoryCheckDto,
} from "@/shared/schemas/story-checks.ts";
import type { z } from "zod";

// Story checks as the author handles them (REV-008, ADR-148): look at what would be sent, start,
// stop, go on, read. A check reads the story and writes only its own tables.

/** Checks shown in a novel's list. */
const LISTED = 30;

type Row = StoryCheck & { scenes: StoryCheckScene[] };

function leftOutOf(value: unknown): LeftOutDto {
  const raw = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const total = { ...NOTHING_LEFT_OUT };
  for (const key of Object.keys(total) as (keyof LeftOutDto)[]) {
    if (typeof raw[key] === "number") total[key] = raw[key];
  }
  return total;
}

function toDto(row: Row): StoryCheckDto {
  const count = (state: CheckSceneState) => row.scenes.filter((s) => s.state === state).length;
  const leftOut = { ...NOTHING_LEFT_OUT };
  for (const scene of row.scenes) {
    const one = leftOutOf(scene.leftOut);
    for (const key of Object.keys(leftOut) as (keyof LeftOutDto)[]) leftOut[key] += one[key];
  }
  const timed = row.scenes.filter((s) => s.requests > 0);
  const waiting = count("waiting");
  const average = timed.reduce((sum, s) => sum + s.seconds, 0) / Math.max(1, timed.length);
  return {
    id: row.id,
    novelId: row.novelId,
    state: row.state as CheckState,
    reason: row.reason as PauseReason | null,
    detail: row.detail,
    modelId: row.modelId,
    modelName: row.modelName,
    thinking: row.thinking,
    gentle: row.gentle,
    counts: {
      total: row.scenes.length,
      waiting,
      checked: count("checked"),
      notChecked: count("not_checked"),
      skipped: count("skipped"),
    },
    found: row.scenes.reduce((sum, s) => sum + s.found, 0),
    leftOut,
    now: row.state === "running" ? nowOf(row.id) : null,
    // Models and computers differ too much for a guess: only what this check has shown so far.
    secondsLeft:
      timed.length < 3 || waiting === 0
        ? null
        : Math.round(average * waiting * (row.gentle ? 2 : 1)),
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

async function build(
  client: Db,
  actor: Actor,
  novelId: string,
  request: CheckRequestParsed,
  texts: boolean,
) {
  const workspaceId = aiWorkspace(actor, "ai.use");
  await novelContext(client, actor, novelId, "library.write");
  const world = await loadWorld(client, actor, novelId);
  const chosen = await checkModel(workspaceId, request.modelId, request.thinking);
  const wanted = new Set(
    request.sceneIds ?? world.story.scenes.filter((s) => !s.archived).map((s) => s.sceneId),
  );
  // Another novel's scene is as unknown as one that doesn't exist.
  for (const id of wanted) if (!world.story.byId.has(id)) throw notFound();
  const { model } = chosen;
  const name = model.displayName || model.modelId;
  const hash = createHash("sha256").update(
    JSON.stringify([
      model.id,
      model.modelId,
      chosen.parameters.sent,
      chosen.budget,
      request.gentle,
    ]),
  );
  const scenes: CheckPreviewDto["scenes"] = [];
  for await (const plan of planScenes(client, world, wanted, chosen.budget)) {
    hash.update(JSON.stringify([plan.sceneId, plan.skipped, plan.requests.map((r) => r.messages)]));
    scenes.push({
      sceneId: plan.sceneId,
      label: plan.label,
      skipped: plan.skipped,
      left: plan.left,
      requests: plan.requests.map((r) => ({
        estimate: r.estimate,
        messages: texts ? r.messages : null,
        sources: r.sources.map((s) => ({
          kind: s.kind,
          id: s.id,
          mark: s.mark,
          label: s.label,
          chars: s.text.length,
        })),
      })),
    });
  }
  const requests = scenes.reduce((sum, s) => sum + s.requests.length, 0);
  const issues: CheckPreviewDto["issues"] = [];
  if (requests === 0) {
    issues.push({
      blocking: true,
      code: "nothing_to_check",
      message:
        "There is nothing to compare: these scenes have no text AI may see, or name no Codex entries.",
    });
  }
  if (request.thinking && !effectiveCaps(model).reasoning) {
    issues.push({
      blocking: false,
      code: "thinking_unsupported",
      message: `${name} doesn't report that it can think first, so it will simply answer.`,
    });
  }
  const preview: CheckPreviewDto = {
    model: { id: model.id, name, providerName: model.connection.name },
    thinking: request.thinking,
    gentle: request.gentle,
    byMeaning: world.vectors !== null,
    scenes,
    requests,
    issues,
    ready: !issues.some((i) => i.blocking),
    previewHash: hash.digest("hex"),
  };
  return { preview, workspaceId };
}

/** What a check would send, scene by scene. Changes nothing and contacts no model. */
export async function previewCheck(
  client: Db,
  actor: Actor,
  novelId: string,
  raw: z.input<typeof checkPreviewSchema>,
): Promise<CheckPreviewDto> {
  const { check, texts } = checkPreviewSchema.parse(raw);
  return (await build(client, actor, novelId, check, texts)).preview;
}

/** One check at a time in a workspace: says where the other one is, so it can be found. */
async function alreadyRunning(client: Db, workspaceId: string): Promise<ApiError> {
  const other = await client.storyCheck.findFirst({
    where: { workspaceId, state: "running" },
    select: { novel: { select: { title: true } } },
  });
  return conflict(
    `Another story check is running${other ? ` in “${other.novel.title}”` : ""}. Stop it first, or wait for it.`,
    "check_running",
  );
}

const isTaken = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/** Starts a check from a preview the author has seen. */
export async function startCheck(
  client: Db,
  actor: Actor,
  novelId: string,
  raw: z.input<typeof checkStartSchema>,
  requestId?: string,
): Promise<StoryCheckDto> {
  const { check: request, previewHash } = checkStartSchema.parse(raw);
  const { preview, workspaceId } = await build(client, actor, novelId, request, false);
  if (preview.previewHash !== previewHash) {
    throw new ApiError(
      "conflict",
      "The story changed since the preview. Check the new preview before starting.",
      { details: { reason: "context_changed", preview } },
    );
  }
  const blocking = preview.issues.find((i) => i.blocking);
  if (blocking) {
    throw new ApiError("invalid_request", blocking.message, { details: { reason: blocking.code } });
  }
  const id = newId();
  try {
    await client.$transaction(async (tx) => {
      await tx.storyCheck.create({
        data: {
          id,
          workspaceId,
          novelId,
          startedById: actor.userId,
          modelId: preview.model.id,
          modelName: preview.model.name,
          thinking: request.thinking,
          gentle: request.gentle,
        },
      });
      await tx.storyCheckScene.createMany({
        data: preview.scenes.map((scene, position) => ({
          checkId: id,
          sceneId: scene.sceneId,
          position,
          ...(scene.skipped ? { state: "skipped", reason: scene.skipped } : {}),
        })),
      });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "check.start",
        objectType: "story_check",
        objectId: id,
        requestId,
        metadata: {
          scenes: preview.scenes.length,
          requests: preview.requests,
          thinking: request.thinking,
          gentle: request.gentle,
        },
      });
    });
  } catch (error) {
    if (isTaken(error)) throw await alreadyRunning(client, workspaceId);
    throw error;
  }
  runCheck(client, id);
  return toDto(await load(client, novelId, id));
}

async function load(client: Db, novelId: string, id: string): Promise<Row> {
  const row = await client.storyCheck.findFirst({
    where: { id, novelId },
    include: { scenes: { orderBy: { position: "asc" } } },
  });
  if (!row) throw notFound();
  return row;
}

/** Who may start, stop and remove checks: those who may use AI and change the novel. */
async function assertRuns(client: Db, actor: Actor, novelId: string): Promise<void> {
  aiWorkspace(actor, "ai.use");
  await novelContext(client, actor, novelId, "library.write");
}

export async function listChecks(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<StoryCheckDto[]> {
  await novelContext(client, actor, novelId, "library.read");
  const rows = await client.storyCheck.findMany({
    where: { novelId },
    include: { scenes: true },
    orderBy: { createdAt: "desc" },
    take: LISTED,
  });
  return rows.map(toDto);
}

export async function getCheck(
  client: Db,
  actor: Actor,
  novelId: string,
  id: string,
): Promise<StoryCheckDetailDto> {
  await novelContext(client, actor, novelId, "library.read");
  const row = await load(client, novelId, id);
  const story = await loadStory(client, { novelId, seriesId: null });
  return {
    ...toDto(row),
    scenes: row.scenes.map((s) => ({
      sceneId: s.sceneId,
      label: story.byId.get(s.sceneId)?.label.label ?? "",
      state: s.state as CheckSceneState,
      reason: s.reason as CheckSceneReason | null,
      detail: s.detail,
      found: s.found,
      leftOut: leftOutOf(s.leftOut),
      seconds: s.seconds,
    })),
  };
}

/** Stops a check now. Finished scenes keep their results; the one being checked waits. */
export async function pauseCheck(
  client: Db,
  actor: Actor,
  novelId: string,
  id: string,
  requestId?: string,
): Promise<StoryCheckDto> {
  await assertRuns(client, actor, novelId);
  await load(client, novelId, id);
  await client.$transaction(async (tx) => {
    const { count } = await tx.storyCheck.updateMany({
      where: { id, state: "running" },
      data: { state: "paused", reason: "by_you", detail: null },
    });
    if (count === 0) return; // It ended or was stopped already: the same outcome.
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "check.pause",
      objectType: "story_check",
      objectId: id,
      requestId,
    });
  });
  await haltCheck(client, id);
  return toDto(await load(client, novelId, id));
}

/** Goes on with the scenes that are left and, unless told not to, those that failed. */
export async function resumeCheck(
  client: Db,
  actor: Actor,
  novelId: string,
  id: string,
  raw: z.input<typeof checkResumeSchema>,
  requestId?: string,
): Promise<StoryCheckDto> {
  await assertRuns(client, actor, novelId);
  const { retry } = checkResumeSchema.parse(raw);
  const row = await load(client, novelId, id);
  if (row.state === "running") return toDto(row);
  // Refused here, with the reason, rather than starting only to stop again.
  await checkModel(row.workspaceId, row.modelId, row.thinking);
  await haltCheck(client, id); // Its last step may still be ending.
  try {
    await client.$transaction(async (tx) => {
      if (retry) {
        await tx.storyCheckScene.updateMany({
          where: { checkId: id, state: "not_checked" },
          data: { state: "waiting", reason: null, detail: null, finishedAt: null },
        });
      }
      if ((await tx.storyCheckScene.count({ where: { checkId: id, state: "waiting" } })) === 0) {
        throw conflict("Every scene of this check is done.", "check_done");
      }
      const { count } = await tx.storyCheck.updateMany({
        where: { id, state: { not: "running" } },
        data: { state: "running", reason: null, detail: null, finishedAt: null, interruptions: 0 },
      });
      if (count === 0) return;
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "check.resume",
        objectType: "story_check",
        objectId: id,
        requestId,
      });
    });
  } catch (error) {
    if (isTaken(error)) throw await alreadyRunning(client, row.workspaceId);
    throw error;
  }
  runCheck(client, id);
  return toDto(await load(client, novelId, id));
}

/** Removes a check's record. What it found stays: that is the author's list. */
export async function deleteCheck(
  client: Db,
  actor: Actor,
  novelId: string,
  id: string,
  requestId?: string,
): Promise<{ removed: true }> {
  await assertRuns(client, actor, novelId);
  await load(client, novelId, id);
  await client.$transaction(async (tx) => {
    const { count } = await tx.storyCheck.deleteMany({ where: { id, novelId } });
    if (count === 0) return;
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "check.delete",
      objectType: "story_check",
      objectId: id,
      requestId,
    });
  });
  await haltCheck(client, id);
  return { removed: true };
}
