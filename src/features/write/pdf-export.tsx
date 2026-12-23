"use client";

import { Download } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import type { PdfExportDto } from "@/shared/schemas/export.ts";
import type { PdfRequest } from "@/shared/schemas/manuscript.ts";
import {
  PDF_LAYOUTS,
  PDF_LAYOUT_CHOICES,
  PDF_PAPER_CHOICES,
  paperFor,
  type PdfLayout,
  type PdfPaper,
} from "@/shared/schemas/pdf-page.ts";

// Making a PDF from the Export dialog (IO-009, ADR-146): asks the server, follows how far it is,
// and saves the file when it is ready. Closing the dialog stops one still being made.

const POLL_MS = 700;

export interface PdfExportControl {
  current: PdfExportDto | null;
  working: boolean;
  error: string;
  start: (request: PdfRequest) => Promise<void>;
  save: () => void;
  close: () => void;
}

export function usePdfExport(novelId: string): PdfExportControl {
  const [current, setCurrent] = useState<PdfExportDto | null>(null);
  const [error, setError] = useState("");
  const base = `/novels/${novelId}/pdf`;
  const working = current?.state === "waiting" || current?.state === "working";

  const saveFile = useCallback(
    (made: PdfExportDto) => {
      const link = document.createElement("a");
      link.href = `/api/v1${base}/${made.id}/file`;
      link.download = made.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
    },
    [base],
  );

  const id = current?.id;
  // A look that fails (the server restarting, say) is simply repeated.
  const misses = useRef(0);
  useEffect(() => {
    if (!working || !id) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      timer = setTimeout(() => {
        apiFetch<PdfExportDto>(`${base}/${id}`)
          .then((next) => {
            if (!live) return;
            misses.current = 0;
            setCurrent(next);
            if (next.state === "ready") saveFile(next);
            else if (next.state === "failed")
              setError("The PDF could not be made. Your text is safe; try again.");
            else look();
          })
          .catch((reason: unknown) => {
            if (!live) return;
            misses.current += 1;
            if (misses.current < 10) look();
            else {
              setCurrent(null);
              setError(errorMessage(reason));
            }
          });
      }, POLL_MS);
    };
    look();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [working, id, base, saveFile]);

  return {
    current,
    working,
    error,
    start: async (request) => {
      setError("");
      setCurrent(null);
      misses.current = 0;
      try {
        setCurrent(await apiFetch<PdfExportDto>(base, { method: "POST", body: request }));
      } catch (reason) {
        setError(errorMessage(reason));
      }
    },
    save: () => {
      if (current?.state === "ready") saveFile(current);
    },
    close: () => {
      if (working && id)
        apiFetch(`${base}/${id}`, { method: "DELETE" }).catch(() => {
          // It is removed after a day anyway.
        });
      setCurrent(null);
      setError("");
    },
  };
}

export function PdfPageFields({
  layout,
  paper,
  disabled,
  onChange,
}: {
  layout: PdfLayout;
  paper: PdfPaper;
  disabled?: boolean;
  onChange: (value: { layout: PdfLayout; paper: PdfPaper }) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <SelectField
        label="Layout"
        disabled={disabled}
        value={layout}
        onChange={(event) => {
          const next = PDF_LAYOUTS.find((item) => item === event.target.value) ?? layout;
          onChange({ layout: next, paper: paperFor(next, paper) });
        }}
        options={PDF_LAYOUT_CHOICES}
      />
      <SelectField
        label="Page size"
        disabled={disabled}
        value={paper}
        onChange={(event) => {
          const next = PDF_PAPER_CHOICES[layout].find((item) => item.value === event.target.value);
          if (next) onChange({ layout, paper: next.value });
        }}
        options={PDF_PAPER_CHOICES[layout]}
      />
    </div>
  );
}

const size = (bytes: number) =>
  bytes < 1_000_000
    ? `${String(Math.ceil(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;

export function PdfExportStatus({ pdf }: { pdf: PdfExportControl }) {
  const { current, working, error } = pdf;
  return (
    <div className="flex flex-col gap-2">
      {working && current ? (
        <label className="flex flex-col gap-1">
          <span>Making the PDF… {current.progress}%</span>
          <progress className="w-full" max={100} value={current.progress} />
        </label>
      ) : null}
      <div role="status" className="flex flex-col gap-2">
        {current?.state === "ready" ? (
          <>
            <p className="flex flex-wrap items-center gap-2">
              <span>
                Your PDF is ready: {current.pages} {current.pages === 1 ? "page" : "pages"},{" "}
                {size(current.bytes ?? 0)}.
              </span>
              <Button onClick={pdf.save}>
                <Download aria-hidden="true" className="size-4" />
                Download again
              </Button>
            </p>
            {current.missing.length > 0 ? (
              <p>
                These letters are not in the PDF’s fonts and show as empty boxes:{" "}
                {current.missing.slice(0, 20).join(" ")}
                {current.missing.length > 20 ? " and others" : ""}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
