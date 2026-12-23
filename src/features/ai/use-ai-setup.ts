"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ApiClientError,
  apiFetch,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import { useRun } from "@/features/ai/use-run.ts";
import type { PromptTypeName } from "@/shared/prompts/catalogue.ts";
import { writesText, type CollectionDto, type ModelDto, type RunDto } from "@/shared/schemas/ai.ts";
import type { ContextPreviewDto, ContextRequest } from "@/shared/schemas/context.ts";
import type { PersonaDto } from "@/shared/schemas/personas.ts";
import type { EffectivePromptDto, PromptDto } from "@/shared/schemas/prompts.ts";

// Shared by the editor's AI drafts and Workshop chat: what models and prompts there are, and
// the preview → run flow (ADR-092: what you saw is what is sent).

export interface AiSetup {
  models: ModelDto[];
  collections: CollectionDto[];
  prompts: PromptDto[];
  effective: EffectivePromptDto[];
  /** Personas this novel can use (ADR-121). */
  personas: PersonaDto[];
}

/** The last model chosen, kept for this browser tab so each dialog starts with it. */
let lastModelId: string | null = null;

export function useAiSetup(novelId: string, enabled = true) {
  const [setup, setSetup] = useState<AiSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modelId, setModelIdState] = useState<string | null>(lastModelId);

  const load = useCallback(async () => {
    try {
      const [all, collections, prompts, effective, personas] = await Promise.all([
        apiFetch<ModelDto[]>("/ai/models"),
        apiFetch<CollectionDto[]>("/ai/collections"),
        apiFetch<PromptDto[]>("/prompts"),
        apiFetch<EffectivePromptDto[]>(`/novels/${novelId}/prompts`),
        apiFetch<PersonaDto[]>(`/ai/personas?novelId=${novelId}`),
      ]);
      const models = all.filter(writesText);
      setSetup({ models, collections, prompts, effective, personas });
      setModelIdState((current) => {
        const keep = current && models.some((m) => m.id === current && m.usable) ? current : null;
        return keep ?? models.find((m) => m.usable)?.id ?? null;
      });
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, "AI settings could not be loaded."));
    }
  }, [novelId]);

  useEffect(() => {
    if (!enabled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [enabled, load]);

  const setModelId = useCallback((id: string | null) => {
    lastModelId = id;
    setModelIdState(id);
  }, []);

  return { setup, error, modelId, setModelId, reload: load };
}

/** Prompts that can run for a task, and the name of the default one. */
export function promptOptions(setup: AiSetup | null, task: PromptTypeName) {
  const prompts = setup?.prompts ?? [];
  const effective = setup?.effective.find((e) => e.type === task);
  const defaultName = effective
    ? (prompts.find((p) => p.id === effective.promptId)?.name ?? effective.promptId)
    : "";
  return {
    defaultName,
    defaultId: effective?.promptId ?? null,
    choices: prompts.filter((p) => p.kind === "prompt" && p.type === task && !p.archived),
  };
}

interface Refusal {
  reason?: string;
  preview?: ContextPreviewDto;
}

export function refusalOf(caught: unknown): Refusal | null {
  return caught instanceof ApiClientError &&
    typeof caught.details === "object" &&
    caught.details !== null
    ? caught.details
    : null;
}

/**
 * Preview, then run exactly that. `run` posts to the novel's run endpoint unless a path is
 * given (chat sends to its thread); a changed context returns the new preview instead.
 */
export function usePreviewRun(novelId: string) {
  const [preview, setPreview] = useState<ContextPreviewDto | null>(null);
  const [request, setRequest] = useState<ContextRequest | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmCloud, setConfirmCloud] = useState(false);
  const runner = useRun();
  const { clear: clearRun, follow } = runner;

  const reset = useCallback(() => {
    clearRun();
    setPreview(null);
    setRequest(null);
    setProblem(null);
    setConfirmCloud(false);
  }, [clearRun]);

  const doPreview = useCallback(
    async (body: ContextRequest): Promise<ContextPreviewDto | null> => {
      setPreviewing(true);
      setProblem(null);
      try {
        const result = await apiFetch<ContextPreviewDto>(`/novels/${novelId}/context/preview`, {
          method: "POST",
          body,
        });
        setPreview(result);
        setRequest(body);
        setConfirmCloud(false);
        return result;
      } catch (caught) {
        setPreview(null);
        setProblem(errorMessage(caught, "The preview could not be made."));
        return null;
      } finally {
        setPreviewing(false);
      }
    },
    [novelId],
  );

  /** Starts the run; returns the endpoint's answer, or null when refused (with a reason). */
  const doRun = useCallback(
    async <T = RunDto>(options: { path?: string; runOf?: (result: T) => RunDto | null } = {}) => {
      if (!preview || !request) return null;
      setStarting(true);
      setProblem(null);
      try {
        const result = await apiFetch<T>(options.path ?? `/novels/${novelId}/context/run`, {
          method: "POST",
          headers: { "Idempotency-Key": newIdempotencyKey() },
          body: { context: request, previewHash: preview.previewHash, confirmCloud },
        });
        const run = options.runOf ? options.runOf(result) : (result as unknown as RunDto);
        if (run) follow(run.id);
        return result;
      } catch (caught) {
        const refusal = refusalOf(caught);
        if (refusal?.preview) {
          setPreview(refusal.preview);
          setConfirmCloud(false);
          setProblem(
            refusal.reason === "context_changed"
              ? "Something changed since the preview. Check the updated preview, then try again."
              : errorMessage(caught),
          );
        } else {
          setProblem(errorMessage(caught, "The model could not be started."));
        }
        return null;
      } finally {
        setStarting(false);
      }
    },
    [novelId, preview, request, confirmCloud, follow],
  );

  const cloud = preview?.model.location === "cloud";
  const canRun = preview !== null && preview.ready && (!cloud || confirmCloud) && !runner.active;
  return {
    preview,
    previewing,
    starting,
    problem,
    setProblem,
    confirmCloud,
    setConfirmCloud,
    cloud,
    canRun,
    doPreview,
    doRun,
    reset,
    runner,
  };
}
