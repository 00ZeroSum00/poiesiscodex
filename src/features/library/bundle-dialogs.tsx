"use client";

import { Download, FileArchive, TriangleAlert, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import type { ImportResultDto, ImportSummaryDto } from "@/shared/schemas/bundle.ts";

// Project bundles (IO-003, IO-004, ADR-070). Export is a plain download; import checks the
// file first and shows what it would create, and only then imports it as a new project.

export function downloadUrl(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** A section explaining the bundle with a download button (novel settings, series page). */
export function BundleExport({ kind, id }: { kind: "novel" | "series"; id: string }) {
  const headingId = useId();
  const path = kind === "novel" ? `/api/v1/novels/${id}/bundle` : `/api/v1/series/${id}/bundle`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-base font-semibold">
        Project bundle
      </h2>
      <p className="text-ink-muted">
        {kind === "novel"
          ? "One file with this novel's structure, prose, Codex, musings, pictures, images, research documents and history. If the novel is part of a series, the series' Codex entries and musings come along. Use it as a backup or to move the novel to another PoiesisCodex."
          : "One file with every book of this series, their prose, the series and book Codex, musings, pictures, images, research documents and history. Use it as a backup or to move the series to another PoiesisCodex."}{" "}
        Your account, settings and other projects are never included.
      </p>
      <div>
        <Button
          icon={<Download size={16} aria-hidden />}
          onClick={() => {
            downloadUrl(path);
          }}
        >
          Download project bundle
        </Button>
      </div>
    </section>
  );
}

export function ImportBundleDialog({
  open,
  onOpenChange,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported?: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [summary, setSummary] = useState<ImportSummaryDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setFile(null);
    setSummary(null);
    setError(null);
    setBusy(false);
    if (input.current) input.current.value = "";
  };
  const close = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };
  const post = <T,>(chosen: File, mode: "check" | "import") => {
    const form = new FormData();
    form.set("file", chosen);
    return apiFetch<T>(`/imports?mode=${mode}`, { method: "POST", body: form });
  };
  const check = async (chosen: File) => {
    setFile(chosen);
    setSummary(null);
    setError(null);
    setBusy(true);
    try {
      setSummary(await post<ImportSummaryDto>(chosen, "check"));
    } catch (failure) {
      setError(errorMessage(failure, "This file could not be read."));
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const result = await post<ImportResultDto>(file, "import");
      toast.show({ title: `Imported “${result.title}”`, tone: "ok" });
      onImported?.();
      close(false);
      router.push(
        result.kind === "series" && result.seriesId
          ? `/series/${result.seriesId}`
          : `/novels/${result.novelIds[0] ?? ""}/plan`,
      );
    } catch (failure) {
      setError(errorMessage(failure, "The import did not finish. Nothing was changed."));
      setBusy(false);
    }
  };

  const counts = summary?.counts;
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Import a project bundle"
      description="Adds the novel or series in a PoiesisCodex bundle (.poiesis.zip) to your library as a new project. Nothing already in your library is changed."
      wide
    >
      <div className="flex flex-col gap-4">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Bundle file</span>
          <input
            ref={input}
            type="file"
            accept=".zip,application/zip"
            className="text-sm file:mr-3 file:rounded-[var(--radius-control)] file:border file:border-rule file:bg-surface file:px-3 file:py-1.5"
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              if (chosen) void check(chosen);
            }}
          />
        </label>
        {busy && !summary ? (
          <p role="status" className="text-ink-muted">
            Checking the file…
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="flex items-start gap-2 text-danger">
            <TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0" />
            {error}
          </p>
        ) : null}
        {summary && counts ? (
          <section
            aria-label="What will be imported"
            className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3"
          >
            <p className="flex items-center gap-2 font-medium">
              <FileArchive size={16} aria-hidden />
              {summary.kind === "series" ? "Series" : "Novel"}: {summary.title}
            </p>
            <p className="text-sm text-ink-muted">
              Made {new Date(summary.createdAt).toLocaleString()} with PoiesisCodex{" "}
              {summary.appVersion}
            </p>
            <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
              {summary.kind === "series" ? <li>{counts.novels} books</li> : null}
              <li>{counts.chapters} chapters</li>
              <li>{counts.scenes} scenes</li>
              <li>{counts.words.toLocaleString()} words</li>
              <li>{counts.entries} Codex entries</li>
              <li>{counts.snippets} musings</li>
              <li>{counts.pictures} pictures</li>
              {counts.images > 0 ? <li>{counts.images} images and maps</li> : null}
              {counts.research > 0 ? <li>{counts.research} research documents</li> : null}
              {counts.events > 0 ? <li>{counts.events} story events</li> : null}
              {counts.mapFeatures > 0 ? (
                <li>{counts.mapFeatures} map markers and regions</li>
              ) : null}
              {counts.familyLinks > 0 ? <li>{counts.familyLinks} family links</li> : null}
              <li>{counts.revisions} saved versions</li>
            </ul>
            {summary.warnings.length > 0 ? (
              <div role="note" className="flex flex-col gap-1 text-sm">
                <p className="flex items-center gap-2 font-medium text-warn">
                  <TriangleAlert size={16} aria-hidden />
                  Some things will not come across
                </p>
                <ul className="list-disc pl-6">
                  {summary.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-sm">Everything in the file can be imported.</p>
            )}
          </section>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              close(false);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={<Upload size={16} aria-hidden />}
            disabled={!summary}
            busy={busy && summary !== null}
            onClick={() => void run()}
          >
            Import as a new project
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
