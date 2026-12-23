"use client";

import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import {
  PURGE_KIND_LABEL,
  type PurgeLine,
  type PurgePreviewDto,
  type PurgeResultDto,
  type PurgeTarget,
} from "@/shared/schemas/purge.ts";

// Permanent deletion of one archived act, chapter or scene, or one entry or snippet in the
// trash (ADR-115): what goes and what is cleared, then an explicit confirmation.

function Lines({ title, lines }: { title: string; lines: PurgeLine[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-control font-semibold">{title}</h3>
      <ul aria-label={title} className="flex flex-col gap-0.5 text-control">
        {lines.map((item) => (
          <li key={item.key + item.label} className="flex justify-between gap-3">
            <span>{item.label}</span>
            <span className="tabular-nums">{item.count.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PurgeDialog({
  target,
  onClose,
  onDeleted,
}: {
  target: PurgeTarget | null;
  onClose: () => void;
  onDeleted: (result: PurgeResultDto) => void | Promise<void>;
}) {
  const toast = useToast();
  const [preview, setPreview] = useState<PurgePreviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    if (!target) return;
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch of the preview
    setPreview(null);
    setError(null);
    setUnderstood(false);
    const query = new URLSearchParams({ kind: target.kind, id: target.id });
    apiFetch<PurgePreviewDto>(`/purge/preview?${query.toString()}`)
      .then((value) => {
        if (active) setPreview(value);
      })
      .catch((caught: unknown) => {
        if (active) setError(errorMessage(caught, "What would be deleted couldn't be worked out."));
      });
    return () => {
      active = false;
    };
  }, [target, reloads]);

  const noun = target ? PURGE_KIND_LABEL[target.kind] : "item";

  const remove = async () => {
    if (!target || !preview) return;
    setBusy(true);
    try {
      const result = await apiFetch<PurgeResultDto>("/purge", {
        method: "POST",
        body: { ...target, expectedVersion: preview.version, confirm: true },
      });
      toast.show({ title: "Deleted permanently", description: preview.name, tone: "ok" });
      await onDeleted(result);
      onClose();
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 409) {
        toast.show({
          title: "Something changed",
          description: "What would be deleted is shown again. Nothing was deleted.",
          tone: "danger",
        });
        setReloads((count) => count + 1);
      } else {
        toast.show({
          title: "Couldn't delete",
          description: errorMessage(caught),
          tone: "danger",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Delete this ${noun} permanently?`}
      description="This can't be undone. It isn't kept in any revision, and backups made before now still have it."
      wide
    >
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : !preview ? (
        <p role="status" className="text-ink-muted">
          Working out what goes with it…
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <p>
            <span className="font-semibold">{preview.name}</span>
          </p>
          <Lines title="Deleted with it" lines={preview.goes} />
          <Lines title="Links cleared elsewhere" lines={preview.clears} />
          {preview.goes.length === 0 && preview.clears.length === 0 ? (
            <p className="text-control text-ink-muted">Nothing else goes with it.</p>
          ) : null}
          {preview.blocked.length > 0 ? (
            <div role="alert" className="flex flex-col gap-1 rounded border border-danger p-3">
              <p className="font-semibold">It can&apos;t be deleted yet</p>
              <p className="text-control">
                These Codex changes are placed at a scene being deleted. Move or remove them in the
                Codex first:
              </p>
              <ul className="list-disc pl-5 text-control">
                {preview.blocked.map((item) => (
                  <li key={`${item.entry}:${item.scene}`}>
                    {item.entry} — at “{item.scene}”
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={understood}
                onChange={(event) => {
                  setUnderstood(event.target.checked);
                }}
              />
              <span>I understand this {noun} and everything listed are gone for good.</span>
            </label>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {preview.blocked.length === 0 ? (
              <Button
                variant="danger"
                icon={<Trash2 size={16} aria-hidden />}
                disabled={!understood}
                busy={busy}
                onClick={() => void remove()}
              >
                Delete permanently
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </Dialog>
  );
}
