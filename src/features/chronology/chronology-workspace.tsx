"use client";

import { Segmented } from "@/components/ui/segmented.tsx";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { EventDialog, useSceneChoices } from "@/features/chronology/event-dialog.tsx";
import { EventTable, EventTimeline, type Show } from "@/features/chronology/event-list.tsx";
import { useEntryChoices } from "@/features/codex/use-codex-data.ts";
import {
  CERTAINTIES,
  CERTAINTY_LABEL,
  EVENT_KINDS,
  EVENT_KIND_LABEL,
  type CalendarDto,
  type EventDto,
} from "@/shared/schemas/chronology.ts";

// World → Chronology (P14-03, ADR-128, EXN-003): the story's events in story-time order,
// independent of the manuscript. A timeline (calendar → era → year) and a table with the
// same events; filters; add, edit, archive, trash and delete permanently.

export const WORLD_TOOLS = [
  { slug: "chronology", label: "Chronology" },
  { slug: "atlas", label: "Atlas" },
  { slug: "graph", label: "Graph" },
  { slug: "family", label: "Family trees" },
] as const;

export function WorldNav({ novelId, current }: { novelId: string; current: string }) {
  return (
    <nav aria-label="World tools" className="flex flex-wrap gap-1 border-b border-rule">
      {WORLD_TOOLS.map((tool) => (
        <Link
          key={tool.slug}
          href={`/novels/${novelId}/world/${tool.slug}`}
          aria-current={tool.slug === current ? "page" : undefined}
          className={
            tool.slug === current
              ? "-mb-px border-b-2 border-accent px-3 py-2 text-ink"
              : "-mb-px border-b-2 border-transparent px-3 py-2 text-ink-muted hover:text-ink"
          }
        >
          {tool.label}
        </Link>
      ))}
    </nav>
  );
}

/** Calendars visible from a novel (for dates and the calendar filter). */
export function useCalendars(novelId: string): CalendarDto[] {
  const [calendars, setCalendars] = useState<CalendarDto[]>([]);
  useEffect(() => {
    let live = true;
    apiFetch<CalendarDto[]>(`/novels/${novelId}/calendars`)
      .then((list) => {
        if (live) setCalendars(list);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [novelId]);
  return calendars;
}

interface Filters {
  calendar: string;
  kind: string;
  certainty: string;
  entryId: string;
  sceneId: string;
  show: Show;
}

const NO_FILTERS: Filters = {
  calendar: "",
  kind: "",
  certainty: "",
  entryId: "",
  sceneId: "",
  show: "active",
};

export function ChronologyWorkspace({
  novelId,
  series,
  canWrite,
}: {
  novelId: string;
  series: { id: string; title: string } | null;
  canWrite: boolean;
}) {
  const toast = useToast();
  const calendars = useCalendars(novelId);
  const entries = useEntryChoices();
  const scenes = useSceneChoices(novelId);
  const [events, setEvents] = useState<EventDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<"timeline" | "table">("timeline");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [editing, setEditing] = useState<EventDto | "new" | null>(null);

  const query = new URLSearchParams(
    Object.entries(filters).filter(
      ([key, value]) => value !== "" && !(key === "show" && value === "active"),
    ),
  ).toString();

  // Only the latest request may fill the list: an older answer (for other filters, or from
  // before an action) arriving late must not replace it.
  // A reload started by an action that finishes after the filters changed uses the filters
  // shown now, not the ones from when the action began.
  const latest = useRef(0);
  const currentQuery = useRef(query);
  const load = useCallback(() => {
    const request = ++latest.current;
    const wanted = currentQuery.current;
    apiFetch<EventDto[]>(`/novels/${novelId}/events${wanted ? `?${wanted}` : ""}`)
      .then((list) => {
        if (request !== latest.current) return;
        setEvents(list);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (request !== latest.current) return;
        setLoadError(errorMessage(error, "The events could not be loaded."));
      });
  }, [novelId]);

  useEffect(() => {
    currentQuery.current = query;
    load();
  }, [load, query]);

  const set = (patch: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  };
  const filtered = query !== "" && query !== `show=${filters.show}`;
  const editable = canWrite && filters.show !== "trash";

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-title font-semibold">Chronology</h1>
        <p className="max-w-prose text-ink-muted">
          What happens in your story’s world, in story-time order. Moving scenes in the manuscript
          never changes it.
        </p>
      </div>
      <WorldNav novelId={novelId} current="chronology" />

      <div className="flex flex-wrap items-end gap-3">
        <Segmented
          legend="View"
          name="chronology-view"
          value={view}
          onChange={setView}
          options={[
            { value: "timeline", label: "Timeline" },
            { value: "table", label: "Table" },
          ]}
        />
        {canWrite && filters.show === "active" ? (
          <Button
            variant="primary"
            className="ml-auto"
            icon={<Plus size={14} aria-hidden />}
            onClick={() => {
              setEditing("new");
            }}
          >
            Add event
          </Button>
        ) : null}
      </div>

      <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <legend className="sr-only">Filters</legend>
        <SelectField
          label="Calendar"
          value={filters.calendar}
          onChange={(e) => {
            set({ calendar: e.target.value });
          }}
          options={[
            { value: "", label: "All calendars" },
            { value: "gregorian", label: "Gregorian" },
            ...calendars.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
        <SelectField
          label="Kind"
          value={filters.kind}
          onChange={(e) => {
            set({ kind: e.target.value });
          }}
          options={[
            { value: "", label: "All kinds" },
            ...EVENT_KINDS.map((value) => ({ value, label: EVENT_KIND_LABEL[value] })),
          ]}
        />
        <SelectField
          label="Codex entry"
          value={filters.entryId}
          onChange={(e) => {
            set({ entryId: e.target.value });
          }}
          options={[
            { value: "", label: "Any entry" },
            ...entries.map((entry) => ({ value: entry.id, label: entry.name })),
          ]}
        />
        <SelectField
          label="Scene"
          value={filters.sceneId}
          onChange={(e) => {
            set({ sceneId: e.target.value });
          }}
          options={[
            { value: "", label: "Any scene" },
            ...scenes.map((scene) => ({ value: scene.id, label: scene.label })),
          ]}
        />
        <SelectField
          label="Certainty"
          value={filters.certainty}
          onChange={(e) => {
            set({ certainty: e.target.value });
          }}
          options={[
            { value: "", label: "Any" },
            ...CERTAINTIES.map((value) => ({ value, label: CERTAINTY_LABEL[value] })),
          ]}
        />
        <SelectField
          label="Show"
          value={filters.show}
          onChange={(e) => {
            set({ show: e.target.value as Show });
          }}
          options={[
            { value: "active", label: "Events in use" },
            { value: "archived", label: "Archived" },
            { value: "trash", label: "Trash" },
          ]}
        />
      </fieldset>

      <div aria-live="polite">
        {loadError ? (
          <p role="alert" className="text-danger">
            {loadError}{" "}
            <Button variant="ghost" onClick={load}>
              Try again
            </Button>
          </p>
        ) : events === null ? (
          <p className="text-ink-muted">Loading events…</p>
        ) : events.length === 0 ? (
          <div className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-dashed border-rule p-4 text-ink-muted">
            <p>
              {filtered
                ? "No events match these filters."
                : filters.show === "trash"
                  ? "The trash is empty."
                  : filters.show === "archived"
                    ? "No archived events."
                    : "No events yet. Add the births, battles and turning points of your story’s world."}
            </p>
            {filtered ? (
              <Button
                variant="ghost"
                className="self-start"
                onClick={() => {
                  setFilters({ ...NO_FILTERS, show: filters.show });
                }}
              >
                Clear filters
              </Button>
            ) : filters.show === "active" ? (
              <p>
                Real-world dates use the Gregorian calendar. For a world with its own months and
                eras, add a calendar in{" "}
                <Link className="underline" href={`/novels/${novelId}/settings`}>
                  Novel settings → Calendars
                </Link>
                .
              </p>
            ) : null}
          </div>
        ) : (
          <p className="sr-only">
            {String(events.length)} {events.length === 1 ? "event" : "events"}
          </p>
        )}
      </div>

      {events && events.length > 0 ? (
        view === "timeline" ? (
          <EventTimeline
            events={events}
            calendars={calendars}
            novelId={novelId}
            show={filters.show}
            canWrite={canWrite}
            onEdit={setEditing}
            onChanged={load}
          />
        ) : (
          <EventTable
            events={events}
            calendars={calendars}
            novelId={novelId}
            show={filters.show}
            canWrite={canWrite}
            onEdit={setEditing}
            onChanged={load}
          />
        )
      ) : null}

      {editing && editable ? (
        <EventDialog
          novelId={novelId}
          series={series}
          calendars={calendars}
          event={editing === "new" ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(saved) => {
            toast.show({
              title: editing === "new" ? `Added “${saved.title}”` : `Saved “${saved.title}”`,
            });
            setEditing(null);
            load();
          }}
          onStale={() => {
            toast.show({
              title: "This event was changed somewhere else. Your edit was not saved.",
              description: "The latest version is shown.",
              tone: "danger",
            });
            setEditing(null);
            load();
          }}
        />
      ) : null}
    </div>
  );
}
