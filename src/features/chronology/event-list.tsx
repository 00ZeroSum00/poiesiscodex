"use client";

import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Menu, MenuItem } from "@/components/ui/menu.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { calendarFor } from "@/features/chronology/event-dialog.tsx";
import { LABEL_SWATCH } from "@/features/plan/plan-shared.tsx";
import { eraYearOf, formatDate } from "@/shared/chronology/calendar.ts";
import {
  CERTAINTY_LABEL,
  EVENT_KIND_LABEL,
  type CalendarDto,
  type EventDto,
} from "@/shared/schemas/chronology.ts";

// The events themselves (P14-03): one row per event with its date, kind, links and actions;
// grouped as a timeline (calendar → era → year) or laid out as a table with the same data.

export type Show = "active" | "archived" | "trash";

interface Group<T> {
  key: string;
  label: string;
  items: T[];
}

function groupBy<T>(items: T[], keyOf: (item: T) => { key: string; label: string }): Group<T>[] {
  const groups: Group<T>[] = [];
  for (const item of items) {
    const { key, label } = keyOf(item);
    const last = groups.at(-1);
    if (last?.key === key) last.items.push(item);
    else groups.push({ key, label, items: [item] });
  }
  return groups;
}

/** Events in the order the server gave (calendar, then date), grouped for the timeline. */
export function timelineGroups(events: EventDto[], calendars: CalendarDto[]) {
  return groupBy(events, (e) => ({
    key: e.calendarId ?? "gregorian",
    label: e.calendarName,
  })).map((group) => {
    const calendar = calendarFor(calendars, group.items[0]?.calendarId ?? null);
    const eras = groupBy(group.items, (e) => {
      const counted = eraYearOf(calendar, e.start.year);
      const era = counted ? calendar.eras[counted.era] : undefined;
      return { key: String(counted?.era ?? "none"), label: era?.name ?? "Before the first era" };
    }).map((era) => ({
      ...era,
      years: groupBy(era.items, (e) => ({
        key: String(e.start.year),
        label: formatDate(calendar, { year: e.start.year, month: null, day: null }),
      })),
    }));
    return { ...group, eras };
  });
}

function useEventActions(onChanged: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (event: EventDto, action: string, done: string) => {
    setBusy(true);
    try {
      await apiFetch(`/events/${event.id}/lifecycle`, {
        method: "POST",
        body: { action, expectedVersion: event.version },
      });
      toast.show({ title: done });
    } catch (error) {
      toast.show({ title: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const purge = async (event: EventDto) => {
    try {
      await apiFetch("/purge", {
        method: "POST",
        body: { kind: "story_event", id: event.id, expectedVersion: event.version, confirm: true },
      });
      toast.show({ title: `Deleted “${event.title}” permanently` });
    } catch (error) {
      toast.show({ title: errorMessage(error), tone: "danger" });
    } finally {
      onChanged();
    }
  };
  return { busy, run, purge };
}

export function EventLinks({ event, novelId }: { event: EventDto; novelId: string }) {
  const codex = useOptionalCodex();
  const here = event.scenes.filter((s) => s.novelId === novelId);
  const elsewhere = event.scenes.length - here.length;
  if (event.entries.length === 0 && event.scenes.length === 0) return null;
  return (
    <ul aria-label={`Linked to ${event.title}`} className="flex flex-wrap gap-1.5 text-xs">
      {event.entries.map((entry) => (
        <li key={entry.id} className="rounded-full border border-rule px-2 py-0.5">
          {codex && entry.available ? (
            <button
              type="button"
              className="hover:underline"
              onClick={() => {
                codex.openEntry(entry.id);
              }}
            >
              {entry.name}
            </button>
          ) : (
            <span className={entry.available ? "" : "text-ink-muted line-through"}>
              {entry.name}
            </span>
          )}
        </li>
      ))}
      {here.map((scene) => (
        <li key={scene.id} className="rounded-full border border-dashed border-rule px-2 py-0.5">
          <Link className="hover:underline" href={`/novels/${novelId}/write?scene=${scene.id}`}>
            Scene: {scene.title || "Untitled scene"}
          </Link>
        </li>
      ))}
      {elsewhere > 0 ? (
        <li className="px-1 py-0.5 text-ink-muted">
          and {String(elsewhere)} {elsewhere === 1 ? "scene" : "scenes"} in other books
        </li>
      ) : null}
    </ul>
  );
}

function EventActions({
  event,
  show,
  canWrite,
  onEdit,
  onChanged,
}: {
  event: EventDto;
  show: Show;
  canWrite: boolean;
  onEdit: (event: EventDto) => void;
  onChanged: () => void;
}) {
  const { busy, run, purge } = useEventActions(onChanged);
  const [confirming, setConfirming] = useState(false);
  if (!canWrite) return null;
  return (
    <div className="flex shrink-0 items-start gap-1">
      {show !== "trash" ? (
        <Button
          variant="ghost"
          aria-label={`Edit ${event.title}`}
          disabled={busy}
          onClick={() => {
            onEdit(event);
          }}
        >
          Edit
        </Button>
      ) : null}
      <Menu
        label={`More actions for ${event.title}`}
        trigger={
          <button
            type="button"
            aria-label={`More actions for ${event.title}`}
            disabled={busy}
            className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-sunken hover:text-ink"
          >
            <MoreHorizontal size={16} aria-hidden />
          </button>
        }
      >
        {show === "active" ? (
          <MenuItem onSelect={() => void run(event, "archive", `Archived “${event.title}”`)}>
            Archive
          </MenuItem>
        ) : null}
        {show === "archived" ? (
          <MenuItem onSelect={() => void run(event, "unarchive", `Restored “${event.title}”`)}>
            Restore from the archive
          </MenuItem>
        ) : null}
        {show !== "trash" ? (
          <MenuItem
            danger
            onSelect={() => void run(event, "trash", `Moved “${event.title}” to the trash`)}
          >
            Move to the trash
          </MenuItem>
        ) : (
          <>
            <MenuItem onSelect={() => void run(event, "restore", `Restored “${event.title}”`)}>
              Restore from the trash
            </MenuItem>
            <MenuItem
              danger
              opensDialog
              onSelect={() => {
                setConfirming(true);
              }}
            >
              Delete permanently…
            </MenuItem>
          </>
        )}
      </Menu>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Delete “${event.title}” permanently?`}
        description="The event and its links to entries and scenes are deleted. The entries and scenes stay. This can't be undone."
      >
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setConfirming(false);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setConfirming(false);
              void purge(event);
            }}
          >
            Delete permanently
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function Swatch({ event }: { event: EventDto }) {
  return (
    <span
      aria-hidden
      className="mt-1 h-3 w-3 shrink-0 rounded-full border border-rule"
      style={event.color ? { background: LABEL_SWATCH[event.color] } : undefined}
    />
  );
}

export interface EventListProps {
  events: EventDto[];
  calendars: CalendarDto[];
  novelId: string;
  show: Show;
  canWrite: boolean;
  onEdit: (event: EventDto) => void;
  onChanged: () => void;
}

/** The timeline: calendar, era and year headings; each event with its date and links. */
export function EventTimeline({
  events,
  calendars,
  novelId,
  show,
  canWrite,
  onEdit,
  onChanged,
}: EventListProps) {
  return (
    <div className="flex flex-col gap-6">
      {timelineGroups(events, calendars).map((group) => (
        <section
          key={group.key}
          aria-label={`Calendar: ${group.label}`}
          className="flex flex-col gap-3"
        >
          <h2 className="text-base font-semibold">{group.label}</h2>
          {group.eras.map((era) => (
            <section key={era.key} aria-label={era.label} className="flex flex-col gap-2">
              {group.eras.length > 1 || era.key === "none" ? (
                <h3 className="text-sm font-semibold text-ink-muted">{era.label}</h3>
              ) : null}
              <ol className="flex flex-col border-l-2 border-rule pl-4">
                {era.years.map((year) => (
                  <li key={year.key} className="relative flex flex-col gap-2 pb-4">
                    <span
                      aria-hidden
                      className="absolute top-1.5 -left-[1.4rem] h-2.5 w-2.5 rounded-full bg-accent"
                    />
                    <h4 className="font-semibold">{year.label}</h4>
                    <ul className="flex flex-col gap-2">
                      {year.items.map((event) => (
                        <li
                          key={event.id}
                          className="flex gap-2 rounded-[var(--radius-panel)] border border-rule bg-paper p-2.5"
                        >
                          <Swatch event={event} />
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            <span className="font-medium break-words">{event.title}</span>
                            <span className="text-ink-muted">
                              {event.kind === "event" ? "" : `${EVENT_KIND_LABEL[event.kind]} · `}
                              {event.when}
                              {event.scope.kind === "series" ? " · Series" : ""}
                            </span>
                            {event.notes ? (
                              <p className="line-clamp-2 text-ink-muted">{event.notes}</p>
                            ) : null}
                            <EventLinks event={event} novelId={novelId} />
                          </div>
                          <EventActions
                            event={event}
                            show={show}
                            canWrite={canWrite}
                            onEdit={onEdit}
                            onChanged={onChanged}
                          />
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </section>
      ))}
    </div>
  );
}

/** The same events as a table: the equal of the timeline, for scanning and screen readers. */
export function EventTable({ events, novelId, show, canWrite, onEdit, onChanged }: EventListProps) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">Story events in story-time order</caption>
        <thead>
          <tr className="border-b border-rule text-ink-muted">
            <th scope="col" className="p-2 font-medium">
              When
            </th>
            <th scope="col" className="p-2 font-medium">
              Event
            </th>
            <th scope="col" className="p-2 font-medium">
              Kind
            </th>
            <th scope="col" className="p-2 font-medium">
              Calendar
            </th>
            <th scope="col" className="p-2 font-medium">
              Certainty
            </th>
            <th scope="col" className="p-2 font-medium">
              Linked
            </th>
            {canWrite ? (
              <th scope="col" className="p-2 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id} className="border-b border-rule align-top">
              <td className="p-2 whitespace-nowrap">{event.when}</td>
              <th scope="row" className="p-2 font-medium">
                <span className="flex gap-2">
                  <Swatch event={event} />
                  {event.title}
                </span>
              </th>
              <td className="p-2">{EVENT_KIND_LABEL[event.kind]}</td>
              <td className="p-2">{event.calendarName}</td>
              <td className="p-2">{CERTAINTY_LABEL[event.certainty]}</td>
              <td className="p-2">
                <EventLinks event={event} novelId={novelId} />
              </td>
              {canWrite ? (
                <td className="p-2">
                  <EventActions
                    event={event}
                    show={show}
                    canWrite={canWrite}
                    onEdit={onEdit}
                    onChanged={onChanged}
                  />
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
