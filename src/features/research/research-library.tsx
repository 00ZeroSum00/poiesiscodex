"use client";

import { Copy, Download, FileText, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import { StorageMeter, useStorageUsage } from "@/features/assets/asset-library.tsx";
import { PurgeDialog } from "@/features/project/purge-dialog.tsx";
import type { AssetScope } from "@/shared/schemas/assets.ts";
import type { NovelDto, Page, SeriesDto } from "@/shared/schemas/library.ts";
import type { PurgeTarget } from "@/shared/schemas/purge.ts";
import {
  RESEARCH_FORMAT_LABEL,
  RESEARCH_MAX_BYTES,
  citationText,
  passagePlace,
  researchOriginalUrl,
  type ResearchAiUse,
  type ResearchDocumentDto,
  type ResearchExcerptDto,
  type ResearchSearchResultDto,
} from "@/shared/schemas/research.ts";
import { formatBytes } from "@/shared/text/bytes.ts";

// Library → Research (ADR-123, EXN-002): documents with citation details, their text read in
// the background, keyword search with results by document and page or section, and a reader
// view. Files are only ever downloaded, never opened inside the app.

type View = "active" | "archived" | "trash";

const ACCEPT = ".pdf,.docx,.md,.markdown,.html,.htm,.txt,.text";

export const AI_USE_OPTIONS: { value: ResearchAiUse; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "when_chosen", label: "Only when I choose it" },
];

export function readerHref(id: string, ordinal?: number): string {
  return ordinal === undefined ? `/research/${id}` : `/research/${id}?at=${String(ordinal)}`;
}

export function StatusNote({ doc }: { doc: ResearchDocumentDto }) {
  if (doc.status === "pending") return <span className="text-ink-muted">Reading the text…</span>;
  if (doc.status === "no_text") return <span className="text-warn">No text found (scanned?)</span>;
  if (doc.status === "failed") return <span className="text-danger">Text couldn’t be read</span>;
  return (
    <span className="text-ink-muted">
      {doc.pageCount !== null
        ? `${doc.pageCount.toLocaleString()} ${doc.pageCount === 1 ? "page" : "pages"}`
        : `${doc.passageCount.toLocaleString()} ${doc.passageCount === 1 ? "passage" : "passages"}`}
    </span>
  );
}

export function Excerpt({ excerpt }: { excerpt: ResearchExcerptDto }) {
  return (
    <span>
      {excerpt.before}
      <mark className="rounded-sm bg-accent-wash px-0.5 text-ink">{excerpt.match}</mark>
      {excerpt.after}
    </span>
  );
}

export function useCopyCitation() {
  const toast = useToast();
  return (doc: ResearchDocumentDto) => {
    navigator.clipboard.writeText(citationText(doc)).then(
      () => {
        toast.show({ title: "Citation copied", tone: "ok" });
      },
      () => {
        toast.show({ title: "Couldn't copy to the clipboard.", tone: "danger" });
      },
    );
  };
}

export function ResearchLibrary({ canWrite, canPurge }: { canWrite: boolean; canPurge: boolean }) {
  const [items, setItems] = useState<ResearchDocumentDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("active");
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [purging, setPurging] = useState<PurgeTarget | null>(null);
  const storage = useStorageUsage();

  const load = useCallback(async () => {
    try {
      setItems(await apiFetch<ResearchDocumentDto[]>(`/research-documents?view=${view}`));
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, "Research documents could not be loaded."));
    }
  }, [view]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on view change
    void load();
  }, [load]);

  // While text is being read, check again every few seconds.
  const pending = (items ?? []).some((item) => item.status === "pending");
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void load(), 3000);
    return () => {
      clearInterval(timer);
    };
  }, [pending, load]);

  const needle = filter.trim().toLowerCase();
  const shown = (items ?? []).filter(
    (item) =>
      !needle ||
      [item.title, item.author, item.publisher, item.year].some((t) =>
        t.toLowerCase().includes(needle),
      ),
  );
  const open = items?.find((i) => i.id === openId) ?? null;

  const changed = (next: ResearchDocumentDto | null) => {
    void load();
    void storage.reload();
    if (!next) setOpenId(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-2xl text-ink-muted">
          Sources for your books: PDFs, Word, Markdown, HTML and text files with their citation
          details. Their text is searchable here. Files stay on this server and are only ever
          downloaded.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <StorageMeter usage={storage.usage} />
          {canWrite && (
            <Button
              onClick={() => {
                setAdding(true);
              }}
            >
              <Plus aria-hidden className="size-4" /> Add document
            </Button>
          )}
        </div>
      </div>
      <ResearchSearch />
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <TextField
            label="Find documents"
            type="search"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
            placeholder="Title, author or publisher"
          />
        </div>
        <SelectField
          label="Show"
          value={view}
          onChange={(e) => {
            setView(e.target.value as View);
          }}
          options={[
            { value: "active", label: "Documents" },
            { value: "archived", label: "Archived" },
            { value: "trash", label: "Trash" },
          ]}
        />
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {items && shown.length === 0 && (
        <p className="text-ink-muted">
          {items.length === 0
            ? view === "active"
              ? "No research documents yet."
              : view === "archived"
                ? "Nothing archived."
                : "The trash is empty."
            : "No documents match."}
        </p>
      )}
      {shown.length > 0 && (
        <ul aria-label="Research documents" className="flex flex-col divide-y divide-rule">
          {shown.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => {
                  setOpenId(item.id);
                }}
                className="flex w-full flex-wrap items-baseline gap-x-3 gap-y-0.5 px-1 py-2 text-left hover:bg-sunken"
              >
                <span className="flex min-w-0 flex-1 basis-60 items-center gap-2 font-medium break-words">
                  <FileText aria-hidden className="size-4 shrink-0 text-ink-muted" />
                  {item.title}
                </span>
                <span className="text-xs text-ink-muted">
                  {[item.author, item.year, RESEARCH_FORMAT_LABEL[item.format]]
                    .filter(Boolean)
                    .join(" · ")}
                  {item.scope.level === "account" ? "" : ` · ${item.scope.title}`}
                </span>
                <span className="text-xs">
                  <StatusNote doc={item} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <AddDocumentDialog
          onClose={() => {
            setAdding(false);
          }}
          onOpenExisting={(id) => {
            setAdding(false);
            setView("active");
            setOpenId(id);
          }}
          onAdded={(created) => {
            setAdding(false);
            changed(created);
          }}
        />
      )}
      {open && (
        <DocumentDialog
          key={`${open.id}:${String(open.version)}`}
          doc={open}
          canWrite={canWrite}
          canPurge={canPurge}
          onClose={() => {
            setOpenId(null);
          }}
          onChanged={changed}
          onPurge={() => {
            setOpenId(null);
            setPurging({ kind: "research_document", id: open.id });
          }}
        />
      )}
      <PurgeDialog
        target={purging}
        onClose={() => {
          setPurging(null);
        }}
        onDeleted={() => {
          setPurging(null);
          changed(null);
        }}
      />
    </div>
  );
}

// ----- Search ---------------------------------------------------------------------------------

function ResearchSearch() {
  const [q, setQ] = useState("");
  const [result, setResult] = useState<ResearchSearchResultDto | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = q.trim();
    if (query.length < 2) {
      setProblem("Type at least two characters.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      setResult(
        await apiFetch<ResearchSearchResultDto>(
          `/research-documents/search?${new URLSearchParams({ q: query }).toString()}`,
        ),
      );
    } catch (caught) {
      setProblem(errorMessage(caught, "Search didn't work."));
    } finally {
      setBusy(false);
    }
  };

  const empty =
    result &&
    result.documents.length === 0 &&
    result.snippets.length === 0 &&
    result.entries.length === 0;

  return (
    <section
      aria-labelledby="research-search"
      className="flex flex-col gap-3 border-b border-rule pb-5"
    >
      <h2 id="research-search" className="font-semibold">
        Search inside your research
      </h2>
      <form onSubmit={(e) => void run(e)} className="flex flex-wrap items-start gap-2">
        <div className="min-w-48 flex-1">
          <TextField
            label="Words to find"
            type="search"
            value={q}
            maxLength={200}
            onChange={(e) => {
              setQ(e.target.value);
            }}
            hint="Searches document text, Research musings and Codex research notes."
          />
        </div>
        <Button
          type="submit"
          className="mt-[25px] h-9"
          disabled={busy}
          icon={<Search size={14} aria-hidden />}
        >
          Search
        </Button>
      </form>
      {problem && (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      )}
      {empty && <p className="text-ink-muted">Nothing found for “{result.query}”.</p>}
      {result && !empty && (
        <div aria-label="Search results" role="region" className="flex flex-col gap-3">
          {result.documents.map((doc) => (
            <article key={doc.id} className="flex flex-col gap-1">
              <h3 className="font-medium">
                <Link href={readerHref(doc.id)} className="underline underline-offset-2">
                  {doc.title}
                </Link>{" "}
                <span className="text-xs font-normal text-ink-muted">
                  {[doc.author, doc.year].filter(Boolean).join(", ")}
                  {doc.archived ? " · archived" : ""}
                  {` · ${String(doc.total)} ${doc.total === 1 ? "match" : "matches"}`}
                </span>
              </h3>
              <ul className="flex flex-col gap-1 text-control">
                {doc.hits.map((hit) => (
                  <li key={hit.passageId}>
                    <Link
                      href={readerHref(doc.id, hit.ordinal)}
                      className="font-medium underline underline-offset-2"
                    >
                      {passagePlace(hit)}
                    </Link>
                    : <Excerpt excerpt={hit.excerpt} />
                  </li>
                ))}
              </ul>
            </article>
          ))}
          {(result.snippets.length > 0 || result.entries.length > 0) && (
            <article className="flex flex-col gap-1">
              <h3 className="font-medium">Notes</h3>
              <ul className="flex flex-col gap-1 text-control">
                {result.snippets.map((note) => (
                  <li key={note.id}>
                    {note.novelId ? (
                      <Link
                        href={`/novels/${note.novelId}/plan?openMusing=${note.id}`}
                        className="font-medium underline underline-offset-2"
                      >
                        Musing: {note.title}
                      </Link>
                    ) : (
                      <span className="font-medium">Musing: {note.title}</span>
                    )}
                    : <Excerpt excerpt={note.excerpt} />
                  </li>
                ))}
                {result.entries.map((note) => (
                  <li key={note.id}>
                    {note.novelId ? (
                      <Link
                        href={`/novels/${note.novelId}/plan?openEntry=${note.id}`}
                        className="font-medium underline underline-offset-2"
                      >
                        Codex: {note.name}
                      </Link>
                    ) : (
                      <span className="font-medium">Codex: {note.name}</span>
                    )}
                    : <Excerpt excerpt={note.excerpt} />
                  </li>
                ))}
              </ul>
            </article>
          )}
          {result.limited && (
            <p className="text-xs text-ink-muted">
              There are more matches than shown. Use more words to narrow the search.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

// ----- Adding -------------------------------------------------------------------------------

interface Citation {
  title: string;
  author: string;
  publisher: string;
  year: string;
  url: string;
  notes: string;
  aiUse: ResearchAiUse;
}

function CitationFields({
  value,
  onChange,
}: {
  value: Citation;
  onChange: (next: Citation) => void;
}) {
  const set = (key: keyof Citation) => (e: { target: { value: string } }) => {
    onChange({ ...value, [key]: e.target.value });
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <TextField label="Title" value={value.title} maxLength={300} onChange={set("title")} />
      </div>
      <TextField label="Author" value={value.author} maxLength={300} onChange={set("author")} />
      <TextField
        label="Publisher"
        value={value.publisher}
        maxLength={300}
        onChange={set("publisher")}
      />
      <TextField label="Year" value={value.year} maxLength={40} onChange={set("year")} />
      <TextField
        label="Web address"
        type="url"
        value={value.url}
        maxLength={2000}
        onChange={set("url")}
        hint="Shown and copied; the app never visits it."
      />
      <div className="sm:col-span-2">
        <TextAreaField
          label="Notes"
          value={value.notes}
          maxLength={10000}
          rows={3}
          onChange={set("notes")}
        />
      </div>
      <div className="sm:col-span-2">
        <SelectField
          label="Use as AI context"
          value={value.aiUse}
          onChange={(e) => {
            onChange({ ...value, aiUse: e.target.value as ResearchAiUse });
          }}
          options={AI_USE_OPTIONS}
          hint="Never sent automatically. “Only when I choose it” lets you pick passages in the Workshop."
        />
      </div>
    </div>
  );
}

function AddDocumentDialog({
  onClose,
  onAdded,
  onOpenExisting,
}: {
  onClose: () => void;
  onAdded: (created: ResearchDocumentDto) => void;
  onOpenExisting: (id: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [citation, setCitation] = useState<Citation>({
    title: "",
    author: "",
    publisher: "",
    year: "",
    url: "",
    notes: "",
    aiUse: "never",
  });
  const [scope, setScope] = useState("account");
  const [scopes, setScopes] = useState<{ value: string; label: string }[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void Promise.all([
      apiFetch<Page<NovelDto>>("/novels?limit=200"),
      apiFetch<Page<SeriesDto>>("/series?limit=200"),
    ])
      .then(([novels, series]) => {
        setScopes([
          ...series.items.map((s) => ({ value: `series:${s.id}`, label: `Series: ${s.title}` })),
          ...novels.items.map((n) => ({ value: `novel:${n.id}`, label: `Novel: ${n.title}` })),
        ]);
      })
      .catch(() => undefined);
  }, []);

  const save = async () => {
    setProblem(null);
    setExisting(null);
    if (!file) {
      setProblem("Choose a file.");
      return;
    }
    if (file.size > RESEARCH_MAX_BYTES) {
      setProblem("Research documents can be up to 50 MB.");
      return;
    }
    const title = citation.title.trim() || file.name.replace(/\.[^.]+$/, "").slice(0, 300);
    const [level, id] = scope.split(":");
    const docScope: AssetScope =
      level === "novel" && id
        ? { level: "novel", novelId: id }
        : level === "series" && id
          ? { level: "series", seriesId: id }
          : { level: "account" };
    const form = new FormData();
    form.set("file", file, file.name);
    form.set("title", title || "Untitled document");
    for (const key of ["author", "publisher", "year", "url", "notes", "aiUse"] as const)
      form.set(key, citation[key]);
    form.set("scope", JSON.stringify(docScope));
    setBusy(true);
    try {
      onAdded(
        await apiFetch<ResearchDocumentDto>("/research-documents", { method: "POST", body: form }),
      );
    } catch (caught) {
      setProblem(errorMessage(caught, "The document couldn't be added."));
      const details =
        caught instanceof ApiClientError
          ? (caught.details as { reason?: string; researchDocumentId?: string; trashed?: boolean })
          : null;
      if (details?.reason === "duplicate" && details.researchDocumentId && !details.trashed)
        setExisting(details.researchDocumentId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Add a research document"
      description="PDF, Word (.docx), Markdown, HTML or text, up to 50 MB. The text is read in the background; scanned PDFs have no text to read."
      wide
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Document file</span>
          <input
            type="file"
            accept={ACCEPT}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
            }}
          />
        </label>
        <CitationFields value={citation} onChange={setCitation} />
        <SelectField
          label="Belongs to"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value);
          }}
          hint="Novels see their own documents, their series' and the whole library's."
          options={[{ value: "account", label: "The whole library" }, ...scopes]}
        />
        {problem && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
            <span>{problem}</span>
            {existing && (
              <Button
                variant="ghost"
                onClick={() => {
                  onOpenExisting(existing);
                }}
              >
                Open it
              </Button>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? "Adding…" : "Add document"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// ----- One document ---------------------------------------------------------------------------

function DocumentDialog({
  doc,
  canWrite,
  canPurge,
  onClose,
  onChanged,
  onPurge,
}: {
  doc: ResearchDocumentDto;
  canWrite: boolean;
  canPurge: boolean;
  onClose: () => void;
  onChanged: (next: ResearchDocumentDto | null) => void;
  onPurge: () => void;
}) {
  const toast = useToast();
  const copyCitation = useCopyCitation();
  const [citation, setCitation] = useState<Citation>({
    title: doc.title,
    author: doc.author,
    publisher: doc.publisher,
    year: doc.year,
    url: doc.url,
    notes: doc.notes,
    aiUse: doc.aiUse,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const active = !doc.archived && !doc.trashed;

  /** Runs a change; `close` for archive, trash and restore, which move it to another view. */
  const run = async (work: () => Promise<ResearchDocumentDto>, done: string, close = false) => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await work();
      toast.show({ title: done, tone: "ok" });
      onChanged(close ? null : next);
    } catch (caught) {
      setProblem(errorMessage(caught, "That didn't work."));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(
      () =>
        apiFetch<ResearchDocumentDto>(`/research-documents/${doc.id}`, {
          method: "PATCH",
          body: {
            expectedVersion: doc.version,
            title: citation.title.trim(),
            author: citation.author,
            publisher: citation.publisher,
            year: citation.year,
            url: citation.url.trim(),
            notes: citation.notes,
            aiUse: citation.aiUse,
          },
        }),
      "Document saved",
    );

  const lifecycle = (action: "archive" | "unarchive" | "trash" | "restore", done: string) =>
    run(
      () =>
        apiFetch<ResearchDocumentDto>(`/research-documents/${doc.id}/lifecycle`, {
          method: "POST",
          body: { action, expectedVersion: doc.version },
        }),
      done,
      true,
    );

  const unlink = (kind: "entry" | "scene", id: string) =>
    run(
      () =>
        apiFetch<ResearchDocumentDto>(`/research-documents/${doc.id}/links`, {
          method: "DELETE",
          body: kind === "entry" ? { entryId: id } : { sceneId: id },
        }),
      "No longer listed there",
    );

  const readAgain = () =>
    run(
      () =>
        apiFetch<ResearchDocumentDto>(`/research-documents/${doc.id}/extract`, { method: "POST" }),
      "Reading the text again",
    );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={doc.title}
      description={`${RESEARCH_FORMAT_LABEL[doc.format]} · ${doc.originalName} · ${formatBytes(doc.storedBytes)} · ${doc.scope.title}`}
      wide
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <StatusNote doc={doc} />
          {doc.statusMessage && <span className="text-ink-muted">{doc.statusMessage}</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {doc.passageCount > 0 && (
            <Link
              href={readerHref(doc.id)}
              className="inline-flex h-8 items-center gap-2 rounded-[var(--radius-control)] border border-rule px-3 font-medium hover:bg-sunken"
            >
              <FileText size={14} aria-hidden /> Read the text
            </Link>
          )}
          <a
            href={researchOriginalUrl(doc.id)}
            download
            className="inline-flex h-8 items-center gap-2 rounded-[var(--radius-control)] border border-rule px-3 font-medium hover:bg-sunken"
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
          {canWrite && (doc.status === "failed" || doc.status === "no_text") && (
            <Button variant="ghost" onClick={() => void readAgain()} disabled={busy}>
              Read the text again
            </Button>
          )}
        </div>
        {canWrite && active ? (
          <CitationFields value={citation} onChange={setCitation} />
        ) : (
          <>
            <p>{citationText(doc)}</p>
            {doc.notes && <p className="whitespace-pre-wrap">{doc.notes}</p>}
          </>
        )}
        <section aria-labelledby={`listed-${doc.id}`} className="flex flex-col gap-1">
          <h3 id={`listed-${doc.id}`} className="font-medium">
            Listed with
          </h3>
          {doc.links.length === 0 ? (
            <p className="text-ink-muted">
              Nothing yet. Open a Codex entry’s Research tab or a scene’s details and choose “Add a
              document”.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {doc.links.map((link) => (
                <li key={`${link.kind}-${link.id}`} className="flex items-center gap-2">
                  <span>
                    {link.kind === "entry" ? "Codex" : "Scene"}: {link.title}
                  </span>
                  {canWrite && (
                    <Button
                      variant="ghost"
                      aria-label={`Remove ${link.kind === "entry" ? "Codex" : "scene"} link: ${link.title}`}
                      disabled={busy}
                      onClick={() => void unlink(link.kind, link.id)}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}
        {canWrite && (
          <div className="flex flex-wrap justify-end gap-2">
            {doc.trashed ? (
              <>
                {canPurge && (
                  <Button variant="danger" onClick={onPurge} disabled={busy}>
                    Delete permanently…
                  </Button>
                )}
                <Button
                  onClick={() => void lifecycle("restore", "Document restored")}
                  disabled={busy}
                >
                  Restore
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  onClick={() => void lifecycle("trash", "Moved to the trash")}
                  disabled={busy}
                >
                  Move to trash
                </Button>
                <Button
                  variant="ghost"
                  onClick={() =>
                    void lifecycle(
                      doc.archived ? "unarchive" : "archive",
                      doc.archived ? "Document unarchived" : "Document archived",
                    )
                  }
                  disabled={busy}
                >
                  {doc.archived ? "Unarchive" : "Archive"}
                </Button>
                {active && (
                  <Button onClick={() => void save()} disabled={busy}>
                    Save
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
