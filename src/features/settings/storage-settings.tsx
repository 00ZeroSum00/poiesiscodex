"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { StorageMeter, useStorageUsage } from "@/features/assets/asset-library.tsx";
import type { StorageUsageDto } from "@/shared/schemas/assets.ts";
import { formatBytes } from "@/shared/text/bytes.ts";

// Settings → Storage (ADR-124): what the stored files use against the workspace's limit.
// Library images (and, later, research files) are refused past the limit; covers, Codex
// pictures and imported originals count but are never refused. Owner only to change it.

const KIND_LABEL: Record<string, string> = {
  library_image: "Library images and maps",
  research_source: "Research documents",
  cover: "Covers",
  codex_thumbnail: "Codex pictures",
  import_source: "Imported files",
};

const GB = 1024 ** 3;

export function StorageSettings({ canManage }: { canManage: boolean }) {
  const toast = useToast();
  const { usage, reload } = useStorageUsage();
  const [limit, setLimit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = limit ?? (usage ? String(Math.round(usage.quotaBytes / GB)) : "");

  const save = async () => {
    if (!usage) return;
    const quotaGb = Number(shown);
    if (!Number.isInteger(quotaGb) || quotaGb < 1 || quotaGb > 1000) {
      toast.show({ title: "Use a whole number of GB from 1 to 1000.", tone: "danger" });
      return;
    }
    setBusy(true);
    try {
      await apiFetch<StorageUsageDto>("/library-assets/storage", {
        method: "PUT",
        body: { quotaGb, expectedVersion: usage.version },
      });
      toast.show({ title: "Storage limit saved", tone: "ok" });
      setLimit(null);
    } catch (caught) {
      toast.show({ title: errorMessage(caught, "The limit couldn't be saved."), tone: "danger" });
    } finally {
      setBusy(false);
      await reload();
    }
  };

  return (
    <section aria-labelledby="storage-heading" className="flex max-w-2xl flex-col gap-4">
      <h2 id="storage-heading" className="text-base font-semibold">
        Storage
      </h2>
      <p className="text-ink-muted">
        Files kept on this server for this workspace. New library images are refused once the limit
        is reached; covers, Codex pictures and imported files always count but are never refused.
        Changing the limit never deletes anything.
      </p>
      <StorageMeter usage={usage} />
      {usage && usage.byKind.length > 0 && (
        <table className="w-full max-w-md text-left text-sm">
          <caption className="sr-only">Storage by kind of file</caption>
          <tbody className="divide-y divide-rule">
            {usage.byKind.map((row) => (
              <tr key={row.kind}>
                <th scope="row" className="py-1 font-normal">
                  {KIND_LABEL[row.kind] ?? row.kind}
                </th>
                <td className="py-1 text-right tabular-nums">{formatBytes(row.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canManage && usage && (
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            label="Limit (GB)"
            type="number"
            min={1}
            max={1000}
            step={1}
            inputMode="numeric"
            value={shown}
            onChange={(e) => {
              setLimit(e.target.value);
            }}
          />
          <Button onClick={() => void save()} disabled={busy || limit === null}>
            Save limit
          </Button>
        </div>
      )}
    </section>
  );
}
