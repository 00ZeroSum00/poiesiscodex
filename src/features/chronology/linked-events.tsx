"use client";

import { CalendarPlus } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch } from "@/features/api/client.ts";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { useCalendars } from "@/features/chronology/chronology-workspace.tsx";
import { EventDialog } from "@/features/chronology/event-dialog.tsx";
import { EVENT_KIND_LABEL, type EventDto } from "@/shared/schemas/chronology.ts";

// Story events shown with a scene ("Story time") or a Codex entry ("Events") (P14-03):
// the events linked to it, in story-time order, with a way to add one already linked.

type Target = { entryId: string } | { sceneId: string };

export function LinkedEvents({
  novelId,
  target,
  canWrite,
  label,
  heading,
}: {
  novelId: string;
  target: Target;
  canWrite: boolean;
  /** What the events are shown with: an entry's name or a scene's title. */
  label: string;
  heading: string;
}) {
  const toast = useToast();
  const series = useOptionalCodex()?.series ?? null;
  const calendars = useCalendars(novelId);
  const [items, setItems] = useState<EventDto[] | null>(null);
  const [editing, setEditing] = useState<EventDto | "new" | null>(null);
  const query = "entryId" in target ? `entryId=${target.entryId}` : `sceneId=${target.sceneId}`;

  const load = useCallback(async () => {
    try {
      setItems(await apiFetch<EventDto[]>(`/novels/${novelId}/events?${query}`));
    } catch {
      setItems([]);
    }
  }, [novelId, query]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch for this target
    void load();
  }, [load]);

  return (
    <section aria-label={`${heading} for ${label}`} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{heading}</h3>
        {canWrite ? (
          <Button
            variant="ghost"
            icon={<CalendarPlus size={14} aria-hidden />}
            onClick={() => {
              setEditing("new");
            }}
          >
            Add an event
          </Button>
        ) : null}
      </div>
      {items === null ? (
        <p className="text-xs text-ink-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-ink-muted">
          No events linked yet. Events place what happens in story time, apart from the manuscript
          order.
        </p>
      ) : (
        <ol className="flex flex-col gap-1">
          {items.map((event) => (
            <li key={event.id} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0">
                <span className="font-medium break-words">{event.title}</span>{" "}
                <span className="text-xs text-ink-muted">
                  {event.kind === "event" ? "" : `${EVENT_KIND_LABEL[event.kind]} · `}
                  {event.when}
                </span>
              </span>
              {canWrite ? (
                <Button
                  variant="ghost"
                  aria-label={`Edit ${event.title}`}
                  onClick={() => {
                    setEditing(event);
                  }}
                >
                  Edit
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      )}
      <Link className="self-start text-xs underline" href={`/novels/${novelId}/world/chronology`}>
        Open the Chronology
      </Link>
      {editing ? (
        <EventDialog
          novelId={novelId}
          series={series}
          calendars={calendars}
          event={editing === "new" ? null : editing}
          preset={
            "entryId" in target ? { entryIds: [target.entryId] } : { sceneIds: [target.sceneId] }
          }
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(saved) => {
            toast.show({
              title: editing === "new" ? `Added “${saved.title}”` : `Saved “${saved.title}”`,
            });
            setEditing(null);
            void load();
          }}
          onStale={() => {
            toast.show({
              title: "This event was changed somewhere else. Your edit was not saved.",
              tone: "danger",
            });
            setEditing(null);
            void load();
          }}
        />
      ) : null}
    </section>
  );
}
