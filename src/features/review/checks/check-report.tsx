"use client";

import { Play, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/ui/dialog.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import {
  checkOutcome,
  count,
  leftOutLines,
  leftOutTotal,
  pauseText,
  sceneOutcome,
  progressOf,
  timeLeft,
} from "@/shared/review/check-words.ts";
import type { StoryCheckDetailDto, StoryCheckDto } from "@/shared/schemas/story-checks.ts";

// How far a story check is and what came of it (REV-008, ADR-149): progress, stop, go on, and a
// plain account of every scene, including those the model could not answer for.

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const settings = (check: StoryCheckDto) =>
  [
    check.modelName,
    check.gentle ? "gentle pace" : "full speed",
    check.thinking ? "thinking first" : null,
  ]
    .filter(Boolean)
    .join(" · ");

/** The newest check: running, waiting or done. */
export function CurrentCheck({
  novelId,
  check,
  lost,
  onChanged,
}: {
  novelId: string;
  check: StoryCheckDetailDto;
  lost: boolean;
  onChanged: () => Promise<void>;
}) {
  const running = check.state === "running";
  return (
    <section aria-labelledby="current-check" className="flex flex-col gap-3">
      <div>
        <h2 id="current-check" className="text-heading font-semibold">
          {running ? "Checking" : check.state === "paused" ? "Stopped" : "Last check"}
        </h2>
        <p className="text-control text-ink-muted">
          {when(check.createdAt)} · {settings(check)}
        </p>
      </div>
      {running ? <Progress check={check} lost={lost} /> : null}
      <CheckResult novelId={novelId} check={check} onChanged={onChanged} />
      <SceneResults check={check} />
    </section>
  );
}

function Progress({ check, lost }: { check: StoryCheckDetailDto; lost: boolean }) {
  const { done, total } = progressOf(check);
  const scene = check.scenes.find((s) => s.sceneId === check.now?.sceneId)?.label;
  const doing = lost
    ? "PoiesisCodex isn’t answering. The check goes on by itself when it is back."
    : check.now?.phase === "resting"
      ? `Resting so the graphics card can cool${scene ? `, then on with ${scene}` : ""}`
      : check.now?.phase === "answering"
        ? `The model is reading ${scene ?? "a scene"}`
        : "Preparing the next scene";
  return (
    <div className="flex flex-col gap-1">
      <progress aria-label="Scenes done" className="w-full" max={total} value={done} />
      <p role="status">
        {done.toLocaleString()} of {count(total, "scene")} done
        {check.secondsLeft === null ? "" : `, ${timeLeft(check.secondsLeft)}`}
      </p>
      <p className={`text-control ${lost ? "text-warn" : "text-ink-muted"}`}>{doing}</p>
      <p className="text-control text-ink-muted">
        You can leave this page or keep writing; the check goes on while PoiesisCodex is running.
      </p>
    </div>
  );
}

/** Result, what was left out, and what can be done next. */
function CheckResult({
  novelId,
  check,
  onChanged,
}: {
  novelId: string;
  check: StoryCheckDto;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { waiting, notChecked } = check.counts;
  const running = check.state === "running";
  const left = leftOutLines(check.leftOut);

  const act = async (what: "pause" | "resume") => {
    setBusy(true);
    setProblem(null);
    try {
      await apiFetch<StoryCheckDto>(`/novels/${novelId}/story-checks/${check.id}/${what}`, {
        method: "POST",
        ...(what === "resume" ? { body: { retry: true } } : {}),
      });
    } catch (caught) {
      setProblem(errorMessage(caught));
    }
    await onChanged();
    setBusy(false);
  };

  return (
    <>
      {check.state === "paused" ? (
        <p>
          {pauseText(check)}
          {waiting > 0 ? ` ${count(waiting, "scene")} left to check.` : ""}
        </p>
      ) : null}
      {running || (check.state === "paused" && progressOf(check).done === 0) ? null : (
        <p>{checkOutcome(check)}</p>
      )}
      {left.length > 0 ? (
        <div className="text-control">
          <p>
            {count(leftOutTotal(check.leftOut), "report")} from the model left out of your list:
          </p>
          <ul className="ml-5 list-disc text-ink-muted">
            {left.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {running || waiting + notChecked > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <Button
              icon={<Square size={14} aria-hidden />}
              busy={busy}
              onClick={() => {
                void act("pause");
              }}
            >
              Stop the check
            </Button>
          ) : (
            <Button
              icon={<Play size={16} aria-hidden />}
              busy={busy}
              onClick={() => {
                void act("resume");
              }}
            >
              {waiting === 0
                ? `Try ${count(notChecked, "scene")} again`
                : notChecked === 0
                  ? "Go on"
                  : `Go on, and try ${count(notChecked, "scene")} again`}
            </Button>
          )}
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      ) : null}
    </>
  );
}

function SceneResults({ check }: { check: StoryCheckDetailDto }) {
  return (
    <details>
      <summary className="cursor-pointer text-control">Result of each scene</summary>
      <ul
        aria-label="Result of each scene"
        tabIndex={0}
        className="mt-2 max-h-96 divide-y divide-rule overflow-y-auto border-y border-rule text-control"
      >
        {check.scenes.map((scene) => (
          <li key={scene.sceneId} className="grid gap-x-6 py-1.5 sm:grid-cols-2">
            <span className="min-w-0 break-words">{scene.label || "A scene no longer here"}</span>
            <span className={scene.state === "not_checked" ? "text-warn" : "text-ink-muted"}>
              {sceneOutcome(scene)}
              {scene.detail ? <span className="block">{scene.detail}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function EarlierChecks({
  novelId,
  checks,
  onChanged,
}: {
  novelId: string;
  checks: StoryCheckDto[];
  onChanged: () => Promise<void>;
}) {
  return (
    <section aria-labelledby="earlier-checks" className="flex flex-col gap-2">
      <h2 id="earlier-checks" className="text-heading font-semibold">
        Checks so far
      </h2>
      <ul className="divide-y divide-rule border-y border-rule">
        {checks.map((check) => (
          <EarlierCheck key={check.id} novelId={novelId} check={check} onChanged={onChanged} />
        ))}
      </ul>
    </section>
  );
}

function EarlierCheck({
  novelId,
  check,
  onChanged,
}: {
  novelId: string;
  check: StoryCheckDto;
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<StoryCheckDetailDto | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { state, found } = check;
  const { done, total } = progressOf(check);
  useEffect(() => {
    if (!open) return;
    let live = true;
    apiFetch<StoryCheckDetailDto>(`/novels/${novelId}/story-checks/${check.id}`)
      .then((next) => {
        if (live) setDetail(next);
      })
      .catch((caught: unknown) => {
        if (live) setProblem(errorMessage(caught, "This check could not be loaded."));
      });
    return () => {
      live = false;
    };
  }, [open, novelId, check.id, state, done]);

  const remove = async () => {
    try {
      await apiFetch(`/novels/${novelId}/story-checks/${check.id}`, { method: "DELETE" });
      toast.show({ title: "Check removed. What it found stays in your list.", tone: "ok" });
    } catch (caught) {
      toast.show({ title: errorMessage(caught), tone: "danger" });
    }
    await onChanged();
  };

  return (
    <li className="flex items-start justify-between gap-3 py-2">
      <details
        className="min-w-0 flex-1"
        open={open}
        onToggle={(event) => {
          setOpen(event.currentTarget.open);
        }}
      >
        <summary className="cursor-pointer">
          {when(check.createdAt)}{" "}
          <span className="text-ink-muted">
            {settings(check)} · {done.toLocaleString()} of {count(total, "scene")} ·{" "}
            {state === "running"
              ? "running"
              : state === "paused"
                ? "stopped"
                : `${found.toLocaleString()} listed`}
          </span>
        </summary>
        <div className="mt-2 flex flex-col gap-3 pl-5">
          <CheckResult novelId={novelId} check={check} onChanged={onChanged} />
          {detail ? <SceneResults check={detail} /> : null}
          {problem ? (
            <p role="alert" className="text-danger">
              {problem}
            </p>
          ) : null}
        </div>
      </details>
      {state === "running" ? null : (
        <ConfirmDialog
          title="Remove this check?"
          description="Its date and the result of each scene are removed. The possible contradictions it found stay in your list."
          confirmLabel="Remove check"
          danger
          onConfirm={remove}
          trigger={(ask) => (
            <Button
              variant="ghost"
              aria-label={`Remove the check of ${when(check.createdAt)}`}
              icon={<Trash2 size={14} aria-hidden />}
              onClick={ask}
            >
              Remove
            </Button>
          )}
        />
      )}
    </li>
  );
}
