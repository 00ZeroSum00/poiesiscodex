"use client";

import { ArrowLeft, Copy, Download } from "lucide-react";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { StatusNote, useCopyCitation } from "@/features/research/research-library.tsx";
import {
  citationText,
  researchOriginalUrl,
  type ResearchDocumentDto,
  type ResearchPassageDto,
  type ResearchPassagesDto,
} from "@/shared/schemas/research.ts";

// The reader view of a research document: its extracted text in reading order, marked by page
// (PDF) or section heading (other formats). The text is shown as plain text, never as markup.

const PAGE = 100;

export function ResearchReader({ documentId, at }: { documentId: string; at: number | null }) {
  const copyCitation = useCopyCitation();
  const [doc, setDoc] = useState<ResearchDocumentDto | null>(null);
  const [passages, setPassages] = useState<ResearchPassageDto[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = passages[0]?.ordinal ?? 0;
  const last = passages.at(-1)?.ordinal ?? -1;

  const fetchFrom = useCallback(
    (from: number, limit = PAGE) =>
      apiFetch<ResearchPassagesDto>(
        `/research-documents/${documentId}/passages?from=${String(from)}&limit=${String(limit)}`,
      ),
    [documentId],
  );

  useEffect(() => {
    const start = Math.max(0, (at ?? 0) - 2);
    Promise.all([
      apiFetch<ResearchDocumentDto>(`/research-documents/${documentId}`),
      fetchFrom(start),
    ])
      .then(([loaded, page]) => {
        setDoc(loaded);
        setPassages(page.passages);
        setTotal(page.total);
      })
      .catch((caught: unknown) => {
        setError(errorMessage(caught, "This document could not be opened."));
      });
  }, [documentId, at, fetchFrom]);

  // Bring the passage a search result pointed at into view.
  useEffect(() => {
    if (at === null || passages.length === 0) return;
    document.getElementById(`passage-${String(at)}`)?.scrollIntoView({ block: "center" });
  }, [at, passages.length]);

  const more = async (earlier: boolean) => {
    setBusy(true);
    try {
      const from = earlier ? Math.max(0, first - PAGE) : last + 1;
      const page = await fetchFrom(from, earlier ? first - from : PAGE);
      setPassages((current) =>
        earlier ? [...page.passages, ...current] : [...current, ...page.passages],
      );
      setTotal(page.total);
    } catch (caught) {
      setError(errorMessage(caught, "More text could not be loaded."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-8 sm:px-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1 self-start text-ink-muted hover:text-ink"
      >
        <ArrowLeft size={14} aria-hidden /> Library
      </Link>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {doc && (
        <header className="flex flex-col gap-2">
          <h1 className="text-title font-semibold break-words">{doc.title}</h1>
          <p className="text-ink-muted">{citationText(doc)}</p>
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <StatusNote doc={doc} />
            {doc.statusMessage && <span className="text-ink-muted">{doc.statusMessage}</span>}
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              href={researchOriginalUrl(doc.id)}
              download
              className="inline-flex h-8 items-center gap-2 rounded-[var(--radius-control)] border border-rule px-3 text-control font-medium hover:bg-sunken"
            >
              <Download size={14} aria-hidden /> Download the file
            </a>
            <Button
              variant="ghost"
              icon={<Copy size={14} aria-hidden />}
              onClick={() => {
                copyCitation(doc);
              }}
            >
              Copy citation
            </Button>
          </div>
        </header>
      )}
      {doc && total === 0 && doc.status !== "pending" && (
        <p className="text-ink-muted">There is no text to show for this document.</p>
      )}
      {passages.length > 0 && (
        <article
          aria-label={`Text of ${doc?.title ?? "the document"}`}
          className="flex flex-col gap-3"
        >
          {first > 0 && (
            <Button
              variant="ghost"
              className="self-center"
              disabled={busy}
              onClick={() => void more(true)}
            >
              Show earlier text
            </Button>
          )}
          {passages.map((passage, index) => {
            const previous = index > 0 ? passages[index - 1] : null;
            const newPage = passage.page !== null && passage.page !== previous?.page;
            const newSection = passage.section !== "" && passage.section !== previous?.section;
            return (
              <Fragment key={passage.id}>
                {newPage && (
                  <h2 className="border-t border-rule pt-2 text-xs font-semibold tracking-wide text-ink-muted uppercase">
                    Page {passage.page}
                  </h2>
                )}
                {newSection && <h2 className="pt-2 font-semibold">{passage.section}</h2>}
                <p
                  id={`passage-${String(passage.ordinal)}`}
                  className={
                    passage.ordinal === at
                      ? "rounded bg-accent-wash p-2 leading-relaxed"
                      : "leading-relaxed"
                  }
                >
                  {passage.text}
                </p>
              </Fragment>
            );
          })}
          {last + 1 < total && (
            <Button
              variant="ghost"
              className="self-center"
              disabled={busy}
              onClick={() => void more(false)}
            >
              Show more text
            </Button>
          )}
        </article>
      )}
    </div>
  );
}
