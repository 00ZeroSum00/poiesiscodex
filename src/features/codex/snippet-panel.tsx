"use client";

import type { Editor } from "@tiptap/react";
import { Copy, History, MoreHorizontal, Pin, Star, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { ExtractDialog } from "@/features/chat/extract-dialog.tsx";
import { SaveIndicator } from "@/components/ui/save-indicator.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { useCodex } from "@/features/codex/codex-context.tsx";
import { ScopeBadge } from "@/features/codex/codex-ui.tsx";
import { NoteEditor } from "@/features/codex/note-editor.tsx";
import { keepPlace } from "@/features/tabs/keep-place.ts";
import { returnToCursor } from "@/features/tabs/return-to-cursor.ts";
import { placeInText, scrollToPlace } from "@/features/tabs/text-place.ts";
import { useWorkingTabs } from "@/features/tabs/tabs-context.tsx";
import type { DraftStore } from "@/features/write/drafts.ts";
import type { SaverState } from "@/features/write/scene-saver.ts";
import { musingKey, useSavers } from "@/features/write/write-context.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import {
  SNIPPET_STARTER_CATEGORIES,
  SNIPPET_VISIBILITIES,
  SNIPPET_VISIBILITY_LABEL,
  type SnippetDto,
  type SnippetRevisionDto,
} from "@/shared/schemas/codex.ts";
import type { SaveState } from "@/shared/ui/save-state.ts";
import { docWordCount, proseText } from "@/shared/text/word-count.ts";
import { docToText } from "@/shared/editor/markdown.ts";

// One snippet in the panel (SNP-001…004, ADR-064). The body autosaves through the same
// saver as scene prose — device draft first, then the server, retried on network errors,
// stopped on a conflict — keyed "snippet:<id>" in the draft store.

/** Starts a download from the server's export route (which records the export). */
function downloadFrom(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

const toSaveState = (state: SaverState): SaveState =>
  state.status === "readonly" ? "idle" : state.status === "dirty" ? "dirty" : state.status;

export function SnippetPanel({ id }: { id: string }) {
  const { drafts } = useSavers();
  if (!drafts) return <p className="p-4 text-ink-muted">Loading…</p>;
  return <LoadedSnippetPanel key={id} id={id} drafts={drafts} />;
}

function LoadedSnippetPanel({ id, drafts }: { id: string; drafts: DraftStore }) {
  const { novelId, readOnly, changed } = useCodex();
  const { saverFor, subscribe } = useSavers();
  const toast = useToast();
  const [snippet, setSnippet] = useState<SnippetDto | null>(null);
  const [initial, setInitial] = useState<DocJson | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [history, setHistory] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const draftKey = musingKey(id);
  const saver = useMemo(() => saverFor(draftKey), [saverFor, draftKey]);
  const [saverState, setSaverState] = useState<SaverState>(() => saver.snapshot);
  useEffect(() => subscribe(draftKey, setSaverState), [subscribe, draftKey]);
  // The saver outlives the panel: what isn't saved yet keeps being sent (ADR-151).
  useEffect(
    () => () => {
      saver.detach();
    },
    [saver],
  );

  // Opened from its working tab: back to the height and the cursor it was left at.
  const { registerView, takePlace, settled } = useWorkingTabs();
  const [place] = useState(() => takePlace({ kind: "musing", id }));
  const editorRef = useRef<Editor | null>(null);
  const placed = useRef(false);
  useEffect(
    () =>
      registerView("musing", {
        place: () => {
          const main = document.querySelector<HTMLElement>("[data-panel-main]");
          const editor = editorRef.current;
          return main && editor
            ? { ...placeInText(editor.view.dom, main), pos: editor.state.selection.head }
            : null;
        },
      }),
    [registerView],
  );

  useEffect(() => {
    const run = { live: true };
    void (async () => {
      try {
        const loaded = await apiFetch<SnippetDto>(`/snippets/${id}`);
        if (!run.live) return;
        setSnippet(loaded);
        const locked = readOnly || loaded.deletedAt !== null || loaded.archivedAt !== null;
        // Left before its text was saved: the saver still has the newest text.
        const unsaved = saver.hasUnsaved ? saver.currentDoc() : null;
        if (unsaved) {
          setInitial(unsaved);
          setEditorKey((n) => n + 1);
          void saver.flush();
          return;
        }
        saver.begin(loaded.bodyVersion, locked);
        const draft = locked ? undefined : await drafts.get(draftKey);
        if (draft) {
          setInitial(draft.doc);
          const outcome = await saver.recover(draft);
          if (outcome === "saved")
            toast.show({
              title: "Recovered unsaved text",
              description: `Changes to “${loaded.title}” kept on this device have been saved.`,
              tone: "ok",
            });
        } else {
          setInitial(loaded.doc);
        }
        setEditorKey((n) => n + 1);
      } catch (failure) {
        if (run.live) setError(errorMessage(failure, "Couldn't load this musing."));
      }
    })();
    return () => {
      run.live = false;
    };
    // Load once per snippet: the saver, drafts and toast are stable for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tries]);

  const patch = async (body: Record<string, unknown>) => {
    if (!snippet) return;
    try {
      const next = await apiFetch<SnippetDto>(`/snippets/${id}`, {
        method: "PATCH",
        body: { expectedVersion: snippet.version, ...body },
      });
      setSnippet((current) => (current ? { ...next, doc: current.doc } : next));
      changed();
    } catch (failure) {
      toast.show({ title: errorMessage(failure, "Couldn't save this change."), tone: "danger" });
      const fresh = await apiFetch<SnippetDto>(`/snippets/${id}`).catch(() => null);
      if (fresh) setSnippet((current) => (current ? { ...fresh, doc: current.doc } : fresh));
    }
  };

  const lifecycle = async (action: "archive" | "unarchive" | "trash" | "restore") => {
    if (!snippet) return;
    await saver.flush();
    try {
      const next = await apiFetch<SnippetDto>(`/snippets/${id}/lifecycle`, {
        method: "POST",
        body: { action, expectedVersion: snippet.version },
      });
      setSnippet(next);
      saver.begin(
        next.bodyVersion,
        readOnly || next.deletedAt !== null || next.archivedAt !== null,
      );
      changed();
    } catch (failure) {
      toast.show({ title: errorMessage(failure, "Couldn't change this musing."), tone: "danger" });
    }
  };

  const keepMine = async () => {
    // The other version is kept as a checkpoint first, so nothing is lost.
    await apiFetch(`/snippets/${id}/revisions`, {
      method: "POST",
      body: { label: "Kept before overwrite" },
    }).catch(() => undefined);
    const fresh = await apiFetch<SnippetDto>(`/snippets/${id}`);
    await saver.overwrite(fresh.bodyVersion);
  };
  const takeTheirs = async () => {
    const fresh = await apiFetch<SnippetDto>(`/snippets/${id}`);
    await saver.discard(fresh.bodyVersion);
    setSnippet(fresh);
    setInitial(fresh.doc);
    setEditorKey((n) => n + 1);
  };

  const onReady = useCallback(
    (editor: Editor | null) => {
      editorRef.current = editor;
      if (!editor) {
        saver.detach();
        return;
      }
      saver.attach(() => editor.getJSON() as DocJson);
      if (!place || placed.current) return;
      placed.current = true;
      keepPlace({
        scroller: () => document.querySelector<HTMLElement>("[data-panel-main]"),
        target: () => {
          const main = document.querySelector<HTMLElement>("[data-panel-main]");
          return main && !editor.isDestroyed ? scrollToPlace(editor.view.dom, main, place) : null;
        },
        onThere: () => {
          returnToCursor(editor, place.pos);
        },
        onDone: settled,
      });
    },
    [saver, place, settled],
  );

  if (error) {
    return (
      <div className="flex flex-col items-start gap-2 p-4">
        <p role="alert" className="text-danger">
          {error}
        </p>
        <Button
          onClick={() => {
            setError(null);
            setTries((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  if (!snippet || !initial) return <p className="p-4 text-ink-muted">Loading…</p>;
  const locked = readOnly || snippet.deletedAt !== null || snippet.archivedAt !== null;
  const words = docWordCount(saver.currentDoc() ?? initial);

  return (
    <article aria-label={`Musing: ${snippet.title}`} className="flex flex-col gap-3 p-4">
      <header className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <TitleField
            key={`${snippet.id}:${String(snippet.version)}`}
            value={snippet.title}
            disabled={locked}
            onCommit={(title) => void patch({ title })}
          />
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
            {words} words
            <ScopeBadge scope={snippet.scope} />
            {snippet.archivedAt ? (
              <span className="rounded-full border border-rule px-1.5">Archived</span>
            ) : null}
            {snippet.deletedAt ? (
              <span className="rounded-full border border-danger px-1.5 text-danger">
                In the trash
              </span>
            ) : null}
          </p>
        </div>
        <SaveIndicator state={toSaveState(saverState)} />
        <IconButton
          label={snippet.starred ? "Unstar" : "Star"}
          aria-pressed={snippet.starred}
          disabled={locked}
          icon={
            <Star
              size={16}
              aria-hidden
              className={snippet.starred ? "fill-current text-warn" : ""}
            />
          }
          onClick={() => void patch({ starred: !snippet.starred })}
        />
        <IconButton
          label={snippet.pinned ? "Unpin" : "Pin to the top"}
          aria-pressed={snippet.pinned}
          disabled={locked}
          icon={<Pin size={16} aria-hidden className={snippet.pinned ? "fill-current" : ""} />}
          onClick={() => void patch({ pinned: !snippet.pinned })}
        />
        <Menu
          label="Musing actions"
          trigger={
            <IconButton label="Musing actions" icon={<MoreHorizontal size={16} aria-hidden />} />
          }
        >
          <MenuItem
            opensDialog
            icon={<History size={14} aria-hidden />}
            onSelect={() => {
              void saver.flush().then(() => {
                setHistory(true);
              });
            }}
          >
            History…
          </MenuItem>
          {locked ? null : (
            <MenuItem
              opensDialog
              onSelect={() => {
                void saver.flush().then(() => {
                  setExtracting(true);
                });
              }}
            >
              Extract entries or outline…
            </MenuItem>
          )}
          <MenuItem
            icon={<Copy size={14} aria-hidden />}
            onSelect={() => {
              navigator.clipboard.writeText(docToText(saver.currentDoc() ?? initial).trim()).then(
                () => {
                  toast.show({ title: "Musing copied", tone: "ok" });
                },
                () => {
                  toast.show({ title: "Couldn't copy to the clipboard.", tone: "danger" });
                },
              );
            }}
          >
            Copy as text
          </MenuItem>
          <MenuItem
            onSelect={() => {
              void saver.flush().then(() => {
                downloadFrom(`/api/v1/snippets/${id}/export?format=markdown`);
              });
            }}
          >
            Export as Markdown
          </MenuItem>
          <MenuItem
            onSelect={() => {
              void saver.flush().then(() => {
                downloadFrom(`/api/v1/snippets/${id}/export?format=text`);
              });
            }}
          >
            Export as plain text
          </MenuItem>
          {readOnly ? null : (
            <>
              <MenuSeparator />
              {snippet.deletedAt ? (
                <MenuItem onSelect={() => void lifecycle("restore")}>
                  Restore from the trash
                </MenuItem>
              ) : (
                <>
                  <MenuItem
                    onSelect={() => void lifecycle(snippet.archivedAt ? "unarchive" : "archive")}
                  >
                    {snippet.archivedAt ? "Unarchive" : "Archive"}
                  </MenuItem>
                  <MenuItem
                    danger
                    icon={<Trash2 size={14} aria-hidden />}
                    onSelect={() => void lifecycle("trash")}
                  >
                    Move to the trash
                  </MenuItem>
                </>
              )}
            </>
          )}
        </Menu>
      </header>
      {snippet.deletedAt ? (
        <p className="text-xs text-ink-muted">
          This musing is in the trash. To delete it for good, use the novel&apos;s Settings →
          History and storage.
        </p>
      ) : null}
      {saverState.status === "conflict" ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-warn bg-surface px-3 py-2 text-xs"
        >
          <span>
            This musing was saved in another tab or window. Your text is kept here and on this
            device until you choose.
          </span>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void keepMine()}>Keep my version</Button>
            <Button variant="ghost" onClick={() => void takeTheirs()}>
              Use the saved version
            </Button>
          </div>
        </div>
      ) : null}
      {saverState.status === "offline" || saverState.status === "error" ? (
        <p role="status" className="text-xs text-warn">
          {saverState.message ??
            "Not saved yet. Your text is kept on this device and will be sent again."}
        </p>
      ) : null}
      <NoteEditor
        key={editorKey}
        initial={initial}
        label={`Text of ${snippet.title}`}
        placeholder="Write a note…"
        editable={!locked && saverState.status !== "conflict"}
        className="min-h-64"
        onReady={onReady}
        onChange={() => {
          saver.change();
        }}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <CategoryField
          key={`c${String(snippet.version)}`}
          value={snippet.category}
          disabled={locked}
          onCommit={(category) => void patch({ category })}
        />
        <SelectField
          label="Include for AI"
          value={snippet.aiVisibility}
          disabled={locked}
          hint="Whether AI tasks may use this musing."
          onChange={(event) => void patch({ aiVisibility: event.target.value })}
          options={SNIPPET_VISIBILITIES.map((v) => ({
            value: v,
            label: SNIPPET_VISIBILITY_LABEL[v],
          }))}
        />
      </div>
      <ExtractDialog
        novelId={novelId}
        source={extracting ? { kind: "snippet", id } : null}
        onClose={() => {
          setExtracting(false);
        }}
      />
      <SnippetHistory
        open={history}
        onOpenChange={setHistory}
        snippet={snippet}
        bodyVersion={saverState.version}
        readOnly={locked}
        onRestored={(next) => {
          void saver.discard(next.bodyVersion).then(() => {
            setSnippet(next);
            setInitial(next.doc);
            setEditorKey((n) => n + 1);
            changed();
          });
        }}
      />
    </article>
  );
}

function TitleField({
  value,
  disabled,
  onCommit,
}: {
  value: string;
  disabled: boolean;
  onCommit: (title: string) => void;
}) {
  const [title, setTitle] = useState(value);
  return (
    <>
      <label className="sr-only" htmlFor="snippet-title">
        Musing title
      </label>
      <input
        id="snippet-title"
        value={title}
        maxLength={200}
        disabled={disabled}
        onChange={(event) => {
          setTitle(event.target.value);
        }}
        onBlur={() => {
          if (title.trim() && title.trim() !== value) onCommit(title.trim());
          else setTitle(value);
        }}
        className="w-full rounded-[var(--radius-control)] border border-transparent bg-transparent px-1 text-base font-semibold hover:border-rule focus:border-rule"
      />
    </>
  );
}

function CategoryField({
  value,
  disabled,
  onCommit,
}: {
  value: string;
  disabled: boolean;
  onCommit: (category: string) => void;
}) {
  const [category, setCategory] = useState(value);
  const list = useId();
  return (
    <>
      <TextField
        label="Category"
        list={list}
        value={category}
        maxLength={60}
        disabled={disabled}
        onChange={(event) => {
          setCategory(event.target.value);
        }}
        onBlur={() => {
          if (category.trim() !== value) onCommit(category.trim());
        }}
      />
      <datalist id={list}>
        {SNIPPET_STARTER_CATEGORIES.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
    </>
  );
}

function SnippetHistory({
  open,
  onOpenChange,
  snippet,
  bodyVersion,
  readOnly,
  onRestored,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snippet: SnippetDto;
  bodyVersion: number;
  readOnly: boolean;
  onRestored: (snippet: SnippetDto) => void;
}) {
  const toast = useToast();
  const [revisions, setRevisions] = useState<SnippetRevisionDto[] | null>(null);
  const [selected, setSelected] = useState<(SnippetRevisionDto & { doc: DocJson }) | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    apiFetch<SnippetRevisionDto[]>(`/snippets/${snippet.id}/revisions`)
      .then((list) => {
        if (live.current) setRevisions(list);
      })
      .catch(() => undefined);
  }, [open, snippet.id, tick]);
  const load = () => {
    setTick((n) => n + 1);
  };
  const close = (next: boolean) => {
    if (!next) setSelected(null);
    onOpenChange(next);
  };

  const checkpoint = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      await apiFetch(`/snippets/${snippet.id}/revisions`, {
        method: "POST",
        body: { label: label.trim() },
      });
      setLabel("");
      load();
    } catch (failure) {
      toast.show({ title: errorMessage(failure, "Couldn't save a checkpoint."), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const next = await apiFetch<SnippetDto>(`/snippet-revisions/${selected.id}/restore`, {
        method: "POST",
        body: { expectedVersion: bodyVersion },
      });
      toast.show({
        title: "Earlier version restored",
        description: "The previous text was kept in the history.",
        tone: "ok",
      });
      onRestored(next);
      close(false);
    } catch (failure) {
      toast.show({
        title: errorMessage(failure, "Couldn't restore this version."),
        tone: "danger",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close} title={`History of “${snippet.title}”`} wide>
      <div className="flex flex-col gap-3">
        {readOnly ? null : (
          <form onSubmit={(event) => void checkpoint(event)} className="flex items-end gap-2">
            <div className="flex-1">
              <TextField
                label="Checkpoint name"
                placeholder="Optional"
                maxLength={120}
                value={label}
                onChange={(event) => {
                  setLabel(event.target.value);
                }}
              />
            </div>
            <Button type="submit" busy={busy}>
              Save checkpoint
            </Button>
          </form>
        )}
        {revisions?.length === 0 ? (
          <p className="text-ink-muted">No earlier versions yet.</p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-[14rem_1fr]">
          <ul className="flex max-h-72 flex-col gap-0.5 overflow-y-auto" aria-label="Versions">
            {(revisions ?? []).map((revision) => (
              <li key={revision.id}>
                <button
                  type="button"
                  aria-current={selected?.id === revision.id ? "true" : undefined}
                  onClick={() => {
                    void apiFetch<SnippetRevisionDto & { doc: DocJson }>(
                      `/snippet-revisions/${revision.id}`,
                    ).then(setSelected);
                  }}
                  className="w-full rounded-[var(--radius-control)] px-2 py-1 text-left hover:bg-sunken aria-[current=true]:bg-accent-wash"
                >
                  <span className="block text-control">
                    {revision.label ||
                      (revision.reason === "periodic"
                        ? "Automatic"
                        : revision.reason === "checkpoint"
                          ? "Checkpoint"
                          : "Before a restore")}
                  </span>
                  <span className="block text-xs text-ink-muted">
                    {new Date(revision.createdAt).toLocaleString()} · {revision.wordCount} words
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {selected ? (
            <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-rule p-3">
              <p className="font-semibold">{selected.title}</p>
              <p className="max-h-48 overflow-y-auto whitespace-pre-wrap">
                {proseText(selected.doc, { purpose: "words" }) || "Empty."}
              </p>
              {readOnly ? null : (
                <div className="flex justify-end">
                  <Button variant="primary" busy={busy} onClick={() => void restore()}>
                    Restore this version
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <p className="text-ink-muted">Choose a version to see it.</p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
