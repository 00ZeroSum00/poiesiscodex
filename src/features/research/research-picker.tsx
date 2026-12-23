"use client";

import { Search } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { Excerpt } from "@/features/research/research-library.tsx";
import { passagePlace, type ResearchSearchResultDto } from "@/shared/schemas/research.ts";

// Choosing research passages as AI context (ADR-125). Only documents set to "Only when I
// choose it" are searched; nothing is ever added automatically. Chosen passages are sent as
// data, inside the same markers as story material.

export interface ChosenPassage {
  id: string;
  /** "Title, p. 3" or "Title, Section". */
  label: string;
}

export function ResearchPicker({
  novelId,
  chosen,
  onChange,
}: {
  novelId: string;
  chosen: ChosenPassage[];
  onChange: (next: ChosenPassage[]) => void;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const [result, setResult] = useState<ResearchSearchResultDto | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosenIds = new Set(chosen.map((c) => c.id));

  const search = async () => {
    const query = q.trim();
    if (query.length < 2) {
      setProblem("Type at least two characters.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const params = new URLSearchParams({ q: query, novelId, forAi: "true" });
      setResult(
        await apiFetch<ResearchSearchResultDto>(`/research-documents/search?${params.toString()}`),
      );
    } catch (caught) {
      setProblem(errorMessage(caught, "Search didn't work."));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (passage: ChosenPassage) => {
    onChange(
      chosenIds.has(passage.id) ? chosen.filter((c) => c.id !== passage.id) : [...chosen, passage],
    );
  };

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-medium">Research passages</legend>
      <p className="text-xs text-ink-muted">
        Only documents set to “Only when I choose it” are searched. Chosen passages are always sent,
        as material rather than instructions.
      </p>
      {chosen.length > 0 && (
        <ul aria-label="Chosen research passages" className="flex flex-col gap-1">
          {chosen.map((passage) => (
            <li key={passage.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="break-words">{passage.label}</span>
              <Button
                variant="ghost"
                aria-label={`Remove ${passage.label}`}
                onClick={() => {
                  toggle(passage);
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label htmlFor={`${id}-q`} className="sr-only">
          Find research passages
        </label>
        <input
          id={`${id}-q`}
          type="search"
          value={q}
          maxLength={200}
          placeholder="Find research passages"
          onChange={(e) => {
            setQ(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void search();
            }
          }}
          className="h-8 min-w-40 flex-1 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2 text-sm"
        />
        <Button
          variant="ghost"
          disabled={busy}
          icon={<Search size={14} aria-hidden />}
          onClick={() => void search()}
        >
          Find
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      {result && result.documents.length === 0 && (
        <p className="text-sm text-ink-muted">No passages found that may be sent to AI.</p>
      )}
      {result && result.documents.length > 0 && (
        <ul
          aria-label="Research passages found"
          className="flex max-h-56 flex-col gap-2 overflow-y-auto"
        >
          {result.documents.flatMap((doc) =>
            doc.hits.map((hit) => {
              const passage = { id: hit.passageId, label: `${doc.title}, ${passagePlace(hit)}` };
              return (
                <li key={hit.passageId}>
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={chosenIds.has(hit.passageId)}
                      onChange={() => {
                        toggle(passage);
                      }}
                    />
                    <span>
                      <span className="font-medium">{passage.label}</span>
                      <span className="block text-xs text-ink-muted">
                        <Excerpt excerpt={hit.excerpt} />
                      </span>
                    </span>
                  </label>
                </li>
              );
            }),
          )}
        </ul>
      )}
    </fieldset>
  );
}
