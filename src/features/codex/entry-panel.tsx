"use client";

import { Copy, Crop as CropIcon, ImagePlus, MoreHorizontal, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { SaveIndicator } from "@/components/ui/save-indicator.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, conflictReason, errorMessage } from "@/features/api/client.ts";
import { useCodex } from "@/features/codex/codex-context.tsx";
import { EntryAvatar, ScopeBadge } from "@/features/codex/codex-ui.tsx";
import { CropDialog, SQUARE_PICTURE, type CropRequest } from "@/features/library/cover-editor.tsx";
import {
  EntryHistory,
  MentionsTab,
  RelationsTab,
  TrackingTab,
} from "@/features/codex/entry-tabs.tsx";
import { NoteEditor } from "@/features/codex/note-editor.tsx";
import { useEntryChoices } from "@/features/codex/use-codex-data.ts";
import { useEntry, type EntrySaveState } from "@/features/codex/use-entry.ts";
import { LABEL_SWATCH } from "@/features/plan/plan-shared.tsx";
import { docToText } from "@/shared/editor/markdown.ts";
import { EMPTY_DOC, type DocJson } from "@/shared/editor/schema.ts";
import {
  CODEX_TYPE_LABEL,
  CODEX_TYPES,
  CODEX_VISIBILITIES,
  CODEX_VISIBILITY_LABEL,
  MENTION_SOURCE_LABEL,
  MENTION_SOURCES,
  type CodexType,
  type CodexVisibility,
  type EntryDto,
  type EntryLink,
  type FieldDto,
  type MentionSource,
  type ScopeImpactDto,
  type TagDto,
} from "@/shared/schemas/codex.ts";
import { COVER_ACCEPT, type Crop } from "@/shared/schemas/library.ts";
import { LABEL_COLORS, type LabelColor } from "@/shared/schemas/structure.ts";
import type { SaveState } from "@/shared/ui/save-state.ts";
import { keepPlace } from "@/features/tabs/keep-place.ts";
import { useWorkingTabs } from "@/features/tabs/tabs-context.tsx";
import { LinkedImages } from "@/features/assets/linked-images.tsx";
import { LinkedResearch } from "@/features/research/linked-research.tsx";
import { LinkedMapFeatures } from "@/features/atlas/linked-map-features.tsx";
import { LinkedEvents } from "@/features/chronology/linked-events.tsx";

// One Codex entry in the panel (CDX-002…016): Details, Research, Relations, Mentions and
// Tracking, with lifecycle, scope moves and history in its menu.

const SAVE_STATE: Record<EntrySaveState, SaveState> = {
  idle: "idle",
  saving: "saving",
  saved: "saved",
  offline: "offline",
  error: "error",
  conflict: "conflict",
};

const splitList = (value: string) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** An entry as plain text for the clipboard (CDX-018): name, kind, aliases, description, research. */
function entryText(entry: EntryDto): string {
  const head = [
    entry.name,
    [CODEX_TYPE_LABEL[entry.type], entry.category].filter(Boolean).join(" · "),
    entry.aliases.length ? `Also known as: ${entry.aliases.join(", ")}` : "",
  ].filter(Boolean);
  const description = docToText(entry.description).trim();
  const research = docToText(entry.research).trim();
  return [head.join("\n"), description, research ? `Research notes\n${research}` : ""]
    .filter(Boolean)
    .join("\n\n");
}

export function EntryPanel({
  id,
  openOn,
}: {
  id: string;
  /** Show this section; a new `ask` shows it again after the reader moved to another. */
  openOn?: { tab: string; ask: number };
}) {
  const codex = useCodex();
  const toast = useToast();
  const { changed } = codex;
  const { entry, setEntry, loadError, retry, state, message, save, reload, reloadKey } = useEntry(
    id,
    codex.readOnly,
  );
  // Opened from its working tab: back to the section and the height it was left at (ADR-151).
  const { registerView, takePlace, settled, remember } = useWorkingTabs();
  const [place] = useState(() => takePlace({ kind: "entry", id }));
  const section = useRef(openOn?.tab ?? place?.section ?? "details");
  useEffect(() => {
    if (openOn) section.current = openOn.tab;
  }, [openOn]);
  const loaded = entry !== null;
  useEffect(
    () =>
      registerView("entry", {
        place: () => {
          const main = document.querySelector("[data-panel-main]");
          return main && loaded ? { top: main.scrollTop, section: section.current } : null;
        },
      }),
    [registerView, loaded],
  );
  const top = place?.top ?? 0;
  useEffect(() => {
    if (!loaded || !place) return;
    return keepPlace({
      scroller: () => document.querySelector<HTMLElement>("[data-panel-main]"),
      target: () => top,
      onDone: settled,
    });
  }, [loaded, place, top, settled]);
  const [history, setHistory] = useState(false);
  const [moving, setMoving] = useState<ScopeImpactDto | null>(null);

  if (loadError) {
    return (
      <div className="flex flex-col items-start gap-2 p-4">
        <p role="alert" className="text-danger">
          {loadError}
        </p>
        <Button onClick={retry}>Try again</Button>
      </div>
    );
  }
  if (!entry) return <p className="p-4 text-ink-muted">Loading…</p>;
  const trashed = entry.deletedAt !== null;
  const editable = !codex.readOnly && !trashed && state !== "conflict";

  const lifecycle = async (action: "archive" | "unarchive" | "trash" | "restore") => {
    try {
      const next = await apiFetch<EntryDto>(`/codex/entries/${entry.id}/lifecycle`, {
        method: "POST",
        body: { action, expectedVersion: entry.version },
      });
      setEntry(next);
      changed();
      toast.show({
        title:
          action === "trash"
            ? `“${entry.name}” moved to the trash`
            : action === "archive"
              ? `“${entry.name}” archived`
              : `“${entry.name}” restored`,
        tone: "ok",
      });
    } catch (error) {
      toast.show({ title: errorMessage(error, "Couldn't change this entry."), tone: "danger" });
    }
  };

  const moveScope = async (confirm: boolean) => {
    const to = entry.scope.kind === "novel" ? "series" : "novel";
    try {
      const next = await apiFetch<EntryDto>(`/codex/entries/${entry.id}/scope`, {
        method: "POST",
        body: {
          expectedVersion: entry.version,
          to,
          ...(to === "novel" ? { novelId: codex.novelId } : {}),
          ...(confirm ? { confirm: "detach" } : {}),
        },
      });
      setEntry(next);
      setMoving(null);
      changed();
      toast.show({
        title: to === "series" ? "Now shared by the whole series" : "Now in this novel only",
        tone: "ok",
      });
    } catch (error) {
      if (conflictReason(error) === "confirm_required" && error instanceof ApiClientError) {
        const impact = (error.details as { impact?: ScopeImpactDto } | undefined)?.impact;
        if (impact) {
          setMoving(impact);
          return;
        }
      }
      toast.show({ title: errorMessage(error, "Couldn't move this entry."), tone: "danger" });
    }
  };

  return (
    <article aria-label={`Codex entry: ${entry.name}`} className="flex flex-col gap-3 p-4">
      <header className="flex items-start gap-2">
        <EntryAvatar type={entry.type} thumbnail={entry.thumbnail} color={entry.color} size={40} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{entry.name}</h2>
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
            {CODEX_TYPE_LABEL[entry.type]}
            {entry.category ? ` · ${entry.category}` : ""}
            {` · ${entry.wordCount.toLocaleString()} ${entry.wordCount === 1 ? "word" : "words"}`}
            <ScopeBadge scope={entry.scope} />
            {entry.archivedAt ? (
              <span className="rounded-full border border-rule px-1.5">Archived</span>
            ) : null}
            {trashed ? (
              <span className="rounded-full border border-danger px-1.5 text-danger">
                In the trash
              </span>
            ) : null}
          </p>
        </div>
        <SaveIndicator state={SAVE_STATE[state]} />
        <Menu
          label="Entry actions"
          trigger={
            <IconButton label="Entry actions" icon={<MoreHorizontal size={16} aria-hidden />} />
          }
        >
          <MenuItem
            opensDialog
            onSelect={() => {
              setHistory(true);
            }}
          >
            History…
          </MenuItem>
          <MenuItem
            icon={<Copy size={14} aria-hidden />}
            onSelect={() => {
              navigator.clipboard.writeText(entryText(entry)).then(
                () => {
                  toast.show({ title: "Entry copied", tone: "ok" });
                },
                () => {
                  toast.show({ title: "Couldn't copy to the clipboard.", tone: "danger" });
                },
              );
            }}
          >
            Copy as text
          </MenuItem>
          {codex.readOnly ? null : (
            <>
              {!trashed && codex.inSeries ? (
                <MenuItem onSelect={() => void moveScope(false)}>
                  {entry.scope.kind === "novel"
                    ? "Share with the whole series"
                    : "Keep in this novel only"}
                </MenuItem>
              ) : null}
              <MenuSeparator />
              {trashed ? (
                <MenuItem onSelect={() => void lifecycle("restore")}>
                  Restore from the trash
                </MenuItem>
              ) : (
                <>
                  <MenuItem
                    onSelect={() => void lifecycle(entry.archivedAt ? "unarchive" : "archive")}
                  >
                    {entry.archivedAt ? "Unarchive" : "Archive"}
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
      {state === "conflict" || state === "error" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-warn bg-surface px-3 py-2 text-xs"
        >
          <span className="flex-1">{message}</span>
          {state === "conflict" ? <Button onClick={reload}>Load the newer version</Button> : null}
        </div>
      ) : null}
      {state === "offline" ? (
        <p role="status" className="text-xs text-warn">
          Not saved yet. Your changes are kept on this device and will be sent again.
        </p>
      ) : null}
      {trashed ? (
        <p className="text-xs text-ink-muted">
          This entry is in the trash. It is hidden from lists, highlighting and links until
          restored. To delete it for good, use the novel&apos;s Settings → History and storage.
        </p>
      ) : null}
      <Tabs
        label="Entry sections"
        {...(openOn ? { openOn } : {})}
        {...(place?.section ? { defaultValue: place.section } : {})}
        onChange={(value) => {
          section.current = value;
          remember();
        }}
        tabs={[
          {
            value: "details",
            label: "Details",
            content: (
              <DetailsTab
                key={`d${String(reloadKey)}`}
                entry={entry}
                editable={editable}
                save={save}
                setEntry={setEntry}
              />
            ),
          },
          {
            value: "research",
            label: "Research",
            content: (
              <div className="flex flex-col gap-5">
                <ResearchTab
                  key={`r${String(reloadKey)}`}
                  entry={entry}
                  editable={editable}
                  save={save}
                />
                <LinkedResearch
                  novelId={codex.novelId}
                  target={{ entryId: entry.id }}
                  canWrite={editable}
                  label={entry.name}
                />
              </div>
            ),
          },
          {
            value: "relations",
            label: "Relations",
            content: <RelationsTab entry={entry} editable={editable} />,
          },
          {
            value: "events",
            label: "Events",
            content: (
              <LinkedEvents
                novelId={codex.novelId}
                target={{ entryId: entry.id }}
                canWrite={editable}
                label={entry.name}
                heading="Events"
              />
            ),
          },
          {
            value: "maps",
            label: "On maps",
            content: (
              <LinkedMapFeatures
                novelId={codex.novelId}
                target={{ entryId: entry.id }}
                label={entry.name}
              />
            ),
          },
          {
            value: "images",
            label: "Images",
            content: (
              <LinkedImages
                novelId={codex.novelId}
                target={{ entryId: entry.id }}
                canWrite={editable}
                label={entry.name}
              />
            ),
          },
          { value: "mentions", label: "Mentions", content: <MentionsTab entry={entry} /> },
          {
            value: "tracking",
            label: "Tracking",
            content: <TrackingTab entry={entry} editable={editable} />,
          },
        ]}
      />
      <EntryHistory
        open={history}
        onOpenChange={setHistory}
        entry={entry}
        readOnly={codex.readOnly}
        onRestored={(next) => {
          setEntry(next);
          changed();
          reload();
        }}
      />
      <Dialog
        open={moving !== null}
        onOpenChange={(open) => {
          if (!open) setMoving(null);
        }}
        title="Keep this entry in this novel only?"
        description="Links from other books of the series can't stay. These will be removed; story changes are archived, not deleted, and the entry's current state is kept in its history."
      >
        {moving ? <ImpactList impact={moving} /> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setMoving(null);
            }}
          >
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void moveScope(true)}>
            Move and remove these links
          </Button>
        </div>
      </Dialog>
    </article>
  );
}

function ImpactList({ impact }: { impact: ScopeImpactDto }) {
  const rows: [string, string[]][] = [
    ["Story changes anchored in other books", impact.progressions.map((p) => p.anchor.label)],
    ["Scene references", impact.references.map((r) => r.label)],
    ["Point of view in", impact.povScenes.map((s) => s.label)],
    ["Relations", impact.relations.map((r) => r.otherName)],
  ];
  return (
    <ul className="flex flex-col gap-2 text-control">
      {rows
        .filter(([, items]) => items.length > 0)
        .map(([label, items]) => (
          <li key={label}>
            <span className="font-medium">{label}:</span> {items.join("; ")}
          </li>
        ))}
      {impact.fieldValues > 0 ? (
        <li>{impact.fieldValues} field value(s) that point across books</li>
      ) : null}
    </ul>
  );
}

type Save = ReturnType<typeof useEntry>["save"];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-label font-semibold tracking-wide text-ink-muted uppercase">{title}</h3>
      {children}
    </section>
  );
}

function DetailsTab({
  entry,
  editable,
  save,
  setEntry,
}: {
  entry: EntryDto;
  editable: boolean;
  save: Save;
  setEntry: (entry: EntryDto) => void;
}) {
  const [name, setName] = useState(entry.name);
  const [category, setCategory] = useState(entry.category);
  const [aliases, setAliases] = useState(entry.aliases.join(", "));
  const [exclusions, setExclusions] = useState(entry.exclusions.join(", "));
  const description = useRef<DocJson>(entry.description);

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Name"
          value={name}
          maxLength={200}
          disabled={!editable}
          onChange={(event) => {
            setName(event.target.value);
          }}
          onBlur={() => {
            if (name.trim() && name.trim() !== entry.name) save({ name: name.trim() });
          }}
        />
        <SelectField
          label="Type"
          value={entry.type}
          disabled={!editable}
          onChange={(event) => {
            save({ type: event.target.value as CodexType });
          }}
          options={CODEX_TYPES.map((t) => ({ value: t, label: CODEX_TYPE_LABEL[t] }))}
        />
        <TextField
          label="Category"
          value={category}
          maxLength={80}
          disabled={!editable}
          hint="Optional, for your own grouping."
          onChange={(event) => {
            setCategory(event.target.value);
          }}
          onBlur={() => {
            if (category.trim() !== entry.category) save({ category: category.trim() });
          }}
        />
        <SelectField
          label="Colour"
          value={entry.color ?? ""}
          disabled={!editable}
          onChange={(event) => {
            save({ color: (event.target.value || null) as LabelColor | null });
          }}
          options={[
            { value: "", label: "None" },
            ...LABEL_COLORS.map((c) => ({
              value: c,
              label: `${c.charAt(0).toUpperCase()}${c.slice(1)}`,
            })),
          ]}
        />
      </div>
      <TextField
        label="Aliases"
        hint="Other names to recognise in the text, separated by commas."
        value={aliases}
        disabled={!editable}
        onChange={(event) => {
          setAliases(event.target.value);
        }}
        onBlur={() => {
          const list = splitList(aliases);
          if (list.join("\u0000") !== entry.aliases.join("\u0000")) save({ aliases: list });
        }}
      />
      <Section title="Description">
        <NoteEditor
          initial={entry.description}
          label={`Description of ${entry.name}`}
          placeholder="Who or what is this? Appearance, history, personality…"
          editable={editable}
          onChange={(doc) => {
            description.current = doc;
            save({ description: doc }, { delay: true });
          }}
        />
      </Section>
      <CustomFields entry={entry} editable={editable} save={save} />
      <Tags entry={entry} editable={editable} save={save} />
      <Thumbnail entry={entry} editable={editable} save={save} setEntry={setEntry} />
      <Section title="Mention detection">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={entry.trackingEnabled}
            disabled={!editable}
            onChange={(event) => {
              save({ trackingEnabled: event.target.checked });
            }}
          />
          Highlight and count mentions of this entry
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={entry.caseSensitive}
            disabled={!editable}
            onChange={(event) => {
              save({ caseSensitive: event.target.checked });
            }}
          />
          Match capitalisation exactly
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={entry.pluralize}
            disabled={!editable}
            onChange={(event) => {
              save({ pluralize: event.target.checked });
            }}
          />
          Also match simple plurals (Mira → Miras)
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-xs text-ink-muted">Look for it in</legend>
          {MENTION_SOURCES.map((source) => (
            <label key={source} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={entry.trackIn.includes(source)}
                disabled={!editable}
                onChange={(event) => {
                  const next: MentionSource[] = event.target.checked
                    ? [...entry.trackIn, source]
                    : entry.trackIn.filter((s) => s !== source);
                  save({ trackIn: next });
                }}
              />
              {MENTION_SOURCE_LABEL[source]}
            </label>
          ))}
        </fieldset>
        <TextField
          label="Don't count inside"
          hint="Phrases that contain a name but aren't this entry, separated by commas (e.g. “Mira Street”)."
          value={exclusions}
          disabled={!editable}
          onChange={(event) => {
            setExclusions(event.target.value);
          }}
          onBlur={() => {
            const list = splitList(exclusions);
            if (list.join("\u0000") !== entry.exclusions.join("\u0000")) save({ exclusions: list });
          }}
        />
      </Section>
      <Section title="AI context">
        <SelectField
          label="Include this entry for AI"
          hint="Stored now; used when optional AI features arrive. Writing never needs AI."
          value={entry.aiVisibility}
          disabled={!editable}
          onChange={(event) => {
            save({ aiVisibility: event.target.value as CodexVisibility });
          }}
          options={CODEX_VISIBILITIES.map((v) => ({ value: v, label: CODEX_VISIBILITY_LABEL[v] }))}
        />
      </Section>
    </div>
  );
}

function useFields(): FieldDto[] {
  const { novelId, revision } = useCodex();
  const [fields, setFields] = useState<FieldDto[]>([]);
  useEffect(() => {
    let live = true;
    apiFetch<FieldDto[]>(`/novels/${novelId}/codex/fields`)
      .then((list) => {
        if (live) setFields(list);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [novelId, revision]);
  return fields;
}

function CustomFields({
  entry,
  editable,
  save,
}: {
  entry: EntryDto;
  editable: boolean;
  save: Save;
}) {
  const all = useFields();
  const choices = useEntryChoices();
  const fields = all.filter(
    (field) =>
      field.archivedAt === null &&
      (field.appliesTo.length === 0 || field.appliesTo.includes(entry.type)) &&
      (entry.scope.kind === "novel" || field.scope.kind === "series"),
  );
  if (fields.length === 0) return null;
  const setValue = (fieldId: string, value: unknown, delay = false) => {
    save({ fields: { [fieldId]: value } }, { delay });
  };
  return (
    <Section title="Fields">
      {fields.map((field) => {
        const value = entry.fields[field.id];
        if (field.kind === "choice") {
          return (
            <SelectField
              key={field.id}
              label={field.label}
              value={typeof value === "string" ? value : ""}
              disabled={!editable}
              onChange={(event) => {
                setValue(field.id, event.target.value || null);
              }}
              options={[
                { value: "", label: "—" },
                ...field.options.map((o) => ({ value: o.id, label: o.label })),
              ]}
            />
          );
        }
        if (field.kind === "entry_ref") {
          const allowed = choices.filter(
            (choice) =>
              choice.id !== entry.id &&
              (entry.scope.kind === "novel" || choice.scope.kind === "series"),
          );
          return (
            <SelectField
              key={field.id}
              label={field.label}
              value={typeof value === "string" ? value : ""}
              disabled={!editable}
              onChange={(event) => {
                setValue(field.id, event.target.value || null);
              }}
              options={[
                { value: "", label: "—" },
                ...allowed.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          );
        }
        if (field.kind === "rich_text") {
          return (
            <div key={field.id} className="flex flex-col gap-1">
              <span className="font-medium">{field.label}</span>
              <NoteEditor
                initial={(value as DocJson | undefined) ?? EMPTY_DOC}
                label={field.label}
                placeholder=""
                editable={editable}
                toolbar={false}
                onChange={(doc) => {
                  setValue(field.id, doc, true);
                }}
              />
            </div>
          );
        }
        return (
          <TextValue
            key={field.id}
            label={field.label}
            value={typeof value === "string" ? value : ""}
            editable={editable}
            onCommit={(text) => {
              setValue(field.id, text || null);
            }}
          />
        );
      })}
    </Section>
  );
}

function TextValue({
  label,
  value,
  editable,
  onCommit,
}: {
  label: string;
  value: string;
  editable: boolean;
  onCommit: (text: string) => void;
}) {
  const [text, setText] = useState(value);
  return (
    <TextField
      label={label}
      value={text}
      maxLength={500}
      disabled={!editable}
      onChange={(event) => {
        setText(event.target.value);
      }}
      onBlur={() => {
        if (text.trim() !== value) onCommit(text.trim());
      }}
    />
  );
}

function Tags({ entry, editable, save }: { entry: EntryDto; editable: boolean; save: Save }) {
  const [tags, setTags] = useState<TagDto[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    apiFetch<TagDto[]>("/codex/tags")
      .then((list) => {
        if (live) setTags(list);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const toggle = (id: string) => {
    save({
      tagIds: entry.tagIds.includes(id)
        ? entry.tagIds.filter((t) => t !== id)
        : [...entry.tagIds, id],
    });
  };
  return (
    <Section title="Tags">
      <div className="flex flex-wrap gap-1.5">
        {tags.length === 0 ? <span className="text-xs text-ink-muted">No tags yet.</span> : null}
        {tags.map((tag) => {
          const on = entry.tagIds.includes(tag.id);
          return (
            <button
              key={tag.id}
              type="button"
              aria-pressed={on}
              disabled={!editable}
              onClick={() => {
                toggle(tag.id);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-rule px-2 py-0.5 text-xs aria-pressed:bg-accent-wash aria-pressed:text-ink"
            >
              <span
                aria-hidden
                className="size-2 rounded-full"
                style={{ background: LABEL_SWATCH[tag.color] }}
              />
              {tag.name}
            </button>
          );
        })}
      </div>
      {editable ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) return;
            setError(null);
            apiFetch<TagDto>("/codex/tags", { method: "POST", body: { name: name.trim() } })
              .then((tag) => {
                setTags((list) => [...list, tag].sort((a, b) => a.name.localeCompare(b.name)));
                setName("");
                save({ tagIds: [...entry.tagIds, tag.id] });
              })
              .catch((failure: unknown) => {
                setError(errorMessage(failure, "Couldn't add the tag."));
              });
          }}
        >
          <label className="sr-only" htmlFor={`tag-${entry.id}`}>
            New tag
          </label>
          <input
            id={`tag-${entry.id}`}
            value={name}
            maxLength={40}
            placeholder="New tag"
            onChange={(event) => {
              setName(event.target.value);
            }}
            className="h-7 w-32 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2 text-xs"
          />
          <Button type="submit" disabled={!name.trim()}>
            Add
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </Section>
  );
}

function Thumbnail({
  entry,
  editable,
  save,
  setEntry,
}: {
  entry: EntryDto;
  editable: boolean;
  save: Save;
  setEntry: (entry: EntryDto) => void;
}) {
  const { changed } = useCodex();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [request, setRequest] = useState<CropRequest | null>(null);

  useEffect(() => {
    const src = request?.file ? request.src : null;
    return () => {
      if (src) URL.revokeObjectURL(src);
    };
  }, [request]);

  // The crop dialog chooses the square; the server checks it again (CDX-002).
  const saveCrop = async (crop: Crop, altText: string) => {
    const file = request?.file ?? null;
    let next: EntryDto;
    if (file) {
      const form = new FormData();
      form.set("file", file);
      form.set("expectedVersion", String(entry.version));
      form.set("crop", JSON.stringify(crop));
      if (altText) form.set("altText", altText);
      next = await apiFetch<EntryDto>(`/codex/entries/${entry.id}/thumbnail`, {
        method: "PUT",
        body: form,
      });
    } else {
      next = await apiFetch<EntryDto>(`/codex/entries/${entry.id}/thumbnail`, {
        method: "PATCH",
        body: { expectedVersion: entry.version, crop, altText },
      });
    }
    setRequest(null);
    setEntry(next);
    changed();
  };

  return (
    <Section title="Picture">
      <div className="flex items-center gap-3">
        <EntryAvatar type={entry.type} thumbnail={entry.thumbnail} color={entry.color} size={56} />
        {editable ? (
          <div className="flex gap-2">
            <Button
              icon={<ImagePlus size={14} aria-hidden />}
              onClick={() => {
                input.current?.click();
              }}
            >
              {entry.thumbnail ? "Replace" : "Add picture"}
            </Button>
            {entry.thumbnailAssetId ? (
              <Button
                variant="ghost"
                icon={<CropIcon size={14} aria-hidden />}
                onClick={() => {
                  setError(null);
                  setRequest({
                    src: `/api/v1/assets/${entry.thumbnailAssetId ?? ""}/original`,
                    file: null,
                    initial: entry.thumbnailCrop,
                    altText: entry.thumbnailAlt,
                  });
                }}
              >
                Adjust crop
              </Button>
            ) : null}
            {entry.thumbnail ? (
              <Button
                variant="ghost"
                icon={<X size={14} aria-hidden />}
                onClick={() => {
                  save({ thumbnailAssetId: null });
                }}
              >
                Remove
              </Button>
            ) : null}
            <input
              ref={input}
              type="file"
              accept={COVER_ACCEPT.join(",")}
              className="sr-only"
              aria-label="Choose a picture"
              tabIndex={-1}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                  setError(null);
                  setRequest({
                    src: URL.createObjectURL(file),
                    file,
                    initial: null,
                    altText: entry.thumbnailAlt,
                  });
                }
              }}
            />
          </div>
        ) : null}
      </div>
      <p className="text-xs text-ink-muted">
        JPEG, PNG or WebP, cropped to a square. Stored only on this server.
      </p>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {request ? (
        <CropDialog
          request={request}
          shape={SQUARE_PICTURE}
          onCancel={() => {
            setRequest(null);
          }}
          onSave={saveCrop}
        />
      ) : null}
    </Section>
  );
}

function ResearchTab({
  entry,
  editable,
  save,
}: {
  entry: EntryDto;
  editable: boolean;
  save: Save;
}) {
  const [links, setLinks] = useState<EntryLink[]>(entry.links);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const commit = (next: EntryLink[]) => {
    setLinks(next);
    save({ links: next });
  };
  return (
    <div className="flex flex-col gap-5">
      <Section title="Research notes">
        <NoteEditor
          initial={entry.research}
          label={`Research notes for ${entry.name}`}
          placeholder="Sources, quotes, reference material…"
          editable={editable}
          onChange={(doc) => {
            save({ research: doc }, { delay: true });
          }}
        />
      </Section>
      <Section title="Links">
        {links.length === 0 ? <p className="text-xs text-ink-muted">No links.</p> : null}
        <ul className="flex flex-col gap-1">
          {links.map((link, index) => (
            <li key={`${link.url}-${String(index)}`} className="flex items-center gap-2">
              <a
                href={link.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="min-w-0 flex-1 truncate text-accent-strong underline"
              >
                {link.label || link.url}
              </a>
              {editable ? (
                <IconButton
                  label={`Remove link ${link.label || link.url}`}
                  icon={<X size={14} aria-hidden />}
                  onClick={() => {
                    commit(links.filter((_, i) => i !== index));
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
        {editable ? (
          <form
            className="grid gap-2 sm:grid-cols-[1fr_1.5fr_auto] sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              if (!/^https?:\/\//i.test(url.trim())) return;
              commit([...links, { label: label.trim(), url: url.trim() }]);
              setLabel("");
              setUrl("");
            }}
          >
            <TextField
              label="Label"
              value={label}
              maxLength={120}
              onChange={(event) => {
                setLabel(event.target.value);
              }}
            />
            <TextField
              label="Web address"
              type="url"
              placeholder="https://"
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
              }}
            />
            <Button type="submit" disabled={!/^https?:\/\//i.test(url.trim())}>
              Add link
            </Button>
          </form>
        ) : null}
        <p className="text-xs text-ink-muted">
          Links open in a new tab; nothing is fetched by the server.
        </p>
      </Section>
    </div>
  );
}
