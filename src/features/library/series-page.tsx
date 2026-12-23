"use client";

import { ArchiveRestore, ArrowDown, ArrowLeft, ArrowUp, Plus, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { BundleExport } from "@/features/library/bundle-dialogs.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { SaveIndicator } from "@/components/ui/save-indicator.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import { CoverArt } from "@/features/library/cover-art.tsx";
import { CoverEditor } from "@/features/library/cover-editor.tsx";
import { useLibraryActions } from "@/features/library/library-actions.ts";
import { CreateNovelDialog } from "@/features/library/library-dialogs.tsx";
import {
  formatSeriesNumber,
  NOVEL_STATUS_LABEL,
  seriesNumberSchema,
  type NovelDto,
  type Page,
  type SeriesBookDto,
  type SeriesDto,
} from "@/shared/schemas/library.ts";
import type { SaveState } from "@/shared/ui/save-state.ts";

// A series (LIB-003): details, cover and the books in reading order. Reordering uses
// buttons (move up / move down) that work from the keyboard; drag and drop comes in
// Phase 3. Every change sends the version shown, so another tab's edit is never lost.

export function SeriesPage({
  initial,
  canWrite,
  authorName,
}: {
  initial: SeriesDto;
  canWrite: boolean;
  authorName: string;
}) {
  const toast = useToast();
  const [series, setSeries] = useState(initial);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [announcement, setAnnouncement] = useState("");
  const [newNovel, setNewNovel] = useState(false);

  const reload = useCallback(() => {
    apiFetch<SeriesDto>(`/series/${series.id}`)
      .then(setSeries)
      .catch((error: unknown) => {
        toast.show({
          title: "Couldn't reload the series",
          description: errorMessage(error),
          tone: "danger",
        });
      });
  }, [series.id, toast]);
  const actions = useLibraryActions(reload);
  const archived = series.archivedAt !== null;
  const editable = canWrite && !archived;

  async function saveDetails(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value : "";
    };
    setSaveState("saving");
    try {
      const updated = await apiFetch<SeriesDto>(`/series/${series.id}`, {
        method: "PATCH",
        body: {
          expectedVersion: series.version,
          title: text("title"),
          description: text("description"),
        },
      });
      setSeries(updated);
      setSaveState("saved");
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "version_conflict") {
        setSaveState("conflict");
        toast.show({
          title: "Changed somewhere else",
          description: "Your edit was not applied. The latest version is now shown.",
          tone: "danger",
        });
        reload();
        return;
      }
      setSaveState("error");
      toast.show({
        title: "Couldn't save the series",
        description: errorMessage(error),
        tone: "danger",
      });
    }
  }

  async function reorder(index: number, direction: -1 | 1) {
    const ids = series.books.map((book) => book.id);
    const target = index + direction;
    const moving = ids[index];
    const other = ids[target];
    if (moving === undefined || other === undefined) return;
    ids[index] = other;
    ids[target] = moving;
    try {
      const updated = await apiFetch<SeriesDto>(`/series/${series.id}/order`, {
        method: "POST",
        body: { expectedVersion: series.version, novelIds: ids },
      });
      setSeries(updated);
      const book = updated.books.find((item) => item.id === moving);
      if (book) {
        setAnnouncement(
          `${book.title} is now book ${String(book.position)} of ${String(updated.books.length)}.`,
        );
      }
    } catch (error) {
      actions.report(error, "Couldn't change the reading order");
    }
  }

  /** Saves a book number; false when it was refused (the field then shows the saved one). */
  async function setNumber(book: SeriesBookDto, value: number | null): Promise<boolean> {
    if (value === book.number) return true;
    try {
      await apiFetch<NovelDto>(`/novels/${book.id}`, {
        method: "PATCH",
        body: { expectedVersion: book.version, seriesNumber: value },
      });
      setAnnouncement(
        value === null
          ? `${book.title} shows its place in the reading order again.`
          : `${book.title} is now book ${formatSeriesNumber(value)}.`,
      );
      reload();
      return true;
    } catch (error) {
      actions.report(error, "Couldn't change the book number");
      reload();
      return false;
    }
  }

  async function setMembership(
    novel: { id: string; title: string; version: number },
    seriesId: string | null,
  ) {
    try {
      await apiFetch<NovelDto>(`/novels/${novel.id}`, {
        method: "PATCH",
        body: { expectedVersion: novel.version, seriesId },
      });
      toast.show({
        title: seriesId ? "Added to the series" : "Removed from the series",
        description: novel.title,
        tone: "ok",
      });
      reload();
    } catch (error) {
      actions.report(error, "Couldn't change the series");
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6">
      <div>
        <Link href="/" className="inline-flex items-center gap-1 text-ink-muted hover:text-ink">
          <ArrowLeft size={16} aria-hidden />
          Library
        </Link>
        <h1 className="mt-2 text-title font-semibold">{series.title}</h1>
        <p className="text-ink-muted">
          Series · {series.books.length} {series.books.length === 1 ? "book" : "books"}
        </p>
      </div>

      {archived ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-[var(--radius-panel)] border border-warn bg-surface px-4 py-3"
        >
          <span className="flex-1">
            This series and its books are archived. Restore it to edit.
          </span>
          {canWrite ? (
            <Button
              icon={<ArchiveRestore size={16} aria-hidden />}
              onClick={() => void actions.seriesLifecycle(series, "unarchive")}
            >
              Restore series
            </Button>
          ) : null}
        </div>
      ) : null}

      <section aria-labelledby="series-books" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="series-books" className="text-base font-semibold">
            Reading order
          </h2>
          {editable ? (
            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <AddExistingBook
                seriesId={series.id}
                onAdd={(novel) => void setMembership(novel, series.id)}
              />
              <Button
                variant="primary"
                icon={<Plus size={16} aria-hidden />}
                onClick={() => {
                  setNewNovel(true);
                }}
              >
                New book
              </Button>
            </div>
          ) : null}
        </div>
        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>
        {series.books.length === 0 ? (
          <p className="rounded-[var(--radius-panel)] border border-dashed border-rule bg-surface px-4 py-6 text-center text-ink-muted">
            No books yet. Add an existing novel or create a new one.
          </p>
        ) : (
          <ol
            aria-label="Books in reading order"
            className="flex flex-col divide-y divide-rule rounded-[var(--radius-panel)] border border-rule"
          >
            {series.books.map((book, index) => (
              <li
                key={book.id}
                className="flex flex-wrap items-center gap-3 p-2"
                data-book-id={book.id}
              >
                <span className="min-w-6 text-center text-ink-muted tabular-nums" aria-hidden>
                  {book.number === null ? book.position : formatSeriesNumber(book.number)}
                </span>
                <CoverArt cover={book.cover} title={book.title} className="w-10 shrink-0" />
                <div className="min-w-0 flex-1 basis-40">
                  <Link href={`/novels/${book.id}`} className="font-semibold hover:underline">
                    {book.title}
                  </Link>
                  <div className="text-xs text-ink-muted">
                    {book.number === null
                      ? `Book ${String(book.position)}`
                      : `Book ${formatSeriesNumber(book.number)}`}{" "}
                    · {NOVEL_STATUS_LABEL[book.status]}
                  </div>
                </div>
                {editable ? (
                  <BookNumberField
                    key={`${book.id}:${String(book.version)}`}
                    book={book}
                    onSave={(value) => setNumber(book, value)}
                    onInvalid={(message) => {
                      toast.show({ title: message, tone: "danger" });
                    }}
                  />
                ) : null}
                {editable ? (
                  <div className="flex gap-1">
                    <IconButton
                      label={`Move ${book.title} earlier`}
                      icon={<ArrowUp size={16} aria-hidden />}
                      disabled={index === 0}
                      onClick={() => void reorder(index, -1)}
                    />
                    <IconButton
                      label={`Move ${book.title} later`}
                      icon={<ArrowDown size={16} aria-hidden />}
                      disabled={index === series.books.length - 1}
                      onClick={() => void reorder(index, 1)}
                    />
                    <IconButton
                      label={`Remove ${book.title} from the series`}
                      icon={<X size={16} aria-hidden />}
                      onClick={() => void setMembership(book, null)}
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="series-details" className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <h2 id="series-details" className="text-base font-semibold">
            Details
          </h2>
          <SaveIndicator state={saveState} />
        </div>
        <form
          key={series.version}
          onSubmit={(event) => void saveDetails(event)}
          className="flex flex-col gap-3"
        >
          <TextField
            label="Series title"
            name="title"
            defaultValue={series.title}
            required
            maxLength={200}
            disabled={!editable}
          />
          <TextAreaField
            label="Description"
            name="description"
            defaultValue={series.description}
            maxLength={5000}
            disabled={!editable}
          />
          {editable ? (
            <div>
              <Button type="submit" variant="primary" busy={saveState === "saving"}>
                Save details
              </Button>
            </div>
          ) : null}
        </form>
      </section>

      <section aria-labelledby="series-cover" className="flex flex-col gap-3">
        <h2 id="series-cover" className="text-base font-semibold">
          Series cover
        </h2>
        <CoverEditor
          endpoint={`/series/${series.id}/cover`}
          target={series}
          title={series.title}
          canWrite={editable}
          onSaved={setSeries}
        />
      </section>

      <BundleExport kind="series" id={series.id} />

      <CreateNovelDialog
        open={newNovel}
        onOpenChange={setNewNovel}
        authorName={authorName}
        defaultSeriesId={series.id}
        onCreated={reload}
      />
    </div>
  );
}

/** Pick an active standalone novel to add to the end of this series. */
function AddExistingBook({
  seriesId,
  onAdd,
}: {
  seriesId: string;
  onAdd: (novel: NovelDto) => void;
}) {
  const [choices, setChoices] = useState<NovelDto[]>([]);
  const [selected, setSelected] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    apiFetch<Page<NovelDto>>("/novels?show=active&sort=title&limit=200", {
      signal: controller.signal,
    })
      .then((page) => {
        setChoices(page.items.filter((novel) => novel.series === null));
      })
      .catch(() => {
        // Without the list the picker stays empty; the rest of the page still works.
      });
    return () => {
      controller.abort();
    };
  }, [seriesId, refresh]);
  if (choices.length === 0) return null;
  return (
    <div className="flex items-center gap-2">
      <SelectField
        label="Add an existing novel"
        hideLabel
        value={selected}
        onChange={(event) => {
          setSelected(event.target.value);
        }}
        options={[
          { value: "", label: "Add an existing novel…" },
          ...choices.map((novel) => ({ value: novel.id, label: novel.title })),
        ]}
      />
      <Button
        disabled={selected === ""}
        onClick={() => {
          const novel = choices.find((item) => item.id === selected);
          if (!novel) return;
          onAdd(novel);
          setSelected("");
          setRefresh((value) => value + 1);
        }}
      >
        Add
      </Button>
    </div>
  );
}

/**
 * The book number beside a book (P17-02): empty uses the reading position, shown as the
 * placeholder. Saved when the field loses focus or on Enter (a small form, so a phone's
 * Go key works too); Escape puts it back.
 */
function BookNumberField({
  book,
  onSave,
  onInvalid,
}: {
  book: SeriesBookDto;
  onSave: (value: number | null) => Promise<boolean>;
  onInvalid: (message: string) => void;
}) {
  const initial = book.number === null ? "" : formatSeriesNumber(book.number);
  const [text, setText] = useState(initial);
  // What was last sent, so Enter followed by leaving the field saves once.
  const sent = useRef(initial);
  const input = useRef<HTMLInputElement>(null);
  const commit = () => {
    // Read the field itself: Enter can come before React has re-rendered with the typing.
    const trimmed = (input.current?.value ?? text).trim().replace(",", ".");
    if (trimmed === sent.current) return;
    const save = (value: number | null) => {
      sent.current = trimmed;
      void onSave(value).then((saved) => {
        if (!saved) {
          sent.current = initial;
          setText(initial);
        }
      });
    };
    if (trimmed === "") {
      save(null);
      return;
    }
    const parsed = seriesNumberSchema.safeParse(Number(trimmed));
    if (!/^\d+(\.\d+)?$/.test(trimmed) || !parsed.success) {
      onInvalid(
        parsed.success
          ? "A book number is a number such as 2 or 1.5."
          : (parsed.error.issues[0]?.message ?? "Not a book number."),
      );
      setText(initial);
      return;
    }
    save(parsed.data);
  };
  return (
    <form
      className="ml-auto flex items-center gap-1 text-xs text-ink-muted"
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      <label htmlFor={`book-number-${book.id}`}>No.</label>
      <input
        ref={input}
        id={`book-number-${book.id}`}
        aria-label={`Book number of ${book.title}`}
        inputMode="decimal"
        enterKeyHint="done"
        className="h-8 w-16 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2 text-sm text-ink tabular-nums placeholder:text-ink-muted"
        placeholder={String(book.position)}
        value={text}
        maxLength={7}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Escape") setText(initial);
        }}
      />
    </form>
  );
}
