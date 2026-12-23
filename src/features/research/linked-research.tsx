"use client";

import { FilePlus } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { readerHref, StatusNote } from "@/features/research/research-library.tsx";
import type { ResearchDocumentDto } from "@/shared/schemas/research.ts";

// Research documents listed with a Codex entry or a scene (ADR-123): chosen from the documents
// this novel can see (its own, its series' and the whole library's). Removing one only stops
// listing it here; the document stays in the library.

type Target = { entryId: string } | { sceneId: string };

export function LinkedResearch({
  novelId,
  target,
  canWrite,
  label,
}: {
  novelId: string;
  target: Target;
  canWrite: boolean;
  /** What the documents are listed with, for names: an entry's or a scene's title. */
  label: string;
}) {
  const toast = useToast();
  const [items, setItems] = useState<ResearchDocumentDto[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const query = "entryId" in target ? `entryId=${target.entryId}` : `sceneId=${target.sceneId}`;

  const load = useCallback(async () => {
    try {
      setItems(await apiFetch<ResearchDocumentDto[]>(`/research-documents?${query}`));
    } catch {
      setItems([]);
    }
  }, [query]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch for this target
    void load();
  }, [load]);

  const setLinked = async (doc: ResearchDocumentDto, linked: boolean) => {
    setBusy(true);
    try {
      await apiFetch(`/research-documents/${doc.id}/links`, {
        method: linked ? "PUT" : "DELETE",
        body: target,
      });
      await load();
    } catch (caught) {
      toast.show({ title: errorMessage(caught, "That didn't work."), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={`Research documents for ${label}`} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">Research documents</h3>
        {canWrite && (
          <Button
            variant="ghost"
            icon={<FilePlus size={14} aria-hidden />}
            onClick={() => {
              setChoosing(true);
            }}
          >
            Add a document
          </Button>
        )}
      </div>
      {items && items.length === 0 && (
        <p className="text-xs text-ink-muted">None yet. Documents come from Library → Research.</p>
      )}
      {items && items.length > 0 && (
        <ul className="flex flex-col gap-1">
          {items.map((doc) => (
            <li key={doc.id} className="flex flex-wrap items-center gap-x-2 text-control">
              <Link href={readerHref(doc.id)} className="underline underline-offset-2 break-words">
                {doc.title}
              </Link>
              <span className="text-xs">
                <StatusNote doc={doc} />
              </span>
              {canWrite && (
                <Button
                  variant="ghost"
                  aria-label={`Remove ${doc.title} from ${label}`}
                  disabled={busy}
                  onClick={() => void setLinked(doc, false)}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {choosing && (
        <ChooseDocument
          novelId={novelId}
          exclude={new Set((items ?? []).map((i) => i.id))}
          label={label}
          onClose={() => {
            setChoosing(false);
          }}
          onChoose={(doc) => {
            setChoosing(false);
            void setLinked(doc, true);
          }}
        />
      )}
    </section>
  );
}

function ChooseDocument({
  novelId,
  exclude,
  label,
  onClose,
  onChoose,
}: {
  novelId: string;
  exclude: Set<string>;
  label: string;
  onClose: () => void;
  onChoose: (doc: ResearchDocumentDto) => void;
}) {
  const [items, setItems] = useState<ResearchDocumentDto[] | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<ResearchDocumentDto[]>(`/research-documents?novelId=${novelId}`)
      .then(setItems)
      .catch((caught: unknown) => {
        setError(errorMessage(caught, "Documents could not be loaded."));
      });
  }, [novelId]);

  const needle = q.trim().toLowerCase();
  const shown = (items ?? []).filter(
    (doc) =>
      !exclude.has(doc.id) &&
      (!needle ||
        [doc.title, doc.author, doc.publisher].some((t) => t.toLowerCase().includes(needle))),
  );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={`Add a document to ${label}`}
      description="Documents of this novel, its series and the whole library."
      wide
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Find</span>
          <input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
            }}
            className="h-9 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2"
          />
        </label>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        {items && shown.length === 0 && (
          <p className="text-ink-muted">
            {items.length === 0 ? "No documents yet. Add some in Library → Research." : "No match."}
          </p>
        )}
        {shown.length > 0 && (
          <ul aria-label="Documents to choose from" className="flex flex-col divide-y divide-rule">
            {shown.map((doc) => (
              <li key={doc.id}>
                <button
                  type="button"
                  onClick={() => {
                    onChoose(doc);
                  }}
                  className="flex w-full flex-col items-start px-1 py-2 text-left hover:bg-sunken"
                >
                  <span className="font-medium break-words">{doc.title}</span>
                  <span className="text-xs text-ink-muted">
                    {[doc.author, doc.year].filter(Boolean).join(", ") || " "}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
