"use client";

import { Eye, Play } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Segmented } from "@/components/ui/segmented.tsx";
import { ModelPicker } from "@/features/ai/model-picker.tsx";
import { refusalOf } from "@/features/ai/use-ai-setup.ts";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import type { Outline } from "@/shared/review/analyze.ts";
import { REASON_WORDS, count, previewSummary } from "@/shared/review/check-words.ts";
import { writesText, type CollectionDto, type ModelDto } from "@/shared/schemas/ai.ts";
import type {
  CheckPreviewDto,
  CheckRequest,
  CheckScenePreviewDto,
  StoryCheckDto,
} from "@/shared/schemas/story-checks.ts";

// Setting up a story check (REV-008, ADR-149): which scenes, which model on this computer, how
// hard to work, then exactly what would be sent. Nothing reaches a model before Start.

/** Preview rows shown at once: a novel of hundreds of scenes stays quick to open. */
const PREVIEW_ROWS = 50;

export function CheckSetup({
  novelId,
  outline,
  excluded,
  lastModelId,
  onStarted,
}: {
  novelId: string;
  outline: Outline;
  /** Scenes set to never be sent to AI. */
  excluded: ReadonlySet<string>;
  lastModelId: string | null;
  onStarted: () => Promise<void>;
}) {
  const id = useId();
  const [models, setModels] = useState<ModelDto[] | null>(null);
  const [collections, setCollections] = useState<CollectionDto[]>([]);
  const [hasCloud, setHasCloud] = useState(false);
  const [modelId, setModelId] = useState<string | null>(null);
  const [scope, setScope] = useState<"all" | "some">("all");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [thinking, setThinking] = useState(false);
  const [pace, setPace] = useState<"gentle" | "full">("gentle");
  const [preview, setPreview] = useState<{ value: CheckPreviewDto; request: CheckRequest } | null>(
    null,
  );
  const [busy, setBusy] = useState<"preview" | "start" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const previewHeading = useRef<HTMLHeadingElement | null>(null);
  // An answer for choices that have changed since is dropped.
  const asked = useRef(0);

  useEffect(() => {
    let live = true;
    Promise.all([apiFetch<ModelDto[]>("/ai/models"), apiFetch<CollectionDto[]>("/ai/collections")])
      .then(([every, groups]) => {
        if (!live) return;
        const all = every.filter(writesText);
        const local = all.filter((model) => model.location === "local");
        const usable = local.filter((model) => model.usable);
        setModels(local);
        setCollections(groups);
        setHasCloud(local.length < all.length);
        // The model used last time, or the only one there is; otherwise the author chooses.
        setModelId(
          usable.find((model) => model.id === lastModelId)?.id ??
            (usable.length === 1 ? (usable[0]?.id ?? null) : null),
        );
      })
      .catch((caught: unknown) => {
        if (live) setProblem(errorMessage(caught, "The models could not be loaded."));
      });
    return () => {
      live = false;
    };
  }, [lastModelId]);

  // A new preview is read from its heading; it can be longer than the screen.
  const shown = preview?.value.previewHash;
  useEffect(() => {
    if (shown) previewHeading.current?.focus();
  }, [shown]);

  const change = (apply: () => void) => {
    asked.current++;
    setPreview(null);
    setProblem(null);
    setBusy(null);
    apply();
  };

  const request = (): CheckRequest | null => {
    if (!modelId) return null;
    const some = outline.scenes.filter((scene) => chosen.has(scene.id)).map((scene) => scene.id);
    if (scope === "some" && some.length === 0) return null;
    return {
      modelId,
      sceneIds: scope === "all" ? null : some,
      thinking,
      gentle: pace === "gentle",
    };
  };

  const look = async () => {
    const check = request();
    if (!check) {
      setProblem(modelId ? "Choose at least one scene." : "Choose a model.");
      return;
    }
    const turn = ++asked.current;
    setBusy("preview");
    setProblem(null);
    try {
      const value = await apiFetch<CheckPreviewDto>(`/novels/${novelId}/story-checks/preview`, {
        method: "POST",
        body: { check },
      });
      if (turn !== asked.current) return;
      setPreview({ value, request: check });
    } catch (caught) {
      if (turn === asked.current)
        setProblem(errorMessage(caught, "The preview could not be made."));
    } finally {
      if (turn === asked.current) setBusy(null);
    }
  };

  const start = async () => {
    if (!preview) return;
    setBusy("start");
    setProblem(null);
    try {
      await apiFetch<StoryCheckDto>(`/novels/${novelId}/story-checks`, {
        method: "POST",
        body: { check: preview.request, previewHash: preview.value.previewHash },
      });
      await onStarted();
    } catch (caught) {
      const refusal = refusalOf(caught) as { reason?: string; preview?: CheckPreviewDto } | null;
      if (refusal?.reason === "context_changed" && refusal.preview) {
        setPreview({ value: refusal.preview, request: preview.request });
        setProblem("The story changed since the preview. Look at the new one below, then start.");
      } else {
        setProblem(errorMessage(caught, "The check could not be started."));
      }
    } finally {
      setBusy(null);
    }
  };

  if (models?.length === 0) {
    return (
      <p className="max-w-prose">
        {hasCloud
          ? "Story checks need a model on this computer. A check sends much of the book, so cloud models can’t be used."
          : "Story checks need a model on this computer, for example one from Ollama."}{" "}
        <Link className="underline underline-offset-2" href="/settings">
          Set up a model in Settings
        </Link>
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="grid items-start gap-x-8 gap-y-4 md:grid-cols-2">
        <div className="flex flex-col gap-1">
          <ModelPicker
            models={models ?? []}
            collections={collections}
            value={modelId}
            onChange={(next) => {
              change(() => {
                setModelId(next);
              });
            }}
          />
          {hasCloud ? (
            <p className="text-xs text-ink-muted">
              Only models on this computer: a check sends much of the book.
            </p>
          ) : null}
          <label className="mt-2 flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={thinking}
              aria-describedby={`${id}-thinking`}
              onChange={(event) => {
                const next = event.target.checked;
                change(() => {
                  setThinking(next);
                });
              }}
            />
            <span>Let the model think first</span>
          </label>
          <p id={`${id}-thinking`} className="text-xs text-ink-muted">
            Slower, and some models then run out of room before they answer.
          </p>
        </div>
        <div className="flex flex-col items-start gap-4">
          <Segmented
            legend="Scenes to check"
            name={`${id}-scope`}
            value={scope}
            options={[
              { value: "all", label: "Whole novel" },
              { value: "some", label: "Choose scenes" },
            ]}
            onChange={(next) => {
              change(() => {
                setScope(next);
              });
            }}
          />
          <div className="flex flex-col items-start gap-1">
            <Segmented
              legend="Pace"
              name={`${id}-pace`}
              value={pace}
              options={[
                { value: "gentle", label: "Gentle" },
                { value: "full", label: "Full speed" },
              ]}
              onChange={(next) => {
                change(() => {
                  setPace(next);
                });
              }}
            />
            <p className="text-xs text-ink-muted">
              {pace === "gentle"
                ? "Rests after each answer for as long as the answer took, so the graphics card can cool."
                : "No rests. The graphics card stays busy and hot until the check ends."}
            </p>
          </div>
        </div>
      </div>
      {scope === "some" ? (
        <ScenePicker
          outline={outline}
          excluded={excluded}
          chosen={chosen}
          onChange={(next) => {
            change(() => {
              setChosen(next);
            });
          }}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant={preview ? "secondary" : "primary"}
          icon={<Eye size={16} aria-hidden />}
          busy={busy === "preview"}
          disabled={models === null}
          onClick={() => {
            void look();
          }}
        >
          {preview ? "Preview again" : "Preview the check"}
        </Button>
        {preview ? null : (
          <span className="text-control text-ink-muted">Nothing is sent to the model yet.</span>
        )}
      </div>
      {problem ? (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      ) : null}
      {preview ? (
        <section
          aria-labelledby={`${id}-preview`}
          className="flex flex-col gap-3 border-t border-rule pt-4"
        >
          <h3
            id={`${id}-preview`}
            ref={previewHeading}
            tabIndex={-1}
            className="text-base font-semibold outline-none"
          >
            What will be sent
          </h3>
          <p>{previewSummary(preview.value)}</p>
          {preview.value.byMeaning ? (
            <p className="text-ink-muted">
              Earlier passages are found by the names in them and by their meaning.
            </p>
          ) : null}
          {preview.value.issues.map((issue) => (
            <p key={issue.code} className={issue.blocking ? "text-danger" : "text-ink-muted"}>
              {issue.message}
            </p>
          ))}
          {preview.value.ready ? (
            <>
              <p className="max-w-prose text-control text-ink-muted">
                The model runs once for each request, and a long check can keep the graphics card
                working for hours. If this computer gets hot, check a few chapters at a time. You
                can stop whenever you like and go on later.
              </p>
              <div>
                <Button
                  variant="primary"
                  icon={<Play size={16} aria-hidden />}
                  busy={busy === "start"}
                  onClick={() => {
                    void start();
                  }}
                >
                  Start the check
                </Button>
              </div>
            </>
          ) : null}
          <PreviewScenes
            key={preview.value.previewHash}
            novelId={novelId}
            preview={preview.value}
            request={preview.request}
          />
        </section>
      ) : null}
    </div>
  );
}

function ScenePicker({
  outline,
  excluded,
  chosen,
  onChange,
}: {
  outline: Outline;
  excluded: ReadonlySet<string>;
  chosen: ReadonlySet<string>;
  onChange: (chosen: ReadonlySet<string>) => void;
}) {
  const chapters = useMemo(() => {
    const act = new Map(outline.acts.map((item) => [item.id, item.name]));
    return outline.chapters.map((chapter) => ({
      ...chapter,
      act: act.get(chapter.actId) ?? "",
      list: outline.scenes
        .filter((scene) => scene.chapterId === chapter.id)
        .map((scene) => ({
          id: scene.id,
          name: scene.name,
          why: excluded.has(scene.id)
            ? REASON_WORDS.excluded
            : scene.words === 0
              ? REASON_WORDS.empty
              : null,
        })),
    }));
  }, [outline, excluded]);
  const set = (ids: string[], on: boolean) => {
    const next = new Set(chosen);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    onChange(next);
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-medium">Chapters and scenes</legend>
      <p role="status" className="text-control text-ink-muted">
        {count(chosen.size, "scene")} chosen
      </p>
      <ul className="max-h-96 divide-y divide-rule overflow-y-auto border-y border-rule">
        {chapters.map((chapter) => {
          const ids = chapter.list.filter((scene) => scene.why === null).map((scene) => scene.id);
          const on = ids.filter((id) => chosen.has(id)).length;
          return (
            <li key={chapter.id} className="py-2 pr-2">
              <label className="flex items-start gap-2 font-medium">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  disabled={ids.length === 0}
                  checked={ids.length > 0 && on === ids.length}
                  ref={(box) => {
                    if (box) box.indeterminate = on > 0 && on < ids.length;
                  }}
                  onChange={(event) => {
                    set(ids, event.target.checked);
                  }}
                />
                <span className="min-w-0 break-words">
                  {chapter.name}
                  <span className="font-normal text-ink-muted"> · {chapter.act}</span>
                </span>
              </label>
              <ul className="mt-1 ml-6 grid gap-x-6 gap-y-1 text-control sm:grid-cols-2">
                {chapter.list.map((scene) => (
                  <li key={scene.id}>
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        disabled={scene.why !== null}
                        checked={chosen.has(scene.id)}
                        onChange={(event) => {
                          set([scene.id], event.target.checked);
                        }}
                      />
                      <span className="min-w-0 break-words">
                        {scene.name}
                        {scene.why ? <span className="text-ink-muted"> ({scene.why})</span> : null}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

function PreviewScenes({
  novelId,
  preview,
  request,
}: {
  novelId: string;
  preview: CheckPreviewDto;
  request: CheckRequest;
}) {
  const [shown, setShown] = useState(PREVIEW_ROWS);
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label="Scenes in this check" className="divide-y divide-rule border-y border-rule">
        {preview.scenes.slice(0, shown).map((scene) => (
          <li key={scene.sceneId} className="py-2">
            {scene.skipped ? (
              <p>
                {scene.label}{" "}
                <span className="text-ink-muted">Skipped: {REASON_WORDS[scene.skipped]}</span>
              </p>
            ) : (
              <PreviewScene novelId={novelId} scene={scene} request={request} />
            )}
          </li>
        ))}
      </ul>
      {preview.scenes.length > shown ? (
        <div>
          <Button
            onClick={() => {
              setShown(shown + PREVIEW_ROWS);
            }}
          >
            Show more scenes ({(preview.scenes.length - shown).toLocaleString()} left)
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function PreviewScene({
  novelId,
  scene,
  request,
}: {
  novelId: string;
  scene: CheckScenePreviewDto;
  request: CheckRequest;
}) {
  const [texts, setTexts] = useState<CheckScenePreviewDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sources = new Set(scene.requests.flatMap((r) => r.sources.map((s) => `${s.kind}:${s.id}`)));
  const tokens = scene.requests.reduce((sum, r) => sum + r.estimate, 0);

  const read = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const one = await apiFetch<CheckPreviewDto>(`/novels/${novelId}/story-checks/preview`, {
        method: "POST",
        body: { check: { ...request, sceneIds: [scene.sceneId] }, texts: true },
      });
      setTexts(one.scenes[0] ?? null);
    } catch (caught) {
      setProblem(errorMessage(caught, "The text could not be loaded."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details>
      <summary className="cursor-pointer">
        {scene.label}{" "}
        <span className="text-ink-muted">
          {count(scene.requests.length, "request")}, compared with {count(sources.size, "source")},
          about {tokens.toLocaleString()} tokens
        </span>
      </summary>
      <div className="mt-2 flex flex-col gap-3 pl-5 text-control">
        {scene.requests.map((one, i) => (
          <div key={i}>
            <p className="font-medium">
              {scene.requests.length > 1 ? `Request ${String(i + 1)}: the` : "The"} scene is
              compared with
            </p>
            <ul className="mt-1 flex flex-col gap-0.5">
              {one.sources.map((source) => (
                <li key={source.mark}>
                  <span className="text-ink-muted">
                    {source.kind === "entry" ? "Codex:" : "Earlier scene:"}
                  </span>{" "}
                  {source.label}{" "}
                  <span className="text-ink-muted">({count(source.chars, "character")})</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {scene.left.entries + scene.left.passages > 0 ? (
          <p className="text-ink-muted">
            No room for{" "}
            {[
              scene.left.entries > 0 && count(scene.left.entries, "Codex entry", "Codex entries"),
              scene.left.passages > 0 && count(scene.left.passages, "earlier passage"),
            ]
              .filter(Boolean)
              .join(" and ")}
            , so they are not compared.
          </p>
        ) : null}
        {texts ? (
          texts.requests.map((one, i) =>
            one.messages?.map((message, m) => (
              <div key={`${String(i)}-${String(m)}`}>
                <p className="font-medium">
                  {message.role === "system" ? "Instructions" : "Text"}
                  {texts.requests.length > 1 ? ` of request ${String(i + 1)}` : ""}
                </p>
                <pre
                  tabIndex={0}
                  aria-label={message.role === "system" ? "Instructions sent" : "Text sent"}
                  className="mt-1 max-h-96 overflow-auto rounded-[var(--radius-control)] bg-sunken p-3 font-mono text-control break-words whitespace-pre-wrap"
                >
                  {message.content}
                </pre>
              </div>
            )),
          )
        ) : (
          <div>
            <Button
              busy={busy}
              aria-label={`Show the exact text: ${scene.label}`}
              onClick={() => {
                void read();
              }}
            >
              Show the exact text
            </Button>
          </div>
        )}
        {problem ? (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        ) : null}
      </div>
    </details>
  );
}
