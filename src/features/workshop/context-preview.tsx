"use client";

import { Copy, Eye, Play, Square } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField, TextAreaField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { PreviewResult } from "@/features/ai/context-result.tsx";
import { PromptInputFields } from "@/features/ai/prompt-inputs.tsx";
import { ModelPicker } from "@/features/ai/model-picker.tsx";
import { PersonaField, usePersonaChoice } from "@/features/ai/persona-picker.tsx";
import { runNotice } from "@/shared/text/run-notice.ts";
import type { PersonaDto } from "@/shared/schemas/personas.ts";
import { useRun } from "@/features/ai/use-run.ts";
import {
  ApiClientError,
  apiFetch,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import {
  PROMPT_TYPE_HELP,
  PROMPT_TYPE_LABEL,
  PROMPT_TYPES,
  type PromptTypeName,
} from "@/shared/prompts/catalogue.ts";
import { writesText, type CollectionDto, type ModelDto, type RunDto } from "@/shared/schemas/ai.ts";
import type { EntrySummaryDto, SnippetSummaryDto } from "@/shared/schemas/codex.ts";
import type { ContextPreviewDto } from "@/shared/schemas/context.ts";
import type { EffectivePromptDto, PromptDto } from "@/shared/schemas/prompts.ts";
import type { StructureDto } from "@/shared/schemas/structure.ts";
import { ResearchPicker, type ChosenPassage } from "@/features/research/research-picker.tsx";

// Workshop → Context preview (ADR-092/093, CTX-010): choose a task, scene, model and prompt,
// see exactly what would be sent and why, then run it. The answer is a draft shown here only;
// nothing is added to the manuscript or the Codex (Phase 9 adds accepting output).

interface SceneOption {
  id: string;
  label: string;
  excluded: boolean;
}

export function ContextPreview({ novelId }: { novelId: string }) {
  const toast = useToast();
  const [scenes, setScenes] = useState<SceneOption[]>([]);
  const [models, setModels] = useState<ModelDto[]>([]);
  const [collections, setCollections] = useState<CollectionDto[]>([]);
  const [prompts, setPrompts] = useState<PromptDto[]>([]);
  const [effective, setEffective] = useState<EffectivePromptDto[]>([]);
  const [personas, setPersonas] = useState<PersonaDto[]>([]);
  const [entries, setEntries] = useState<EntrySummaryDto[]>([]);
  const [snippets, setSnippets] = useState<SnippetSummaryDto[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [task, setTask] = useState<PromptTypeName>("beat");
  const [mode, setMode] = useState<"scene" | "novel_end">("scene");
  const [sceneId, setSceneId] = useState("");
  const [modelId, setModelId] = useState<string | null>(null);
  const [promptId, setPromptId] = useState("");
  const [beat, setBeat] = useState("");
  const [selection, setSelection] = useState("");
  const [request, setRequest] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [codex, setCodex] = useState<string[]>([]);
  const [chosenSnippets, setChosenSnippets] = useState<string[]>([]);
  const [research, setResearch] = useState<ChosenPassage[]>([]);

  const [preview, setPreview] = useState<ContextPreviewDto | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmCloud, setConfirmCloud] = useState(false);
  const { run, error: runError, active, stop, follow } = useRun();
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [
        structure,
        everyModel,
        collectionList,
        promptList,
        effectiveList,
        entryList,
        snippetList,
        personaList,
      ] = await Promise.all([
        apiFetch<StructureDto>(`/novels/${novelId}/structure`),
        apiFetch<ModelDto[]>("/ai/models"),
        apiFetch<CollectionDto[]>("/ai/collections"),
        apiFetch<PromptDto[]>("/prompts"),
        apiFetch<EffectivePromptDto[]>(`/novels/${novelId}/prompts`),
        apiFetch<EntrySummaryDto[]>(`/novels/${novelId}/codex`),
        apiFetch<SnippetSummaryDto[]>(`/novels/${novelId}/snippets`),
        apiFetch<PersonaDto[]>(`/ai/personas?novelId=${novelId}`),
      ]);
      const modelList = everyModel.filter(writesText);
      const options: SceneOption[] = [];
      let chapterNumber = 0;
      for (const act of structure.acts) {
        if (act.archivedAt) continue;
        for (const chapter of act.chapters) {
          chapterNumber++;
          if (chapter.archivedAt) continue;
          chapter.scenes.forEach((scene, index) => {
            if (scene.archivedAt) return;
            const chapterLabel = chapter.title || `Chapter ${String(chapterNumber)}`;
            options.push({
              id: scene.id,
              label: `${chapterLabel} · ${scene.title || `Scene ${String(index + 1)}`}`,
              excluded: scene.aiExcluded,
            });
          });
        }
      }
      setScenes(options);
      setSceneId((current) => current || (options.find((o) => !o.excluded)?.id ?? ""));
      setModels(modelList);
      setCollections(collectionList);
      setModelId((current) => current ?? modelList.find((m) => m.usable)?.id ?? null);
      setPrompts(promptList);
      setEffective(effectiveList);
      setPersonas(personaList);
      setEntries(entryList.filter((e) => e.aiVisibility !== "never"));
      setSnippets(snippetList.filter((s) => s.aiVisibility !== "never"));
      setLoadError(null);
    } catch (caught) {
      setLoadError(errorMessage(caught, "The Workshop could not be loaded."));
    } finally {
      setLoaded(true);
    }
  }, [novelId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const persona = usePersonaChoice({
    action: "workshop-preview",
    personas,
    models,
    modelId,
    setModelId,
  });
  const defaultPrompt = effective.find((e) => e.type === task);
  const promptChoices = prompts.filter(
    (p) => p.kind === "prompt" && p.type === task && !p.archived,
  );
  const activePrompt = prompts.find((p) => p.id === (promptId || defaultPrompt?.promptId)) ?? null;
  const usesScene = task !== "chat" || mode === "scene";

  const body = useMemo(
    () => ({
      task,
      mode: task === "chat" ? mode : "scene",
      sceneId: usesScene ? sceneId || null : null,
      modelId,
      promptId: promptId || null,
      personaId: persona.personaId || null,
      inputs,
      request,
      beat: task === "beat" ? beat : "",
      selection: task === "rewrite" ? selection : "",
      codex,
      snippets: chosenSnippets,
      research: research.map((r) => r.id),
    }),
    [
      task,
      mode,
      usesScene,
      sceneId,
      modelId,
      promptId,
      persona.personaId,
      inputs,
      request,
      beat,
      selection,
      codex,
      chosenSnippets,
      research,
    ],
  );

  // Any change makes the shown preview out of date: it must be previewed again before a run.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- invalidate on input change
    setPreview(null);
    setConfirmCloud(false);
  }, [body]);

  const doPreview = async () => {
    if (!modelId) {
      setFormError("Choose a model. Add one in Settings → AI if the list is empty.");
      return;
    }
    setPreviewing(true);
    setFormError(null);
    setNotice(null);
    try {
      setPreview(
        await apiFetch<ContextPreviewDto>(`/novels/${novelId}/context/preview`, {
          method: "POST",
          body,
        }),
      );
    } catch (caught) {
      setFormError(errorMessage(caught, "The preview could not be made."));
    } finally {
      setPreviewing(false);
    }
  };

  const doRun = async () => {
    if (!preview) return;
    setStarting(true);
    setNotice(null);
    try {
      const created = await apiFetch<RunDto>(`/novels/${novelId}/context/run`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: { context: body, previewHash: preview.previewHash, confirmCloud },
      });
      follow(created.id);
    } catch (caught) {
      const details =
        caught instanceof ApiClientError &&
        typeof caught.details === "object" &&
        caught.details !== null
          ? (caught.details as { reason?: string; preview?: ContextPreviewDto })
          : null;
      if (details?.preview) {
        setPreview(details.preview);
        setConfirmCloud(false);
        setNotice(
          details.reason === "context_changed"
            ? "Something changed since the preview. Check the updated preview, then run again."
            : errorMessage(caught),
        );
      } else {
        setNotice(errorMessage(caught, "The run could not be started."));
      }
    } finally {
      setStarting(false);
    }
  };

  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  if (!loaded) return <p className="text-ink-muted">Loading…</p>;
  if (loadError)
    return (
      <p role="alert" className="text-danger">
        {loadError}
      </p>
    );

  const cloud = preview?.model.location === "cloud";
  const canRun = preview !== null && preview.ready && (!cloud || confirmCloud) && !active;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <form
        aria-label="Context preview"
        className="flex min-w-0 flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void doPreview();
        }}
      >
        <SelectField
          label="Task"
          value={task}
          onChange={(e) => {
            setTask(e.target.value as PromptTypeName);
            setPromptId("");
            setInputs({});
          }}
          options={PROMPT_TYPES.map((t) => ({ value: t, label: PROMPT_TYPE_LABEL[t] }))}
          hint={PROMPT_TYPE_HELP[task]}
        />
        {task === "chat" && (
          <SelectField
            label="Story so far"
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as "scene" | "novel_end");
            }}
            options={[
              { value: "scene", label: "Up to a scene" },
              { value: "novel_end", label: "The whole novel (includes spoilers)" },
            ]}
          />
        )}
        {usesScene && (
          <SelectField
            label="Scene"
            value={sceneId}
            onChange={(e) => {
              setSceneId(e.target.value);
            }}
            options={
              scenes.length === 0
                ? [{ value: "", label: "No scenes yet" }]
                : scenes.map((s) => ({
                    value: s.id,
                    label: s.excluded ? `${s.label} (excluded from AI)` : s.label,
                  }))
            }
            hint="Only this scene and earlier ones are used; later scenes and books are never sent."
          />
        )}
        <ModelPicker
          models={models}
          collections={collections}
          value={modelId}
          onChange={setModelId}
        />
        <SelectField
          label="Prompt"
          value={promptId}
          onChange={(e) => {
            setPromptId(e.target.value);
            setInputs({});
          }}
          options={[
            {
              value: "",
              label: `Default${defaultPrompt ? ` — ${prompts.find((p) => p.id === defaultPrompt.promptId)?.name ?? defaultPrompt.promptId}` : ""}`,
            },
            ...promptChoices.map((p) => ({
              value: p.id,
              label: `${p.name}${p.builtIn ? " (built in)" : ` (${p.scopeLabel})`}`,
            })),
          ]}
        />
        <PersonaField
          personas={personas}
          value={persona.personaId}
          notice={persona.notice}
          onChange={persona.choose}
        />
        <PromptInputFields
          inputs={activePrompt?.current.inputs ?? []}
          values={inputs}
          onChange={setInputs}
        />
        {task === "beat" && (
          <TextAreaField
            label="Beat"
            rows={3}
            maxLength={4000}
            value={beat}
            onChange={(e) => {
              setBeat(e.target.value);
            }}
            hint="What should happen next, at the end of the scene."
          />
        )}
        {task === "rewrite" && (
          <TextAreaField
            label="Text to rewrite"
            rows={4}
            maxLength={20000}
            value={selection}
            onChange={(e) => {
              setSelection(e.target.value);
            }}
            hint="Paste it exactly as it appears in the scene."
          />
        )}
        {(task === "chat" || task === "rewrite") && (
          <TextAreaField
            label={task === "chat" ? "Message" : "Instruction (for “Rewrite as instructed”)"}
            rows={3}
            maxLength={8000}
            value={request}
            onChange={(e) => {
              setRequest(e.target.value);
            }}
          />
        )}
        <details className="rounded border border-rule p-2">
          <summary className="cursor-pointer">
            Choose Codex entries, musings and research (
            {codex.length + chosenSnippets.length + research.length})
          </summary>
          <p className="mt-2 text-sm text-ink-muted">
            Chosen items are always sent; if they don’t fit, the preview says so instead of leaving
            them out.
          </p>
          <fieldset className="mt-2">
            <legend className="font-medium">Codex</legend>
            {entries.length === 0 ? <p className="text-sm text-ink-muted">No entries.</p> : null}
            <ul className="max-h-48 overflow-y-auto">
              {entries.map((e) => (
                <li key={e.id}>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={codex.includes(e.id)}
                      onChange={() => {
                        setCodex(toggle(codex, e.id));
                      }}
                    />
                    {e.name}
                    {e.aiVisibility === "manual" ? (
                      <span className="text-ink-muted">(only when chosen)</span>
                    ) : null}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <fieldset className="mt-2">
            <legend className="font-medium">Musings</legend>
            {snippets.length === 0 ? <p className="text-sm text-ink-muted">No musings.</p> : null}
            <ul className="max-h-48 overflow-y-auto">
              {snippets.map((s) => (
                <li key={s.id}>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={chosenSnippets.includes(s.id)}
                      onChange={() => {
                        setChosenSnippets(toggle(chosenSnippets, s.id));
                      }}
                    />
                    {s.title}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <div className="mt-2">
            <ResearchPicker novelId={novelId} chosen={research} onChange={setResearch} />
          </div>
        </details>
        {formError && (
          <p role="alert" className="text-danger">
            {formError}
          </p>
        )}
        <Button
          type="submit"
          variant="primary"
          icon={<Eye size={16} aria-hidden />}
          busy={previewing}
        >
          Preview context
        </Button>
      </form>

      <section aria-labelledby="preview-heading" className="flex min-w-0 flex-col gap-4">
        <h2 id="preview-heading" className="text-base font-semibold">
          What would be sent
        </h2>
        {notice && (
          <p role="alert" className="rounded border border-danger p-2 text-danger">
            {notice}
          </p>
        )}
        {!preview ? (
          <p className="text-ink-muted">
            Preview to see the exact messages, every source with the reason it is included, and the
            token budget. Nothing is sent until you run it.
          </p>
        ) : (
          <PreviewResult preview={preview} />
        )}
        {preview && (
          <div className="flex flex-col gap-2 rounded border border-rule p-3">
            <p className="text-sm">
              Sent to <strong>{preview.model.providerName}</strong> · {preview.model.name} ·{" "}
              {cloud ? <span className="text-danger">cloud — leaves this computer</span> : "local"}
            </p>
            {cloud && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={confirmCloud}
                  onChange={(e) => {
                    setConfirmCloud(e.target.checked);
                  }}
                />
                <span>
                  I agree to send the text above to {preview.model.providerName}, outside this
                  computer.
                </span>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                icon={<Play size={16} aria-hidden />}
                disabled={!canRun}
                busy={starting}
                onClick={() => void doRun()}
              >
                Run
              </Button>
              {active && (
                <Button icon={<Square size={16} aria-hidden />} onClick={() => void stop()}>
                  Stop
                </Button>
              )}
            </div>
            {!preview.ready && (
              <p className="text-sm text-danger">Fix the problems above to run.</p>
            )}
          </div>
        )}
        {runError && (
          <p role="alert" className="text-danger">
            {runError}
          </p>
        )}
        {run && (
          <section
            aria-labelledby="draft-heading"
            className="flex flex-col gap-2 rounded border border-rule p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="draft-heading" className="font-semibold">
                Draft ({run.status})
              </h3>
              <Button
                variant="ghost"
                icon={<Copy size={16} aria-hidden />}
                disabled={!run.output}
                onClick={() => {
                  void navigator.clipboard.writeText(run.output).then(() => {
                    toast.show({ title: "Copied.", tone: "ok" });
                  });
                }}
              >
                Copy
              </Button>
            </div>
            <p className="text-xs text-ink-muted">
              A draft only: it has not been added to your manuscript or Codex.
            </p>
            <div
              aria-live="polite"
              data-testid="draft-output"
              className="text-sm break-words whitespace-pre-wrap"
            >
              {run.output || (active ? "Waiting for the model…" : "")}
            </div>
            {runNotice(run) && (
              <p role="status" className="text-sm text-warn">
                {runNotice(run)}
              </p>
            )}
            {run.errorMessage && (
              <p role="alert" className="text-danger">
                {run.errorMessage}
              </p>
            )}
          </section>
        )}
      </section>
    </div>
  );
}
