"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import type { Outcome } from "@/features/plan/use-structure.ts";
import {
  SCENE_DETAIL_LABEL,
  type SceneDetailChangeDto,
  type SceneDetailField,
  type SceneDetailHistoryDto,
  type SceneDto,
} from "@/shared/schemas/structure.ts";

// Scene details history (ADR-114, PLN-015): every change to a scene's title, summary,
// status, point of view, labels and AI exclusion, newest first; any change can be undone,
// which is itself recorded.

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function shown(value: string): string {
  return value === "" ? "(empty)" : value;
}

function ChangeItem({
  change,
  readOnly,
  busy,
  onUndo,
}: {
  change: SceneDetailChangeDto;
  readOnly: boolean;
  busy: boolean;
  onUndo: () => void;
}) {
  const fields = change.changes.map((item) => SCENE_DETAIL_LABEL[item.field]).join(", ");
  return (
    <li className="flex flex-col gap-2 border-b border-rule py-3 last:border-b-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">
          {change.reason === "restored" ? "Undone: " : ""}
          {fields}
        </span>
        <time className="text-xs text-ink-muted" dateTime={change.createdAt}>
          {when.format(new Date(change.createdAt))}
        </time>
      </div>
      <dl className="flex flex-col gap-1 text-control">
        {change.changes.map((item) => (
          <div key={item.field} className="grid gap-x-2 sm:grid-cols-[8rem_1fr]">
            <dt className="text-ink-muted">{SCENE_DETAIL_LABEL[item.field]}</dt>
            <dd className="min-w-0 break-words">
              <span className="sr-only">Before: </span>
              <del className="text-ink-muted">{shown(item.from)}</del>
              <span aria-hidden> → </span>
              <span className="sr-only">, after: </span>
              <ins className="no-underline">{shown(item.to)}</ins>
            </dd>
          </div>
        ))}
      </dl>
      {readOnly ? null : (
        <Button variant="ghost" className="self-start" disabled={busy} onClick={onUndo}>
          Undo this change
        </Button>
      )}
    </li>
  );
}

export function SceneDetailHistory({
  open,
  onOpenChange,
  scene,
  readOnly,
  onUndo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scene: SceneDto;
  readOnly: boolean;
  onUndo: (changeId: string) => Promise<Outcome & { skipped?: SceneDetailField[] }>;
}) {
  const toast = useToast();
  const [history, setHistory] = useState<SceneDetailHistoryDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch of the list
    setError(null);
    apiFetch<SceneDetailHistoryDto>(`/scenes/${scene.id}/details-history`)
      .then((value) => {
        if (active) setHistory(value);
      })
      .catch((caught: unknown) => {
        if (active) setError(errorMessage(caught, "The history couldn't be loaded."));
      });
    return () => {
      active = false;
    };
  }, [open, scene.id, scene.version, reloads]);

  const undo = async (change: SceneDetailChangeDto) => {
    setBusy(true);
    const result = await onUndo(change.id);
    setBusy(false);
    if (result.ok) {
      const skipped = result.skipped ?? [];
      toast.show({
        title: "Change undone",
        description:
          skipped.length > 0
            ? `Left as they are, because what they pointed to is gone: ${skipped
                .map((field) => SCENE_DETAIL_LABEL[field])
                .join(", ")}.`
            : "The details are back as they were before it. The undo is in the history too.",
      });
      setReloads((count) => count + 1);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Details history"
      description="Changes to this scene's title, summary, status, point of view, labels and AI setting. The text has its own revision history."
      wide
    >
      {error ? (
        <div role="alert" className="flex flex-col gap-2">
          <p>{error}</p>
          <Button
            variant="ghost"
            className="self-start"
            onClick={() => {
              setReloads((count) => count + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : !history ? (
        <p role="status" className="text-ink-muted">
          Loading…
        </p>
      ) : (
        <>
          {history.changes.length === 0 ? (
            <p className="text-ink-muted">No changes to the details yet.</p>
          ) : (
            <ol aria-label="Changes, newest first" className="flex flex-col">
              {history.changes.map((change) => (
                <ChangeItem
                  key={change.id}
                  change={change}
                  readOnly={readOnly}
                  busy={busy}
                  onUndo={() => {
                    void undo(change);
                  }}
                />
              ))}
            </ol>
          )}
          <p className="mt-3 text-xs text-ink-muted">
            Scene created {when.format(new Date(history.createdAt))}.
          </p>
        </>
      )}
    </Dialog>
  );
}
