"use client";

import { useMemo } from "react";
import { cn } from "@/components/ui/cn.ts";
import { Dialog } from "@/components/ui/dialog.tsx";
import { docToText } from "@/shared/editor/markdown.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import { diffParagraphs } from "@/shared/text/diff.ts";

// Side by side is too wide for most screens; differences are shown inline, paragraph by
// paragraph (MAN-021, RVN-005). Beats and every section are included so nothing differs
// unseen.

function paragraphs(doc: DocJson | null): string[] {
  if (!doc) return [];
  return docToText(doc, { includeBeats: true, includeExcludedSections: true })
    .split(/\n{2,}/)
    .map((text) => text.trim())
    .filter(Boolean);
}

/** The differences between two versions, as an inline list. */
export function DiffList({
  before,
  after,
  beforeLabel,
  afterLabel,
}: {
  before: DocJson | null;
  after: DocJson | null;
  beforeLabel: string;
  afterLabel: string;
}) {
  const parts = useMemo(
    () => diffParagraphs(paragraphs(before), paragraphs(after)),
    [before, after],
  );
  const removed = parts.filter((part) => part.kind === "removed").length;
  const added = parts.filter((part) => part.kind === "added").length;
  return (
    <>
      <p className="mb-3 text-sm text-ink-muted">
        <span className="text-danger">
          − {removed} only in {beforeLabel}
        </span>
        {" · "}
        <span className="text-ok">
          + {added} only in {afterLabel}
        </span>
        {removed + added === 0 ? " · The two versions have the same text." : null}
      </p>
      <ol aria-label="Differences" className="max-h-[60dvh] space-y-2 overflow-y-auto text-sm">
        {parts.map((part, index) => (
          <li
            key={index}
            className={cn(
              "rounded px-2 py-1",
              part.kind === "same" && "text-ink-muted",
              part.kind === "removed" && "border-l-4 border-danger bg-surface",
              part.kind === "added" && "border-l-4 border-ok bg-surface",
            )}
          >
            {part.kind === "removed" ? (
              <del className="decoration-danger">
                <span className="sr-only">Only in {beforeLabel}: </span>
                {part.text}
              </del>
            ) : part.kind === "added" ? (
              <ins className="no-underline">
                <span className="sr-only">Only in {afterLabel}: </span>
                {part.text}
              </ins>
            ) : (
              part.text
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

export function CompareDialog({
  open,
  onOpenChange,
  title,
  beforeLabel,
  afterLabel,
  before,
  after,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  beforeLabel: string;
  afterLabel: string;
  before: DocJson | null;
  after: DocJson | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} wide>
      {open ? (
        <DiffList before={before} after={after} beforeLabel={beforeLabel} afterLabel={afterLabel} />
      ) : null}
    </Dialog>
  );
}
