"use client";

import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Tabs as RadixTabs } from "radix-ui";
import { useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import { CalendarSettings } from "@/features/chronology/calendar-settings.tsx";
import { BundleExport } from "@/features/library/bundle-dialogs.tsx";
import { CoverEditor } from "@/features/library/cover-editor.tsx";
import { useLibraryActions } from "@/features/library/library-actions.ts";
import { DetachDialog, useSeriesChoices } from "@/features/library/library-dialogs.tsx";
import { HistoryStorage } from "@/features/project/history-storage.tsx";
import { MeaningSettings } from "@/features/project/meaning-settings.tsx";
import { useReportSaveState } from "@/features/project/project-shell.tsx";
import {
  NOVEL_STATUSES,
  bookLabel,
  formatSeriesNumber,
  NOVEL_STATUS_LABEL,
  seriesNumberSchema,
  POVS,
  POV_LABEL,
  TENSES,
  TENSE_LABEL,
  type NovelDto,
} from "@/shared/schemas/library.ts";
import {
  EXPORT_FORMATS,
  EXPORT_FORMAT_CHOICES,
  type ExportDefaults,
} from "@/shared/schemas/export.ts";
import { paperFor } from "@/shared/schemas/pdf-page.ts";
import { PdfPageFields } from "@/features/write/pdf-export.tsx";

// Novel settings (LIB-006, LIB-007, UI-012, ADR-112): metadata, cover, writing defaults,
// calendars (ADR-128), history and storage, and a separated danger zone. Saves send the version shown; if another tab changed the novel
// first, nothing is overwritten and the latest version is loaded.

const TABS = [
  { value: "metadata", label: "Metadata" },
  { value: "cover", label: "Cover" },
  { value: "defaults", label: "Writing defaults" },
  { value: "calendars", label: "Calendars" },
  { value: "search", label: "Search" },
  { value: "export", label: "Export" },
  { value: "history", label: "History and storage" },
  { value: "danger", label: "Archive and delete" },
] as const;

export function NovelSettings({ initial, canWrite }: { initial: NovelDto; canWrite: boolean }) {
  const router = useRouter();
  const asked = useSearchParams().get("tab");
  const toast = useToast();
  const reportSave = useReportSaveState();
  const [novel, setNovel] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [detach, setDetach] = useState(false);
  const archived = novel.archivedAt !== null;
  const editable = canWrite && !archived;
  const seriesChoices = useSeriesChoices(editable);

  const reload = () => {
    apiFetch<NovelDto>(`/novels/${novel.id}`)
      .then((latest) => {
        setNovel(latest);
        router.refresh();
      })
      .catch(() => {
        router.push("/");
      });
  };
  const actions = useLibraryActions(reload);

  async function save(body: Record<string, unknown>) {
    setBusy(true);
    reportSave("saving");
    try {
      const updated = await apiFetch<NovelDto>(`/novels/${novel.id}`, {
        method: "PATCH",
        body: { expectedVersion: novel.version, ...body },
      });
      setNovel(updated);
      reportSave("saved");
      router.refresh(); // the shell shows the title and series
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "version_conflict") {
        reportSave("conflict");
        toast.show({
          title: "Changed somewhere else",
          description: "Your edit was not applied. The latest version is now shown.",
          tone: "danger",
        });
        reload();
      } else {
        reportSave("error");
        toast.show({ title: "Couldn't save", description: errorMessage(error), tone: "danger" });
      }
    } finally {
      setBusy(false);
    }
  }

  function fields(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    return (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value : "";
    };
  }

  const nullable = (value: string) => (value === "" ? null : value);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
      <h1 className="text-title font-semibold">Novel settings</h1>
      {!canWrite ? (
        <p className="text-ink-muted">You can view these settings but not change them.</p>
      ) : null}
      <RadixTabs.Root defaultValue={TABS.find((tab) => tab.value === asked)?.value ?? "metadata"}>
        <RadixTabs.List
          aria-label="Settings sections"
          className="flex flex-wrap gap-1 border-b border-rule"
        >
          {TABS.map((tab) => (
            <RadixTabs.Trigger
              key={tab.value}
              value={tab.value}
              className="-mb-px border-b-2 border-transparent px-3 py-2 text-ink-muted hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink"
            >
              {tab.label}
            </RadixTabs.Trigger>
          ))}
        </RadixTabs.List>

        <RadixTabs.Content value="metadata" className="pt-4">
          <form
            key={novel.version}
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              const text = fields(event);
              const seriesId = nullable(text("seriesId"));
              // The book number belongs to the current series; changing series clears it.
              let seriesNumber: number | null | undefined;
              if (novel.series && seriesId === novel.series.id) {
                const raw = text("seriesNumber").trim().replace(",", ".");
                const parsed = seriesNumberSchema.safeParse(Number(raw));
                if (raw !== "" && (!/^\d+(\.\d+)?$/.test(raw) || !parsed.success)) {
                  toast.show({
                    title: "Couldn't save",
                    description: parsed.success
                      ? "A book number is a number such as 2 or 1.5."
                      : (parsed.error.issues[0]?.message ?? "Not a book number."),
                    tone: "danger",
                  });
                  return;
                }
                seriesNumber = raw === "" ? null : parsed.data;
              }
              void save({
                title: text("title"),
                subtitle: text("subtitle"),
                authorName: text("authorName"),
                penName: text("penName"),
                description: text("description"),
                status: text("status"),
                language: text("language"),
                seriesId,
                ...(seriesNumber === undefined ? {} : { seriesNumber }),
              });
            }}
          >
            <fieldset disabled={!editable} className="flex flex-col gap-3">
              <TextField
                label="Title"
                name="title"
                defaultValue={novel.title}
                required
                maxLength={200}
              />
              <TextField
                label="Subtitle"
                name="subtitle"
                defaultValue={novel.subtitle}
                maxLength={200}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField
                  label="Author name"
                  name="authorName"
                  defaultValue={novel.authorName}
                  maxLength={200}
                />
                <TextField
                  label="Pen name"
                  name="penName"
                  defaultValue={novel.penName}
                  maxLength={200}
                />
              </div>
              <TextAreaField
                label="Description"
                name="description"
                defaultValue={novel.description}
                maxLength={5000}
              />
              <div className="grid gap-3 sm:grid-cols-3">
                <SelectField
                  label="Status"
                  name="status"
                  defaultValue={novel.status}
                  options={NOVEL_STATUSES.map((value) => ({
                    value,
                    label: NOVEL_STATUS_LABEL[value],
                  }))}
                />
                <TextField
                  label="Language"
                  name="language"
                  defaultValue={novel.language}
                  hint="A language tag such as en, en-GB or fr."
                  maxLength={35}
                />
                <SelectField
                  label="Series"
                  name="seriesId"
                  defaultValue={novel.series?.id ?? ""}
                  hint={novel.series ? bookLabel(novel.series) : undefined}
                  options={[
                    { value: "", label: "Standalone (no series)" },
                    ...(novel.series &&
                    !seriesChoices.some((choice) => choice.id === novel.series?.id)
                      ? [{ value: novel.series.id, label: novel.series.title }]
                      : []),
                    ...seriesChoices.map((choice) => ({ value: choice.id, label: choice.title })),
                  ]}
                />
                {novel.series ? (
                  <TextField
                    label="Book number"
                    name="seriesNumber"
                    inputMode="decimal"
                    maxLength={7}
                    defaultValue={
                      novel.series.number === null ? "" : formatSeriesNumber(novel.series.number)
                    }
                    placeholder={String(novel.series.position)}
                    hint="Optional: 0 for a prequel, 1.5 for a novella, gaps allowed. Empty uses its place in the reading order. Changing series clears it."
                  />
                ) : null}
              </div>
            </fieldset>
            {editable ? (
              <div>
                <Button type="submit" variant="primary" busy={busy}>
                  Save metadata
                </Button>
              </div>
            ) : null}
          </form>
        </RadixTabs.Content>

        <RadixTabs.Content value="cover" className="pt-4">
          <CoverEditor
            endpoint={`/novels/${novel.id}/cover`}
            target={novel}
            title={novel.title}
            canWrite={editable}
            onSaved={(updated) => {
              setNovel(updated);
              router.refresh();
            }}
          />
        </RadixTabs.Content>

        <RadixTabs.Content value="defaults" className="pt-4">
          <form
            key={novel.version}
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              const text = fields(event);
              void save({
                defaultPov: nullable(text("defaultPov")),
                defaultTense: nullable(text("defaultTense")),
              });
            }}
          >
            <p className="text-ink-muted">
              New scenes start with these. Each scene can still set its own point of view.
            </p>
            <fieldset disabled={!editable} className="grid gap-3 sm:grid-cols-2">
              <SelectField
                label="Point of view"
                name="defaultPov"
                defaultValue={novel.defaultPov ?? ""}
                options={[
                  { value: "", label: "Not set" },
                  ...POVS.map((value) => ({ value, label: POV_LABEL[value] })),
                ]}
              />
              <SelectField
                label="Tense"
                name="defaultTense"
                defaultValue={novel.defaultTense ?? ""}
                options={[
                  { value: "", label: "Not set" },
                  ...TENSES.map((value) => ({ value, label: TENSE_LABEL[value] })),
                ]}
              />
            </fieldset>
            {editable ? (
              <div>
                <Button type="submit" variant="primary" busy={busy}>
                  Save writing defaults
                </Button>
              </div>
            ) : null}
          </form>
          <section aria-labelledby="chat-names-heading" className="mt-6 flex flex-col gap-2">
            <h2 id="chat-names-heading" className="font-semibold">
              Names in chats
            </h2>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={novel.chatMentions}
                disabled={!editable || busy}
                onChange={(event) => {
                  void save({ chatMentions: event.target.checked });
                }}
              />
              <span>
                List my Workshop chats on the Codex entries they name
                <span className="block text-ink-muted">
                  Shown under Chats on an entry’s Mentions tab, for you only. Never counted as part
                  of the text, in the graph or in reviews, and never sent to an AI model because of
                  this.
                </span>
              </span>
            </label>
          </section>
        </RadixTabs.Content>

        <RadixTabs.Content value="calendars" className="pt-4">
          <CalendarSettings novelId={novel.id} series={novel.series} canWrite={editable} />
        </RadixTabs.Content>

        <RadixTabs.Content value="search" className="pt-4">
          <MeaningSettings novelId={novel.id} canWrite={editable} />
        </RadixTabs.Content>

        <RadixTabs.Content value="export" className="flex flex-col gap-6 pt-4">
          <ExportDefaultsForm
            key={novel.version}
            defaults={novel.exportDefaults}
            editable={editable}
            busy={busy}
            onSave={(exportDefaults) => void save({ exportDefaults })}
          />
          <BundleExport kind="novel" id={novel.id} />
        </RadixTabs.Content>

        <RadixTabs.Content value="history" className="pt-4">
          <HistoryStorage novelId={novel.id} canWrite={editable} />
        </RadixTabs.Content>

        <RadixTabs.Content value="danger" className="pt-4">
          <section
            aria-labelledby="danger-heading"
            className="flex flex-col gap-4 rounded-[var(--radius-panel)] border border-danger p-4"
          >
            <h2 id="danger-heading" className="font-semibold text-danger">
              Archive and delete
            </h2>
            <div className="flex flex-col gap-2">
              <h3 className="font-medium">{archived ? "Restore from archive" : "Archive"}</h3>
              <p className="text-ink-muted">
                {archived
                  ? "Put the novel back on your active shelf."
                  : "Hide the novel from your active shelf. Nothing is deleted; restore it at any time."}
              </p>
              {canWrite ? (
                <div>
                  {archived ? (
                    <Button
                      icon={<ArchiveRestore size={16} aria-hidden />}
                      onClick={() => {
                        void actions.novelLifecycle(novel, "unarchive").then((outcome) => {
                          if (!outcome.ok && outcome.reason === "series_inactive") setDetach(true);
                        });
                      }}
                    >
                      Restore novel
                    </Button>
                  ) : (
                    <Button
                      icon={<Archive size={16} aria-hidden />}
                      onClick={() => void actions.novelLifecycle(novel, "archive")}
                    >
                      Archive novel
                    </Button>
                  )}
                </div>
              ) : null}
            </div>
            <div className="flex flex-col gap-2 border-t border-rule pt-4">
              <h3 className="font-medium">Move to trash</h3>
              <p className="text-ink-muted">
                The novel leaves the library and can be restored from the trash. It is only deleted
                for good when you delete it permanently from the trash.
              </p>
              {canWrite ? (
                <div>
                  <ConfirmDialog
                    title={`Move “${novel.title}” to the trash?`}
                    description="You can restore it from the library's trash view."
                    confirmLabel="Move to trash"
                    danger
                    trigger={(open) => (
                      <Button
                        variant="danger"
                        icon={<Trash2 size={16} aria-hidden />}
                        onClick={open}
                      >
                        Move to trash
                      </Button>
                    )}
                    onConfirm={async () => {
                      const outcome = await actions.novelLifecycle(novel, "trash");
                      if (outcome.ok) router.push("/");
                    }}
                  />
                </div>
              ) : null}
            </div>
          </section>
        </RadixTabs.Content>
      </RadixTabs.Root>
      <DetachDialog
        target={
          detach ? { title: novel.title, seriesTitle: novel.series?.title ?? "its series" } : null
        }
        onOpenChange={setDetach}
        onConfirm={async () => {
          await actions.novelLifecycle(novel, "unarchive", true);
          setDetach(false);
        }}
      />
    </div>
  );
}

function ExportDefaultsForm({
  defaults,
  editable,
  busy,
  onSave,
}: {
  defaults: ExportDefaults;
  editable: boolean;
  busy: boolean;
  onSave: (value: ExportDefaults) => void;
}) {
  const [value, setValue] = useState(defaults);
  const toggle = (
    key: Exclude<keyof ExportDefaults, "format" | "layout" | "paper">,
    label: string,
  ) => (
    <label className="flex items-center gap-2">
      <input
        type="checkbox"
        checked={value[key]}
        onChange={(event) => {
          setValue({ ...value, [key]: event.target.checked });
        }}
      />
      {label}
    </label>
  );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(value);
      }}
    >
      <h2 className="text-base font-semibold">Export defaults</h2>
      <p className="text-ink-muted">
        What the Export dialog in Write starts with. You can still change each export.
      </p>
      <fieldset disabled={!editable} className="flex flex-col gap-3">
        <SelectField
          label="Format"
          value={value.format}
          onChange={(event) => {
            const format = EXPORT_FORMATS.find((item) => item === event.target.value);
            if (format) setValue({ ...value, format });
          }}
          options={EXPORT_FORMAT_CHOICES}
        />
        {value.format === "pdf" ? (
          <PdfPageFields
            layout={value.layout}
            paper={paperFor(value.layout, value.paper)}
            onChange={(page) => {
              setValue({ ...value, ...page });
            }}
          />
        ) : null}
        <div className="flex flex-col gap-1">
          <span className="font-medium">Include</span>
          {toggle("beats", "Scene beats")}
          {toggle("excluded", "Sections set not to export")}
          {toggle("acts", "Act titles (not Markdown or plain text)")}
          {toggle("subtitles", "Chapter subtitles (not Markdown or plain text)")}
          {toggle("summaries", "Scene summaries (not Markdown or plain text)")}
        </div>
      </fieldset>
      {editable ? (
        <div>
          <Button type="submit" variant="primary" busy={busy}>
            Save export defaults
          </Button>
        </div>
      ) : null}
    </form>
  );
}
