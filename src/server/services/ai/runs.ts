import "server-only";
import { createHash } from "node:crypto";
import type { GenerationRun } from "@/generated/prisma/client.ts";
import { ProviderError } from "@/server/ai/errors.ts";
import {
  attach,
  cancelRun as cancelLive,
  enqueueRun,
  liveText,
  queuePosition,
  type RunEvent,
} from "@/server/ai/executor.ts";
import { adapterFor } from "@/server/ai/providers/index.ts";
import type { ChatMessage, GenerationParameters } from "@/server/ai/providers/types.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import { db } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  aiWorkspace,
  cloudAllowed,
  defaultsOf,
  effectiveCaps,
  isUsable,
  providerApiError,
  targetFor,
} from "@/server/services/ai/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import type {
  GenerationParametersDto,
  RunCreate,
  RunDto,
  RunStreamEvent,
  RunTargetDto,
} from "@/shared/schemas/ai.ts";
import {
  FINISHED_STATUSES,
  generationParametersSchema,
  runCreateSchema,
  runOutcomeSchema,
} from "@/shared/schemas/ai.ts";
import { loadNode } from "@/server/services/structure/common.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { z } from "zod";

// Generation runs (AI-012…015, ADR-083). Phase 7 runs come from "Try a model" in settings.
// The run row keeps what was sent to whom and the draft that came back; the prompt itself
// is held in memory only while the run is active.

interface StoredParameters {
  sent: GenerationParametersDto;
  dropped: string[];
}

function storedParameters(value: unknown): StoredParameters {
  const raw = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const sent = generationParametersSchema.safeParse(raw.sent);
  return {
    sent: sent.success ? sent.data : {},
    dropped: Array.isArray(raw.dropped)
      ? raw.dropped.filter((item): item is string => typeof item === "string")
      : [],
  };
}

function usageOf(value: unknown): RunDto["usage"] {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" ? v : null);
  return { inputTokens: n(raw.inputTokens), outputTokens: n(raw.outputTokens) };
}

export function runDto(row: GenerationRun): RunDto {
  const parameters = storedParameters(row.parameters);
  // A live run's text is ahead of what was last written to the database.
  const live = row.status === "running" || row.status === "queued" ? liveText(row.id) : null;
  return {
    id: row.id,
    status: row.status,
    task: row.task,
    modelId: row.modelId,
    modelName: row.modelName,
    providerName: row.providerName,
    providerType: row.providerType,
    providerLocation: row.providerLocation,
    parameters: parameters.sent,
    droppedParameters: parameters.dropped,
    inputChars: row.inputChars,
    inputTokensEstimate: row.inputTokensEstimate,
    usage: usageOf(row.usage),
    output: live?.output ?? row.output,
    reasoning: live?.reasoning ?? row.reasoning,
    finishReason: row.finishReason,
    errorCategory: row.errorCategory,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    firstTokenAt: row.firstTokenAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    queuePosition: row.status === "queued" ? queuePosition(row.id) : null,
    sceneId: row.sceneId,
    baseContentVersion: row.baseContentVersion,
    target: targetOf(row.target),
    outcome: row.outcome,
  };
}

function targetOf(value: unknown): RunTargetDto | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  switch (raw.kind) {
    case "beat":
      return { kind: "beat", beatId: typeof raw.beatId === "string" ? raw.beatId : null };
    case "selection":
      return { kind: "selection", chars: n(raw.chars), occurrence: n(raw.occurrence) };
    case "summary":
      return { kind: "summary" };
    case "chat":
      return { kind: "chat", threadId: typeof raw.threadId === "string" ? raw.threadId : "" };
    default:
      return null;
  }
}

/** A model the actor may run now, with what it can do, or a clear refusal (AI-008). */
export async function runnableModel(workspaceId: string, modelId: string) {
  const model = await db.modelDefinition.findFirst({
    where: { id: modelId, workspaceId },
    include: { connection: true },
  });
  if (!model) throw notFound();
  return model;
}

export function unavailableError(location: "local" | "cloud"): ApiError {
  // The chosen model only: never another model or provider in its place (AI-008).
  return new ApiError(
    "conflict",
    location === "cloud" && !cloudAllowed()
      ? "Cloud AI is switched off on this server."
      : "This model is not available. Check that it and its connection are switched on, then refresh the models.",
    { details: { reason: "model_unavailable" } },
  );
}

export type RunnableModel = Awaited<ReturnType<typeof runnableModel>>;

/** Parameters to send: model defaults < prompt defaults < this request; unsupported ones dropped. */
export function resolveParameters(
  model: RunnableModel,
  layers: Record<string, unknown>[],
): { sent: GenerationParameters; dropped: string[] } {
  const caps = effectiveCaps(model);
  const adapter = adapterFor(model.connection.type);
  const wanted: Record<string, unknown> = { ...defaultsOf(model.defaults) };
  for (const layer of layers) {
    for (const [key, value] of Object.entries(defaultsOf(layer))) {
      if (value !== undefined) wanted[key] = value;
    }
  }
  const supported = new Set(adapter.supportedParameters(caps));
  const sent: GenerationParameters = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(wanted) as [keyof GenerationParameters, unknown][]) {
    if (value === undefined) continue;
    if (supported.has(key)) (sent as Record<string, unknown>)[key] = value;
    else dropped.push(key);
  }
  if (sent.maxOutput !== undefined && caps.maxOutput !== null && sent.maxOutput > caps.maxOutput) {
    sent.maxOutput = caps.maxOutput;
  }
  return { sent, dropped };
}

export interface LaunchInput {
  model: RunnableModel;
  messages: ChatMessage[];
  parameters: { sent: GenerationParameters; dropped: string[] };
  task: string;
  /** Context the provider should allocate (Ollama num_ctx, ADR-091). */
  contextLength?: number;
  /** The JSON shape the answer should have (story checks, ADR-148). */
  answerSchema?: object;
  promptRef?: string;
  personaRef?: string;
  novelId?: string;
  contextManifest?: unknown;
  previewHash?: string;
  inputTokensEstimate?: number;
  /** Editor runs: the scene, the content version the draft was made from, the place. */
  sceneId?: string;
  baseContentVersion?: number;
  target?: RunTargetDto;
}

/** Records the run and its audit event, then queues it. */
export async function launchRun(
  actor: Actor,
  workspaceId: string,
  input: LaunchInput,
  ctx: ServiceContext = {},
): Promise<RunDto> {
  const { model, messages } = input;
  const connection = model.connection;
  if (!isUsable(model, connection)) throw unavailableError(connection.location);
  let target;
  try {
    target = targetFor(connection);
  } catch (error) {
    if (error instanceof ProviderError) throw providerApiError(error);
    throw error;
  }
  const caps = effectiveCaps(model);
  const { sent, dropped } = input.parameters;
  const inputText = messages.map((m) => m.content).join("\n");
  const id = newId();
  const row = await db.$transaction(async (tx) => {
    const created = await tx.generationRun.create({
      data: {
        id,
        workspaceId,
        userId: actor.userId,
        connectionId: connection.id,
        modelId: model.id,
        providerType: connection.type,
        providerName: connection.name,
        providerLocation: connection.location,
        modelName: model.modelId,
        task: input.task,
        parameters: { sent: { ...sent }, dropped },
        inputChars: inputText.length,
        inputSha256: createHash("sha256").update(inputText).digest("hex"),
        inputTokensEstimate: input.inputTokensEstimate ?? Math.ceil(inputText.length / 4),
        promptRef: input.promptRef ?? null,
        personaRef: input.personaRef ?? null,
        novelId: input.novelId ?? null,
        ...(input.contextManifest === undefined
          ? {}
          : { contextManifest: input.contextManifest as object }),
        previewHash: input.previewHash ?? null,
        sceneId: input.sceneId ?? null,
        baseContentVersion: input.baseContentVersion ?? null,
        ...(input.target === undefined ? {} : { target: input.target }),
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "ai.run_start",
      objectType: "generation_run",
      objectId: id,
      requestId: ctx.requestId,
      metadata: {
        provider: connection.type,
        location: connection.location,
        model: model.modelId.slice(0, 200),
        task: input.task,
        inputChars: inputText.length,
      },
    });
    return created;
  });
  enqueueRun(db, {
    runId: id,
    userId: actor.userId,
    connectionId: connection.id,
    maxConcurrency: connection.maxConcurrency,
    target,
    chat: {
      model: model.modelId,
      messages,
      parameters: sent,
      capabilities: caps,
      ...(input.contextLength === undefined ? {} : { contextLength: input.contextLength }),
      ...(input.answerSchema === undefined ? {} : { answerSchema: input.answerSchema }),
    },
  });
  return runDto(row);
}

export async function createRun(
  actor: Actor,
  raw: RunCreate,
  ctx: ServiceContext = {},
): Promise<RunDto> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const input = runCreateSchema.parse(raw);
  const model = await runnableModel(workspaceId, input.modelId);
  const messages: ChatMessage[] = [
    ...(input.system ? [{ role: "system" as const, content: input.system }] : []),
    { role: "user", content: input.prompt },
  ];
  return launchRun(
    actor,
    workspaceId,
    {
      model,
      messages,
      parameters: resolveParameters(model, [input.parameters ?? {}]),
      task: "try",
    },
    ctx,
  );
}

async function ownRun(actor: Actor, id: string): Promise<GenerationRun> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const row = await db.generationRun.findFirst({
    where: { id, workspaceId, userId: actor.userId },
  });
  if (!row) throw notFound();
  return row;
}

export async function getRun(actor: Actor, id: string): Promise<RunDto> {
  return runDto(await ownRun(actor, id));
}

export async function listRuns(actor: Actor, limit = 20): Promise<RunDto[]> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const rows = await db.generationRun.findMany({
    where: { workspaceId, userId: actor.userId },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(limit, 1), 50),
  });
  return rows.map(runDto);
}

export async function cancelRun(
  actor: Actor,
  id: string,
  ctx: ServiceContext = {},
): Promise<RunDto> {
  const row = await ownRun(actor, id);
  if (FINISHED_STATUSES.includes(row.status)) return runDto(row);
  await db.generationRun.updateMany({
    where: { id, cancelRequestedAt: null },
    data: { cancelRequestedAt: ctx.now ?? new Date() },
  });
  const held = await cancelLive(db, id);
  if (!held) {
    // Not running in this process (it stopped): record the outcome without resubmitting.
    await db.generationRun.updateMany({
      where: { id, status: { in: ["queued", "running"] } },
      data: {
        status: "interrupted",
        finishedAt: new Date(),
        errorCategory: "interrupted",
        errorMessage: "Interrupted. It was not sent again.",
      },
    });
  }
  // Wait briefly for the provider connection to close so the answer shows the final state.
  for (let i = 0; i < 50; i++) {
    const latest = await db.generationRun.findUniqueOrThrow({ where: { id } });
    if (FINISHED_STATUSES.includes(latest.status)) return runDto(latest);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return runDto(await db.generationRun.findUniqueOrThrow({ where: { id } }));
}

const encoder = new TextEncoder();
const sse = (event: RunStreamEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

/**
 * Server-Sent Events for one run: a snapshot first (text so far), then deltas and status
 * changes, closing when the run ends. Reconnecting starts again from a snapshot.
 */
export async function streamRun(actor: Actor, id: string, signal: AbortSignal): Promise<Response> {
  const row = await ownRun(actor, id);
  let detach: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    detach?.();
    detach = null;
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        stop();
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      };
      const sendStatus = async () => {
        const latest = await db.generationRun.findUnique({ where: { id } });
        if (!latest || closed) return;
        controller.enqueue(sse({ type: "status", run: runDto(latest) }));
        if (FINISHED_STATUSES.includes(latest.status)) close();
      };
      const onEvent = (event: RunEvent) => {
        if (closed) return;
        if (event.type === "status") {
          void sendStatus();
          return;
        }
        controller.enqueue(sse(event));
      };
      // Text so far and the listener in one step: nothing falls in between (ADR-083).
      const live = FINISHED_STATUSES.includes(row.status) ? null : attach(id, onEvent);
      const snapshot = runDto(row);
      if (live) {
        detach = live.detach;
        snapshot.output = live.output;
        snapshot.reasoning = live.reasoning;
      }
      controller.enqueue(sse({ type: "snapshot", run: snapshot }));
      if (!live) {
        // Finished, or not held by this process: nothing more will come.
        void sendStatus().then(close);
        return;
      }
      heartbeat = setInterval(() => {
        if (!closed) controller.enqueue(encoder.encode(": keep-alive\n\n"));
      }, 15_000);
      signal.addEventListener("abort", close, { once: true });
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}

/**
 * What the author did with an editor draft (AIW-009, ADR-095): stored without any text.
 * Recording the same outcome again is harmless; a different one is refused.
 */
export async function recordOutcome(
  actor: Actor,
  id: string,
  raw: z.input<typeof runOutcomeSchema>,
  ctx: ServiceContext = {},
): Promise<RunDto> {
  const { outcome } = runOutcomeSchema.parse(raw);
  const row = await ownRun(actor, id);
  if (!row.sceneId) {
    throw new ApiError("invalid_request", "This draft is not for a scene.");
  }
  if (row.outcome === outcome) return runDto(row);
  if (row.outcome !== null) {
    throw conflict("You already decided about this draft.", "outcome_recorded", {
      outcome: row.outcome,
    });
  }
  if (!FINISHED_STATUSES.includes(row.status) && outcome !== "dismissed") {
    throw conflict("The draft is not finished yet.", "run_active");
  }
  if (outcome !== "dismissed" && !row.output.trim()) {
    throw conflict("This draft has no text to use.", "run_empty");
  }
  const updated = await db.$transaction(async (tx) => {
    const changed = await tx.generationRun.updateMany({
      where: { id, outcome: null },
      data: { outcome, outcomeAt: ctx.now ?? new Date() },
    });
    if (changed.count === 0)
      throw conflict("You already decided about this draft.", "outcome_recorded");
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "ai.run_outcome",
      objectType: "generation_run",
      objectId: id,
      requestId: ctx.requestId,
      metadata: { outcome, task: row.task },
    });
    return tx.generationRun.findUniqueOrThrow({ where: { id } });
  });
  if (outcome === "dismissed" && !FINISHED_STATUSES.includes(updated.status)) {
    await cancelRun(actor, id, ctx);
  }
  return runDto(updated);
}

/** Drafts for a scene the author has not decided about yet (recoverable after a reload). */
export async function listSceneDrafts(actor: Actor, sceneId: string): Promise<RunDto[]> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  await loadNode(db, actor, "scene", sceneId, "library.read");
  const since = new Date(Date.now() - DRAFT_DAYS * 86_400_000);
  const rows = await db.generationRun.findMany({
    where: {
      workspaceId,
      userId: actor.userId,
      sceneId,
      outcome: null,
      createdAt: { gte: since },
      status: { not: "failed" },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  return rows
    .map(runDto)
    .filter((run) => !FINISHED_STATUSES.includes(run.status) || run.output.trim());
}

/** Undecided drafts older than this are no longer offered (the runs stay in AI history). */
export const DRAFT_DAYS = 7;
