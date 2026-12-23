"use client";

import { FileText, StickyNote } from "lucide-react";
import { useRef, useState } from "react";
import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { Result, TYPE_LABEL } from "@/features/search/search-results.tsx";
import { meaningStatusLine, meaningSummary } from "@/shared/search/meaning-words.ts";
import type { MeaningHitDto, MeaningResultDto } from "@/shared/schemas/meaning.ts";
import type { SearchScope } from "@/shared/schemas/search.ts";

// Search by meaning in the search dialog (CTX-013, ADR-150). It asks the embedding model, so it
// runs on Enter or the button and never while typing.

interface Context {
  novelId?: string;
  seriesId?: string | null;
}

export function useMeaningSearch({
  query,
  scope,
  context,
}: {
  query: string;
  scope: SearchScope;
  context: Context;
}) {
  const [answer, setAnswer] = useState<{ asked: string; result: MeaningResultDto } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const turn = useRef(0);
  // A result for another question or place is not shown.
  const asked = `${scope}\n${query}`;

  const run = () => {
    if (query.length < 2) return;
    const mine = ++turn.current;
    setBusy(true);
    setError(null);
    apiFetch<MeaningResultDto>("/search/meaning", {
      method: "POST",
      body: {
        q: query,
        scope,
        ...(scope === "novel" ? { novelId: context.novelId } : {}),
        ...(scope === "series" ? { seriesId: context.seriesId } : {}),
      },
    })
      .then((result) => {
        if (mine === turn.current) setAnswer({ asked, result });
      })
      .catch((caught: unknown) => {
        if (mine === turn.current) setError(errorMessage(caught, "Search failed."));
      })
      .finally(() => {
        if (mine === turn.current) setBusy(false);
      });
  };
  return { run, busy, error, result: answer?.asked === asked ? answer.result : null };
}

const ICON = {
  scene: <FileText size={16} aria-hidden />,
  entry: <BrandIcon name="lore-book" size={20} />,
  snippet: <StickyNote size={16} aria-hidden />,
};
const KIND = { scene: "Scene", entry: "Codex", snippet: "Musing" };

export function MeaningResults({
  search,
  scope,
  context,
  onOpen,
  onSettings,
}: {
  search: ReturnType<typeof useMeaningSearch>;
  scope: SearchScope;
  context: Context;
  onOpen: (hit: MeaningHitDto) => void;
  onSettings: (href: string) => void;
}) {
  const { result, busy, error } = search;
  const coverage = result ? meaningStatusLine(result) : null;
  return (
    <>
      <p role="status" aria-live="polite" className="px-2 py-1 text-xs text-ink-muted">
        {busy
          ? "Searching…"
          : (error ??
            (result
              ? meaningSummary(result)
              : "Finds passages that say something similar in other words. Press Enter to search."))}
      </p>
      {result && coverage ? <p className="px-2 pb-1 text-xs text-ink-muted">{coverage}</p> : null}
      {result?.state === "off" && context.novelId && scope === "novel" ? (
        <button
          type="button"
          className="px-2 py-1 text-accent-text underline"
          onClick={() => {
            onSettings(`/novels/${context.novelId ?? ""}/settings?tab=search`);
          }}
        >
          Open this novel’s search settings
        </button>
      ) : null}
      {result && result.hits.length > 0 ? (
        <ul>
          {result.hits.map((hit) => (
            <Result
              key={hit.id}
              icon={ICON[hit.kind]}
              title={hit.title}
              meta={[
                KIND[hit.kind],
                hit.kind === "entry" ? (TYPE_LABEL[hit.where] ?? hit.where) : hit.where,
                hit.ownerKind === "series"
                  ? `Series: ${hit.ownerTitle}`
                  : scope === "novel"
                    ? null
                    : hit.ownerTitle,
              ]}
              badge={hit.archived ? "Archived" : null}
              excerpt={null}
              passage={hit.passage}
              disabled={!hit.novelId}
              onSelect={() => {
                onOpen(hit);
              }}
            />
          ))}
        </ul>
      ) : null}
    </>
  );
}
