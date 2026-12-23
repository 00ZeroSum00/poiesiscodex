"use client";

import { X } from "lucide-react";
import { useEffect, useId, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import {
  ApiClientError,
  apiFetch,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import {
  DateFields,
  dateOfDraft,
  draftOfDate,
  type DateDraft,
} from "@/features/chronology/date-fields.tsx";
import { useEntryChoices } from "@/features/codex/use-codex-data.ts";
import {
  GREGORIAN,
  formatRange,
  rangeProblem,
  type Calendar,
  type StoryDate,
} from "@/shared/chronology/calendar.ts";
import {
  CERTAINTIES,
  CERTAINTY_LABEL,
  EVENT_KINDS,
  EVENT_KIND_LABEL,
  type CalendarDto,
  type EventDto,
  type EventKind,
} from "@/shared/schemas/chronology.ts";
import {
  LABEL_COLORS,
  LABEL_COLOR_NAME,
  type LabelColor,
  type StructureDto,
} from "@/shared/schemas/structure.ts";

// Add or edit a story event (P14-03, ADR-128): title, kind, calendar, a date or a range in
// that calendar's own terms, certainty, colour, linked entries and scenes, and notes. The
// server checks everything again; a change made elsewhere first is never overwritten.

/** A stored calendar for the date engine. */
export function toCalendar(dto: CalendarDto): Calendar {
  return { id: dto.id, name: dto.name, gregorian: false, months: dto.months, eras: dto.eras };
}

export function calendarFor(calendars: CalendarDto[], id: string | null): Calendar {
  const found = id === null ? undefined : calendars.find((c) => c.id === id);
  return found ? toCalendar(found) : GREGORIAN;
}

/** Scenes of a novel in story order, named with their chapter. */
export function useSceneChoices(novelId: string): { id: string; label: string }[] {
  const [scenes, setScenes] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    let live = true;
    apiFetch<StructureDto>(`/novels/${novelId}/structure`)
      .then((structure) => {
        if (!live) return;
        setScenes(
          structure.acts.flatMap((act) =>
            act.chapters.flatMap((chapter) =>
              chapter.scenes.map((scene) => ({
                id: scene.id,
                label: `${chapter.title || "Untitled chapter"}: ${scene.title || "Untitled scene"}`,
              })),
            ),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [novelId]);
  return scenes;
}

export interface EventDialogProps {
  novelId: string;
  series: { id: string; title: string } | null;
  calendars: CalendarDto[];
  /** The event to edit; null to add one. */
  event: EventDto | null;
  /** For a new event: links to start with (from a scene or an entry). */
  preset?: { entryIds?: string[]; sceneIds?: string[] };
  onClose: () => void;
  onSaved: (event: EventDto) => void;
  /** The event was changed elsewhere: nothing was saved. */
  onStale: () => void;
}

export function EventDialog({
  novelId,
  series,
  calendars,
  event,
  preset,
  onClose,
  onSaved,
  onStale,
}: EventDialogProps) {
  const formId = useId();
  const entries = useEntryChoices();
  const scenes = useSceneChoices(novelId);
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [title, setTitle] = useState(event?.title ?? "");
  const [kind, setKind] = useState<EventKind>(event?.kind ?? "event");
  const [scope, setScope] = useState<"novel" | "series">("novel");
  const [calendarId, setCalendarId] = useState<string | null>(event?.calendarId ?? null);
  const calendar = calendarFor(calendars, calendarId);
  const [start, setStart] = useState<DateDraft>(() => draftOfDate(calendar, event?.start ?? null));
  const [ranged, setRanged] = useState(Boolean(event?.end));
  const [end, setEnd] = useState<DateDraft>(() =>
    draftOfDate(calendar, event?.end ?? event?.start ?? null),
  );
  const [certainty, setCertainty] = useState(event?.certainty ?? "exact");
  const [color, setColor] = useState<LabelColor | "">(event?.color ?? "");
  const [entryIds, setEntryIds] = useState<string[]>(
    event?.entries.map((e) => e.id) ?? preset?.entryIds ?? [],
  );
  const [sceneIds, setSceneIds] = useState<string[]>(
    event?.scenes.map((s) => s.id) ?? preset?.sceneIds ?? [],
  );
  const [notes, setNotes] = useState(event?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startResult = dateOfDraft(calendar, start);
  const endResult = ranged ? dateOfDraft(calendar, end) : null;
  const startDate = "date" in startResult ? startResult.date : null;
  const endDate = endResult && "date" in endResult ? endResult.date : null;
  const range = startDate && endDate ? rangeProblem(calendar, startDate, endDate) : null;
  const ready =
    title.trim() !== "" && startDate !== null && (!ranged || endDate !== null) && range === null;

  // Calendars to offer: live ones, plus the event's own even if archived since.
  const offered = calendars.filter((c) => c.archivedAt === null || c.id === event?.calendarId);
  const entryById = new Map(entries.map((e) => [e.id, e]));
  const sceneById = new Map(scenes.map((s) => [s.id, s]));
  const linkedEntryName = (id: string) =>
    entryById.get(id)?.name ?? event?.entries.find((e) => e.id === id)?.name ?? "Unavailable entry";
  const linkedSceneName = (id: string) =>
    sceneById.get(id)?.label ??
    event?.scenes.find((s) => s.id === id)?.title ??
    "Scene in another book";

  function changeCalendar(next: string) {
    const id = next === "gregorian" ? null : next;
    const nextCalendar = calendarFor(calendars, id);
    setCalendarId(id);
    // Dates don't carry over between calendars: start again in the new one.
    setStart(draftOfDate(nextCalendar, null));
    setEnd(draftOfDate(nextCalendar, null));
  }

  async function save(submit: SubmitEvent<HTMLFormElement>) {
    submit.preventDefault();
    if (startDate === null || !ready) return;
    setBusy(true);
    setError(null);
    const body = {
      title: title.trim(),
      kind,
      calendarId,
      start: startDate,
      end: ranged ? endDate : null,
      certainty,
      color: color || null,
      notes: notes.trim(),
      entryIds,
      sceneIds,
    };
    try {
      const saved = event
        ? await apiFetch<EventDto>(`/events/${event.id}`, {
            method: "PATCH",
            body: { ...body, expectedVersion: event.version },
          })
        : await apiFetch<EventDto>(`/novels/${novelId}/events`, {
            method: "POST",
            body: { ...body, scope },
            headers: { "idempotency-key": idempotencyKey },
          });
      onSaved(saved);
    } catch (failure) {
      if (failure instanceof ApiClientError && failure.code === "version_conflict") onStale();
      else setError(errorMessage(failure, "The event could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  const preview: StoryDate | null = startDate;
  return (
    <Dialog
      open
      wide
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={event ? `Edit “${event.title}”` : "Add an event"}
      description="Something that happens in your story's world, at a date in story time. Its place on the timeline comes from the date, never from the manuscript."
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => void save(e)}>
        <TextField
          label="Title"
          value={title}
          maxLength={200}
          required
          onChange={(e) => {
            setTitle(e.target.value);
          }}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Kind"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as EventKind);
            }}
            options={EVENT_KINDS.map((value) => ({ value, label: EVENT_KIND_LABEL[value] }))}
          />
          <SelectField
            label="Calendar"
            value={calendarId ?? "gregorian"}
            onChange={(e) => {
              changeCalendar(e.target.value);
            }}
            options={[
              { value: "gregorian", label: "Gregorian" },
              ...offered.map((c) => ({
                value: c.id,
                label: c.archivedAt ? `${c.name} (archived)` : c.name,
              })),
            ]}
          />
        </div>
        <DateFields
          calendar={calendar}
          legend={ranged ? "Starts" : "Date"}
          draft={start}
          onChange={setStart}
          problem={"problem" in startResult ? startResult.problem : null}
        />
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={ranged}
            onChange={(e) => {
              setRanged(e.target.checked);
              if (e.target.checked) setEnd(start);
            }}
          />
          It lasts a while (a range)
        </label>
        {ranged ? (
          <DateFields
            calendar={calendar}
            legend="Ends"
            draft={end}
            onChange={setEnd}
            problem={endResult && "problem" in endResult ? endResult.problem : range}
          />
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label="How certain"
            value={certainty}
            onChange={(e) => {
              setCertainty(e.target.value as (typeof CERTAINTIES)[number]);
            }}
            options={CERTAINTIES.map((value) => ({ value, label: CERTAINTY_LABEL[value] }))}
          />
          <SelectField
            label="Colour"
            value={color}
            onChange={(e) => {
              setColor(e.target.value as LabelColor | "");
            }}
            options={[
              { value: "", label: "None" },
              ...LABEL_COLORS.map((value) => ({ value, label: LABEL_COLOR_NAME[value] })),
            ]}
          />
        </div>
        {!event && series ? (
          <SelectField
            label="Belongs to"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value === "series" ? "series" : "novel");
            }}
            options={[
              { value: "novel", label: "This novel" },
              { value: "series", label: `Every book in ${series.title}` },
            ]}
          />
        ) : null}
        <p aria-live="polite" className="text-ink-muted">
          {preview
            ? `Shown as “${formatRange(calendar, preview, ranged ? endDate : null, certainty)}”.`
            : "Enter a date to see how it is shown."}
        </p>

        <LinkPicker
          legend="Codex entries"
          noun="entry"
          chosen={entryIds}
          nameOf={linkedEntryName}
          choices={entries
            .filter((e) => !e.archivedAt && !entryIds.includes(e.id))
            .map((e) => ({ id: e.id, label: e.name }))}
          onChange={setEntryIds}
        />
        <LinkPicker
          legend="Scenes"
          noun="scene"
          chosen={sceneIds}
          nameOf={linkedSceneName}
          choices={scenes.filter((s) => !sceneIds.includes(s.id))}
          onChange={setSceneIds}
        />
        <TextAreaField
          label="Notes"
          rows={3}
          maxLength={5000}
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value);
          }}
        />
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!ready}>
            {event ? "Save event" : "Add event"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function LinkPicker({
  legend,
  noun,
  chosen,
  nameOf,
  choices,
  onChange,
}: {
  legend: string;
  noun: string;
  chosen: string[];
  nameOf: (id: string) => string;
  choices: { id: string; label: string }[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="font-medium">{legend}</legend>
      {chosen.length > 0 ? (
        <ul aria-label={`Linked ${legend.toLowerCase()}`} className="flex flex-wrap gap-1.5">
          {chosen.map((id) => (
            <li
              key={id}
              className="inline-flex items-center gap-1 rounded-full border border-rule py-0.5 pr-1 pl-2 text-xs"
            >
              {nameOf(id)}
              <button
                type="button"
                aria-label={`Unlink ${nameOf(id)}`}
                className="rounded-full p-0.5 text-ink-muted hover:text-danger"
                onClick={() => {
                  onChange(chosen.filter((value) => value !== id));
                }}
              >
                <X size={12} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <SelectField
        label={`Link ${legend === "Scenes" ? "a scene" : "an entry"}`}
        hideLabel
        value=""
        onChange={(e) => {
          if (e.target.value) onChange([...chosen, e.target.value]);
        }}
        options={[
          {
            value: "",
            label: choices.length
              ? `Link ${noun === "scene" ? "a scene" : "an entry"}…`
              : `No ${noun === "scene" ? "scenes" : "entries"} to link`,
          },
          ...choices.map((c) => ({ value: c.id, label: c.label })),
        ]}
      />
    </fieldset>
  );
}
