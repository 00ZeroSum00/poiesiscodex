"use client";

import { Copy, Eye, RotateCcw, Sparkles, Square, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { PreviewResult } from "@/features/ai/context-result.tsx";
import { ModelPicker } from "@/features/ai/model-picker.tsx";
import { PersonaField, usePersonaChoice } from "@/features/ai/persona-picker.tsx";
import { promptOptions, useAiSetup, usePreviewRun } from "@/features/ai/use-ai-setup.ts";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { ExtractDialog } from "@/features/chat/extract-dialog.tsx";
import { useCodex } from "@/features/codex/codex-context.tsx";
import { runNotice } from "@/shared/text/run-notice.ts";
import type { RunDto, RunOutcomeDto } from "@/shared/schemas/ai.ts";
import type { ContextRequest } from "@/shared/schemas/context.ts";
import { proposeNames } from "@/shared/text/name-proposals.ts";

// AI drafts in the editor (AIW-001…009, ADR-097). The dialog previews the context, runs the
// model, shows the draft as it streams and offers the target's actions. Nothing reaches the
// manuscript until the author chooses an action; closing keeps the draft for later.

export type RewriteMode = "expand" | "shorten" | "rephrase" | "custom";

export type DraftTarget =
  | { task: "beat"; beatId: string }
  | { task: "rewrite"; mode: RewriteMode; selection: string; occurrence: number }
  | { task: "summary"; current: string }
  /** A draft found after a reload whose exact place is no longer known. */
  | { task: "recovered"; kind: "beat" | "selection" | "summary"; beatId: string | null };

export type ApplyKind = "insert" | "replace" | "summary" | "cursor";

/** What applying returned: done, or a reason (with the current text when it changed). */
export type ApplyResult = { ok: true } | { ok: false; message: string; current?: string };

const MODE_LABEL: Record<RewriteMode, string> = {
  expand: "Expand",
  shorten: "Shorten",
  rephrase: "Rephrase",
  custom: "Rewrite as instructed",
};

const OUTCOME: Record<ApplyKind, RunOutcomeDto> = {
  insert: "inserted",
  replace: "replaced",
  summary: "accepted",
  cursor: "inserted",
};

function titleOf(target: DraftTarget): string {
  switch (target.task) {
    case "beat":
      return "Write this beat with AI";
    case "rewrite":
      return `${MODE_LABEL[target.mode]} with AI`;
    case "summary":
      return "Draft a summary with AI";
    case "recovered":
      return "AI draft waiting";
  }
}

function actionsOf(target: DraftTarget): { kind: ApplyKind; label: string }[] {
  switch (target.task) {
    case "beat":
      return [
        { kind: "insert", label: "Insert after beat" },
        { kind: "replace", label: "Replace beat" },
      ];
    case "rewrite":
      return [
        { kind: "replace", label: "Replace selection" },
        { kind: "insert", label: "Insert below" },
      ];
    case "summary":
      return [{ kind: "summary", label: "Replace summary" }];
    case "recovered":
      return target.kind === "summary"
        ? [{ kind: "summary", label: "Replace summary" }]
        : target.kind === "beat" && target.beatId
          ? [
              { kind: "insert", label: "Insert after beat" },
              { kind: "cursor", label: "Insert at cursor" },
            ]
          : [{ kind: "cursor", label: "Insert at cursor" }];
  }
}

export function AiDraftDialog({
  novelId,
  sceneId,
  target,
  runId,
  onClose,
  prepare,
  apply,
}: {
  novelId: string;
  sceneId: string;
  /** Null closes the dialog. */
  target: DraftTarget | null;
  /** Review an existing draft instead of starting a new one. */
  runId?: string | null;
  onClose: () => void;
  /** Saves the scene; returns the saved content version, or null if it couldn't be saved. */
  prepare: () => Promise<number | null>;
  apply: (kind: ApplyKind, text: string, target: DraftTarget) => Promise<ApplyResult>;
}) {
  const toast = useToast();
  const codex = useCodex();
  const [proposing, setProposing] = useState<string | null>(null);
  const open = target !== null;
  const ai = useAiSetup(novelId, open);
  const flow = usePreviewRun(novelId);
  const { runner } = flow;
  const run = runner.run;
  const [promptId, setPromptId] = useState("");
  const [instruction, setInstruction] = useState("");
  const [changed, setChanged] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const task = target === null || target.task === "recovered" ? null : target.task;
  const options = promptOptions(ai.setup, task ?? "beat");
  const builtinFor = target?.task === "rewrite" ? `builtin:rewrite-${target.mode}` : null;
  const persona = usePersonaChoice({
    action: task ? `write-${task}` : null,
    personas: ai.setup?.personas ?? [],
    models: ai.setup?.models ?? [],
    modelId: ai.modelId,
    setModelId: ai.setModelId,
  });

  const body = useCallback(
    (baseContentVersion: number): ContextRequest | null => {
      if (!target || !ai.modelId) return null;
      const common = {
        sceneId,
        modelId: ai.modelId,
        baseContentVersion,
        promptId: promptId || builtinFor,
        personaId: persona.personaId || null,
      };
      switch (target.task) {
        case "beat":
          return { ...common, task: "beat", beatId: target.beatId };
        case "rewrite":
          return {
            ...common,
            task: "rewrite",
            selection: target.selection,
            occurrence: target.occurrence,
            request: target.mode === "custom" ? instruction : "",
          };
        case "summary":
          return { ...common, task: "summary" };
        case "recovered":
          return null;
      }
    },
    [target, ai.modelId, sceneId, promptId, builtinFor, persona.personaId, instruction],
  );

  const doPreview = useCallback(async () => {
    const version = await prepare();
    if (version === null) {
      flow.setProblem("The scene couldn't be saved, so nothing was sent. Try again in a moment.");
      return;
    }
    const request = body(version);
    if (request) await flow.doPreview(request);
  }, [prepare, body, flow]);

  // Open: review the given draft, or preview at once (a preview sends nothing).
  useEffect(() => {
    if (!open) {
      started.current = false;
      return;
    }
    if (started.current) return;
    if (runId) {
      started.current = true;
      runner.follow(runId);
      return;
    }
    if (!ai.setup || !ai.modelId) return;
    if (target.task === "rewrite" && target.mode === "custom") return; // needs an instruction
    started.current = true;
    void doPreview();
  }, [open, runId, ai.setup, ai.modelId, target, runner, doPreview]);

  const reset = () => {
    flow.reset();
    setChanged(null);
    setPromptId("");
    setInstruction("");
    persona.reset();
    started.current = false;
  };

  const close = () => {
    reset();
    onClose();
  };

  const outcome = async (id: string, value: RunOutcomeDto) => {
    await apiFetch<RunDto>(`/ai/runs/${id}/outcome`, { method: "POST", body: { outcome: value } });
  };

  const dismiss = async () => {
    if (run) {
      try {
        await outcome(run.id, "dismissed");
      } catch {
        // Dismissing is bookkeeping only; the text was never applied.
      }
    }
    close();
  };

  const tryAgain = async () => {
    if (run) await outcome(run.id, "dismissed").catch(() => undefined);
    setChanged(null);
    flow.reset();
    await doPreview();
  };

  const doApply = async (kind: ApplyKind) => {
    if (!run || !target) return;
    setBusy(true);
    setChanged(null);
    try {
      const result = await apply(kind, run.output, target);
      if (!result.ok) {
        flow.setProblem(result.message);
        if (result.current !== undefined) setChanged(result.current);
        return;
      }
      await outcome(run.id, OUTCOME[kind]).catch(() => undefined);
      toast.show(
        kind === "summary"
          ? { title: "Summary replaced", tone: "ok" }
          : {
              title: "AI text added",
              description:
                "A checkpoint of the scene before it was saved first. Undo works as usual.",
              tone: "ok",
            },
      );
      close();
    } catch (caught) {
      flow.setProblem(errorMessage(caught, "The draft couldn't be applied."));
    } finally {
      setBusy(false);
    }
  };

  if (!target) return null;
  const finished = run !== null && !runner.active;
  // A failed run's partial text can be copied, not applied; a stopped one can (the author chose).
  const usable = finished && run.status !== "failed" && run.output.trim().length > 0;
  const preview = flow.preview;

  // Entry proposals (AIW-007): new names in a usable draft, reviewed before anything is created.
  const proposals = usable && codex.rules ? proposeNames(run.output, codex.rules.rules) : [];

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={titleOf(target)}
        description={
          target.task === "recovered"
            ? "A draft you haven't decided about yet. Nothing has been added to your scene."
            : "Nothing is added to your scene until you choose what to do with the draft."
        }
        wide
      >
        <div className="flex flex-col gap-3 text-sm">
          {ai.error && (
            <p role="alert" className="text-danger">
              {ai.error}
            </p>
          )}
          {task && ai.setup && (
            <div className="grid gap-3 sm:grid-cols-2">
              {ai.setup.models.length === 0 ? (
                <p className="text-ink-muted sm:col-span-2">
                  No AI models yet. Add one in Settings → AI.
                </p>
              ) : (
                <ModelPicker
                  models={ai.setup.models}
                  collections={ai.setup.collections}
                  value={ai.modelId}
                  onChange={(id) => {
                    ai.setModelId(id);
                    flow.reset();
                  }}
                />
              )}
              <SelectField
                label="Prompt"
                value={promptId || builtinFor || ""}
                onChange={(e) => {
                  setPromptId(e.target.value);
                  flow.reset();
                }}
                options={[
                  ...(builtinFor ? [] : [{ value: "", label: `Default — ${options.defaultName}` }]),
                  ...options.choices.map((p) => ({
                    value: p.id,
                    label: `${p.name}${p.builtIn ? " (built in)" : ` (${p.scopeLabel})`}`,
                  })),
                ]}
              />
              <div className="sm:col-span-2">
                <PersonaField
                  personas={ai.setup.personas}
                  value={persona.personaId}
                  notice={persona.notice}
                  onChange={(id) => {
                    persona.choose(id);
                    flow.reset();
                  }}
                />
              </div>
            </div>
          )}
          {target.task === "rewrite" && target.mode === "custom" && (
            <TextAreaField
              label="How should it be rewritten?"
              rows={2}
              maxLength={8000}
              value={instruction}
              onChange={(e) => {
                setInstruction(e.target.value);
                flow.reset();
              }}
            />
          )}
          {target.task === "summary" && target.current.trim() && (
            <details className="rounded border border-rule p-2">
              <summary className="cursor-pointer">Current summary</summary>
              <p className="mt-1 whitespace-pre-wrap text-ink-muted">{target.current}</p>
            </details>
          )}

          {task && !run && (
            <div className="flex flex-col gap-2">
              {preview ? (
                <>
                  <ContextSummary preview={preview} />
                  <details className="rounded border border-rule p-2">
                    <summary className="cursor-pointer">Show exactly what will be sent</summary>
                    <div className="mt-2">
                      <PreviewResult preview={preview} />
                    </div>
                  </details>
                  {flow.cloud && (
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={flow.confirmCloud}
                        onChange={(e) => {
                          flow.setConfirmCloud(e.target.checked);
                        }}
                      />
                      <span>
                        I agree to send this text to {preview.model.providerName}, outside this
                        computer.
                      </span>
                    </label>
                  )}
                </>
              ) : (
                <p className="text-ink-muted">
                  {flow.previewing ? "Preparing the preview…" : "Preview what will be sent first."}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  icon={<Eye size={16} aria-hidden />}
                  busy={flow.previewing}
                  disabled={!ai.modelId}
                  onClick={() => void doPreview()}
                >
                  {preview ? "Preview again" : "Preview"}
                </Button>
                <Button
                  variant="primary"
                  icon={<Sparkles size={16} aria-hidden />}
                  disabled={!flow.canRun}
                  busy={flow.starting}
                  onClick={() => void flow.doRun()}
                >
                  Generate
                </Button>
              </div>
            </div>
          )}

          {flow.problem && (
            <p role="alert" className="rounded border border-danger p-2 text-danger">
              {flow.problem}
            </p>
          )}
          {changed !== null && (
            <div className="rounded border border-rule p-2">
              <p className="font-medium">The selected text is now:</p>
              <p className="mt-1 whitespace-pre-wrap text-ink-muted">{changed || "(removed)"}</p>
              <p className="mt-1 text-xs text-ink-muted">
                Copy the draft and place it yourself, or close and select the text again.
              </p>
            </div>
          )}
          {runner.error && (
            <p role="alert" className="text-danger">
              {runner.error}
            </p>
          )}

          {run && (
            <section aria-label="AI draft" className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">
                  Draft{" "}
                  <span className="font-normal text-ink-muted">
                    ({run.modelName} · {run.status === "running" ? "writing…" : run.status})
                  </span>
                </h3>
                {runner.active && (
                  <Button
                    icon={<Square size={16} aria-hidden />}
                    onClick={() => void runner.stop()}
                  >
                    Stop
                  </Button>
                )}
              </div>
              <div
                aria-live="polite"
                data-testid="ai-draft-output"
                className="max-h-80 overflow-y-auto rounded border border-rule bg-sunken p-3 font-serif break-words whitespace-pre-wrap"
              >
                {run.output || (runner.active ? "Waiting for the model…" : "No text.")}
              </div>
              {run.errorMessage && (
                <p role="alert" className="text-danger">
                  {run.errorMessage} Your scene is unchanged.
                </p>
              )}
              {finished && runNotice(run) && (
                <p role="status" className="text-warn">
                  {runNotice(run)}
                </p>
              )}
              {finished && (
                <div className="flex flex-wrap gap-2">
                  {actionsOf(target).map((action, index) => (
                    <Button
                      key={action.kind}
                      variant={index === 0 ? "primary" : "secondary"}
                      disabled={!usable}
                      busy={busy}
                      onClick={() => void doApply(action.kind)}
                    >
                      {action.label}
                    </Button>
                  ))}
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
                  {task && (
                    <Button
                      variant="ghost"
                      icon={<RotateCcw size={16} aria-hidden />}
                      onClick={() => void tryAgain()}
                    >
                      Try again
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    icon={<X size={16} aria-hidden />}
                    onClick={() => void dismiss()}
                  >
                    Dismiss
                  </Button>
                </div>
              )}
              {proposals.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>
                    Names not in the Codex: {proposals.map((item) => item.name).join(", ")}.
                  </span>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setProposing(
                        proposals.map((item) => `- ${item.name}: ${item.sentence}`).join("\n"),
                      );
                    }}
                  >
                    Add to Codex…
                  </Button>
                </div>
              )}
              <p className="text-xs text-ink-muted">
                Closing keeps this draft; it is offered again when you come back to the scene.
              </p>
            </section>
          )}
        </div>
      </Dialog>
      <ExtractDialog
        novelId={novelId}
        source={proposing === null ? null : { kind: "pasted" }}
        {...(proposing === null ? {} : { text: proposing })}
        onClose={() => {
          setProposing(null);
        }}
      />
    </>
  );
}

function ContextSummary({
  preview,
}: {
  preview: NonNullable<ReturnType<typeof usePreviewRun>["preview"]>;
}) {
  const blocking = preview.issues.filter((i) => i.blocking);
  const notes = preview.issues.filter((i) => !i.blocking);
  const sent = preview.manifest.filter((m) => m.status === "included" || m.status === "truncated");
  const b = preview.budget;
  return (
    <div className="flex flex-col gap-1">
      {blocking.map((issue) => (
        <p key={issue.message} role="alert" className="text-danger">
          {issue.message}
        </p>
      ))}
      <p>
        {sent.length} sources · about {b.estimate.toLocaleString()} of{" "}
        {(b.contextToUse - b.reservedOutput).toLocaleString()} tokens · {preview.model.name} (
        {preview.model.location === "cloud" ? "cloud" : "local"}) · {preview.prompt.name}
        {preview.persona && ` · ${preview.persona.name}`}
      </p>
      {notes.length > 0 && (
        <ul className="text-xs text-ink-muted">
          {notes.map((issue) => (
            <li key={issue.message}>{issue.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
