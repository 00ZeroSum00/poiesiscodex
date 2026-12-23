import "server-only";
import { answerTokens } from "@/shared/ai/answer-length.ts";
import { createHash } from "node:crypto";
import { assemble, type Assembled } from "@/server/ai/context/assemble.ts";
import { gather } from "@/server/ai/context/gather.ts";
import { db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { aiWorkspace, effectiveCaps, isUsable, overridesOf } from "@/server/services/ai/common.ts";
import { modelUnusableReason } from "@/server/services/ai/personas.ts";
import {
  launchRun,
  resolveParameters,
  runnableModel,
  type RunnableModel,
} from "@/server/services/ai/runs.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import type { RunDto, RunTargetDto } from "@/shared/schemas/ai.ts";
import { normaliseSelection } from "@/shared/text/ai-text.ts";
import {
  contextRequestSchema,
  contextRunSchema,
  type ContextBudgetDto,
  type ContextPreviewDto,
  type ContextRequest,
  type ContextRequestParsed,
} from "@/shared/schemas/context.ts";
import type { z } from "zod";

// Context preview and runs from it (ADR-091, ADR-092, CTX-008…010).

/** Provider limits above this are not used unless the owner sets the model's context. */
export const CONTEXT_CAP = 16_384;
/** Assumed when neither the owner nor the provider gives a limit. */
export const CONTEXT_ASSUMED = 4_096;
/** Answer room when nobody set a length (ADR-140): a quarter of the context, within these. */
export const RESERVED_OUTPUT_MIN = 1_024;
export const RESERVED_OUTPUT_MAX = 4_096;

export function defaultReservedOutput(context: number): number {
  return Math.min(RESERVED_OUTPUT_MAX, Math.max(RESERVED_OUTPUT_MIN, Math.floor(context / 4)));
}

export function contextToUse(model: RunnableModel): {
  contextToUse: number;
  source: ContextBudgetDto["source"];
} {
  const owner = overridesOf(model.overrides).contextWindow;
  if (owner !== null) return { contextToUse: owner, source: "owner" };
  const provider = effectiveCaps(model).contextWindow;
  if (provider !== null)
    return { contextToUse: Math.min(provider, CONTEXT_CAP), source: "provider" };
  return { contextToUse: CONTEXT_ASSUMED, source: "assumed" };
}

interface Built {
  preview: ContextPreviewDto;
  assembled: Assembled;
  model: RunnableModel;
  parameters: ReturnType<typeof resolveParameters>;
}

function hashOf(preview: Omit<ContextPreviewDto, "previewHash" | "ready">): string {
  const material = {
    messages: preview.messages,
    manifest: preview.manifest.map((m) => [m.type, m.id, m.version, m.status]),
    model: [preview.model.id, preview.model.name, preview.model.location],
    parameters: preview.parameters,
    contextToUse: preview.budget.contextToUse,
    prompt: preview.prompt.ref,
    persona: preview.persona?.ref ?? null,
  };
  return createHash("sha256").update(JSON.stringify(material)).digest("hex");
}

async function build(actor: Actor, novelId: string, raw: ContextRequest): Promise<Built> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const request = contextRequestSchema.parse(raw);
  const model = await runnableModel(workspaceId, request.modelId);
  const gathered = await gather(db, actor, novelId, request);
  const parameters = resolveParameters(model, [
    gathered.promptDefaults,
    ...(request.answerWords === null ? [] : [{ maxOutput: answerTokens(request.answerWords) }]),
    request.parameters,
  ]);
  // The answer's room is reserved, and sent as the answer limit so it is kept (ADR-091).
  const context = contextToUse(model);
  const asked = parameters.sent.maxOutput;
  const assembleWith = (room: number) => {
    // The model's own answer limit may be lower than the default room.
    const sent =
      asked ??
      (parameters.dropped.includes("maxOutput")
        ? undefined
        : resolveParameters(model, [{ maxOutput: room }]).sent.maxOutput);
    const budget = { ...context, reservedOutput: sent ?? room };
    return { sent, assembled: assemble({ ...gathered.snapshot, budget }) };
  };
  let result = assembleWith(defaultReservedOutput(context.contextToUse));
  // The larger default room never turns away what the author chose: it shrinks first (ADR-140).
  if (
    asked === undefined &&
    result.assembled.budget.reservedOutput > RESERVED_OUTPUT_MIN &&
    result.assembled.issues.some((i) => i.code === "required_too_large")
  ) {
    result = assembleWith(RESERVED_OUTPUT_MIN);
  }
  const { assembled } = result;
  if (result.sent !== undefined) parameters.sent.maxOutput = result.sent;
  const available = isUsable(model, model.connection);
  const issues = [...assembled.issues];
  if (!available) {
    issues.unshift({
      blocking: true,
      code: "model_unavailable",
      message:
        "This model is not available. Check that it and its connection are switched on, then refresh the models.",
    });
  }
  const chosenPersona = gathered.snapshot.prompt.persona;
  if (chosenPersona) {
    // The persona's preferred model is a suggestion: never a silent switch (ADR-121).
    const preferred = await db.personaModel.findUnique({
      where: { workspaceId_personaRef: { workspaceId, personaRef: chosenPersona.id } },
      include: { model: { include: { connection: true } } },
    });
    if (preferred && preferred.modelId !== model.id) {
      const current = model.displayName || model.modelId;
      const wanted = preferred.model.displayName || preferred.model.modelId;
      const reason = modelUnusableReason(preferred.model, preferred.model.connection);
      issues.push(
        reason
          ? {
              blocking: false,
              code: "persona_model_unavailable",
              message: `${chosenPersona.name} is set to use ${wanted}, which can't be used now: ${reason} This run uses ${current}.`,
            }
          : {
              blocking: false,
              code: "persona_model_other",
              message: `${chosenPersona.name} is set to use ${wanted}; this run uses ${current}.`,
            },
      );
    }
  }
  if (parameters.dropped.length > 0) {
    // Model compatibility (PRM-013): settings this model cannot take are not sent.
    issues.push({
      blocking: false,
      code: "parameters_dropped",
      message: `This model can’t take these settings, so they won’t be sent: ${[...parameters.dropped].sort().join(", ")}.`,
    });
  }
  const p = gathered.snapshot.prompt;
  const partial = {
    task: request.task,
    mode: gathered.snapshot.mode,
    messages: assembled.messages,
    manifest: assembled.manifest,
    issues,
    budget: assembled.budget,
    prompt: { id: p.id, ref: p.ref, name: p.name, source: p.source },
    persona: p.persona
      ? {
          id: p.persona.id,
          ref: p.persona.ref,
          name: p.persona.name,
          placement: p.persona.placement,
        }
      : null,
    model: {
      id: model.id,
      name: model.displayName || model.modelId,
      providerName: model.connection.name,
      location: model.connection.location,
      available,
    },
    parameters: { ...parameters.sent },
  };
  const preview: ContextPreviewDto = {
    ...partial,
    ready: !issues.some((i) => i.blocking),
    previewHash: hashOf(partial),
  };
  return { preview, assembled, model, parameters };
}

/** What would be sent, exactly, and why (CTX-010). Changes nothing. */
export async function previewContext(
  actor: Actor,
  novelId: string,
  raw: ContextRequest,
): Promise<ContextPreviewDto> {
  return (await build(actor, novelId, raw)).preview;
}

/** A preview the author saw, checked again and ready to launch. */
export interface PreparedRun {
  built: Built;
  request: ContextRequestParsed;
}

/**
 * Checks a run request against a preview the author has seen. The context is assembled
 * again with the same code; if anything differs from the preview the run is refused with
 * the new preview (409 context_changed): no hidden retrieval (ADR-092).
 */
export async function prepareRun(
  actor: Actor,
  novelId: string,
  raw: z.input<typeof contextRunSchema>,
): Promise<PreparedRun> {
  const input = contextRunSchema.parse(raw);
  const built = await build(actor, novelId, input.context);
  const { preview } = built;
  if (preview.previewHash !== input.previewHash) {
    throw new ApiError(
      "conflict",
      "The context changed since the preview. Check the new preview before running.",
      {
        details: { reason: "context_changed", preview },
      },
    );
  }
  const blocking = preview.issues.find((i) => i.blocking);
  if (blocking) {
    throw new ApiError(
      blocking.code === "model_unavailable" ? "conflict" : "invalid_request",
      blocking.message,
      {
        details: { reason: blocking.code, preview },
      },
    );
  }
  if (preview.model.location === "cloud" && !input.confirmCloud) {
    throw new ApiError(
      "invalid_request",
      `Confirm that this text may be sent to ${preview.model.providerName}, outside this computer.`,
      {
        details: { reason: "cloud_confirmation_required" },
      },
    );
  }
  return { built, request: contextRequestSchema.parse(input.context) };
}

function targetFor(request: ContextRequestParsed): RunTargetDto {
  switch (request.task) {
    case "beat":
      return { kind: "beat", beatId: request.beatId };
    case "rewrite":
      return {
        kind: "selection",
        chars: normaliseSelection(request.selection).length,
        occurrence: request.occurrence,
      };
    case "summary":
      return { kind: "summary" };
    case "chat":
      return { kind: "chat", threadId: request.thread?.id ?? "" };
  }
}

/** Launches a prepared run. Editor runs (with a saved version) are tied to their scene. */
export async function startRun(
  actor: Actor,
  novelId: string,
  prepared: PreparedRun,
  ctx: ServiceContext = {},
): Promise<RunDto> {
  const { built, request } = prepared;
  const { preview } = built;
  const manifest = preview.manifest.map((m) => ({
    id: m.id,
    type: m.type,
    version: m.version,
    reason: m.reason,
    status: m.status,
    estimate: m.estimate,
  }));
  const workspaceId = aiWorkspace(actor, "ai.use");
  const editor =
    request.task !== "chat" && request.sceneId !== null && request.baseContentVersion !== null;
  return launchRun(
    actor,
    workspaceId,
    {
      model: built.model,
      messages: preview.messages,
      parameters: built.parameters,
      task: preview.task,
      ...(built.model.connection.type === "ollama"
        ? { contextLength: preview.budget.contextToUse }
        : {}),
      promptRef: preview.prompt.ref,
      ...(preview.persona ? { personaRef: preview.persona.ref } : {}),
      novelId,
      contextManifest: { mode: preview.mode, budget: preview.budget, items: manifest },
      previewHash: preview.previewHash,
      inputTokensEstimate: preview.budget.estimate,
      target: targetFor(request),
      ...(editor && request.sceneId !== null && request.baseContentVersion !== null
        ? { sceneId: request.sceneId, baseContentVersion: request.baseContentVersion }
        : {}),
    },
    ctx,
  );
}

/** Starts a run from a preview the author has seen (ADR-092). */
export async function runFromPreview(
  actor: Actor,
  novelId: string,
  raw: z.input<typeof contextRunSchema>,
  ctx: ServiceContext = {},
): Promise<RunDto> {
  return startRun(actor, novelId, await prepareRun(actor, novelId, raw), ctx);
}
