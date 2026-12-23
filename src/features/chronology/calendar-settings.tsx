"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import {
  ApiClientError,
  apiFetch,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import {
  calendarProblems,
  formatDate,
  type Calendar,
  type CalendarDefinition,
} from "@/shared/chronology/calendar.ts";
import type { CalendarDto } from "@/shared/schemas/chronology.ts";

// Novel settings → Calendars (P14-01, ADR-128). The author's own calendars for story dates,
// for this novel or the whole series. Gregorian is built in. Problems are listed while
// typing and saving waits until there are none; the server checks again.

interface MonthDraft {
  key: string;
  /** The stored month's id (dates follow it when months move); null for a new month. */
  id: string | null;
  name: string;
  days: string;
}

interface EraDraft {
  key: string;
  name: string;
  label: string;
  startYear: string;
  backward: boolean;
}

interface Draft {
  /** null for a new calendar. */
  id: string | null;
  version: number;
  scope: "novel" | "series";
  name: string;
  months: MonthDraft[];
  eras: EraDraft[];
}

const key = () => crypto.randomUUID();

function blankDraft(): Draft {
  return {
    id: null,
    version: 0,
    scope: "novel",
    name: "",
    months: Array.from({ length: 12 }, (_, index) => ({
      key: key(),
      id: null,
      name: `Month ${String(index + 1)}`,
      days: "30",
    })),
    eras: [{ key: key(), name: "First Age", label: "", startYear: "1", backward: false }],
  };
}

function draftOf(calendar: CalendarDto): Draft {
  return {
    id: calendar.id,
    version: calendar.version,
    scope: calendar.scope.kind,
    name: calendar.name,
    months: calendar.months.map((month) => ({
      key: month.id,
      id: month.id,
      name: month.name,
      days: String(month.days),
    })),
    eras: calendar.eras.map((era) => ({
      key: key(),
      name: era.name,
      label: era.label,
      startYear: era.startYear === null ? "" : String(era.startYear),
      backward: era.backward,
    })),
  };
}

const whole = (text: string) => (/^-?\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

function definitionOf(draft: Draft): CalendarDefinition {
  return {
    months: draft.months.map((month) => ({
      ...(month.id ? { id: month.id } : {}),
      name: month.name.trim(),
      days: whole(month.days),
    })),
    eras: draft.eras.map((era, index) => {
      const backward = index === 0 && era.backward;
      return {
        name: era.name.trim(),
        label: era.label.trim(),
        startYear: backward || era.startYear.trim() === "" ? null : whole(era.startYear),
        backward,
      };
    }),
  };
}

const yearLength = (def: CalendarDefinition) =>
  def.months.reduce((sum, month) => sum + (Number.isInteger(month.days) ? month.days : 0), 0);

function summary(calendar: CalendarDto): string {
  const months = calendar.months.length;
  return `${String(months)} ${months === 1 ? "month" : "months"}, ${String(yearLength(calendar))} days a year; eras: ${calendar.eras.map((era) => era.name).join(", ")}`;
}

/** "1 Thawmoon 1 FA": the first day of the last era, written as this calendar writes it. */
function example(name: string, def: CalendarDefinition): string {
  const last = def.eras.at(-1);
  const year = last && !last.backward && last.startYear !== null ? last.startYear : 1;
  const calendar: Calendar = { id: "draft", name, gregorian: false, ...def };
  return formatDate(calendar, { year, month: 1, day: 1 });
}

export function CalendarSettings({
  novelId,
  series,
  canWrite,
}: {
  novelId: string;
  series: { id: string; title: string } | null;
  canWrite: boolean;
}) {
  const toast = useToast();
  const [calendars, setCalendars] = useState<CalendarDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    apiFetch<CalendarDto[]>(`/novels/${novelId}/calendars`)
      .then((list) => {
        setCalendars(list);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        setLoadError(errorMessage(error, "Calendars could not be loaded."));
      });
  }, [novelId]);

  useEffect(load, [load]);

  async function change(calendar: CalendarDto, body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      await apiFetch(`/calendars/${calendar.id}`, {
        method: "PATCH",
        body: { expectedVersion: calendar.version, ...body },
      });
      toast.show({ title: done });
    } catch (error) {
      toast.show({ title: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
      load();
    }
  }

  async function remove(calendar: CalendarDto) {
    try {
      await apiFetch(`/calendars/${calendar.id}`, {
        method: "DELETE",
        body: { expectedVersion: calendar.version },
      });
      toast.show({ title: `Deleted “${calendar.name}”` });
    } catch (error) {
      toast.show({ title: errorMessage(error), tone: "danger" });
    } finally {
      load();
    }
  }

  return (
    <section aria-labelledby="calendars-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="calendars-heading" className="text-base font-semibold">
          Calendars
        </h2>
        <p className="text-ink-muted">
          Calendars for story dates in the Chronology and family trees. Make one for a world with
          its own months and eras; real-world dates use the built-in Gregorian calendar.
        </p>
      </div>

      <ul
        aria-label="Calendars"
        className="flex flex-col divide-y divide-rule rounded-[var(--radius-panel)] border border-rule"
      >
        <li className="flex flex-col gap-1 p-3">
          <span className="font-medium">Gregorian</span>
          <span className="text-ink-muted">
            Built in: 12 months with leap years, BCE and CE. Always available.
          </span>
        </li>
        {calendars?.map((calendar) => (
          <li key={calendar.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="font-medium break-words">
                {calendar.name}
                {calendar.archivedAt ? (
                  <span className="ml-2 rounded-sm border border-rule px-1 text-xs text-ink-muted">
                    Archived
                  </span>
                ) : null}
              </span>
              <span className="text-ink-muted">
                {calendar.scope.kind === "series"
                  ? `Series: ${calendar.scope.title}`
                  : "This novel"}
                {" · "}
                {summary(calendar)}
              </span>
            </div>
            {canWrite ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  aria-label={`Edit ${calendar.name}`}
                  disabled={busy || draft !== null}
                  onClick={() => {
                    setDraft(draftOf(calendar));
                  }}
                >
                  Edit
                </Button>
                <Button
                  aria-label={`${calendar.archivedAt ? "Restore" : "Archive"} ${calendar.name}`}
                  disabled={busy}
                  onClick={() =>
                    void change(
                      calendar,
                      { archived: calendar.archivedAt === null },
                      calendar.archivedAt
                        ? `Restored “${calendar.name}”`
                        : `Archived “${calendar.name}”`,
                    )
                  }
                >
                  {calendar.archivedAt ? "Restore" : "Archive"}
                </Button>
                <ConfirmDialog
                  title={`Delete “${calendar.name}”?`}
                  description="The calendar is deleted permanently. Archive it instead if you may want it again."
                  confirmLabel="Delete calendar"
                  danger
                  onConfirm={() => remove(calendar)}
                  trigger={(open) => (
                    <Button
                      variant="danger"
                      aria-label={`Delete ${calendar.name}`}
                      icon={<Trash2 aria-hidden size={14} />}
                      disabled={busy}
                      onClick={open}
                    >
                      Delete
                    </Button>
                  )}
                />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {loadError ? (
        <p role="alert" className="text-danger">
          {loadError}{" "}
          <Button variant="ghost" onClick={load}>
            Try again
          </Button>
        </p>
      ) : calendars === null ? (
        <p className="text-ink-muted">Loading calendars…</p>
      ) : null}

      {canWrite && draft === null ? (
        <div>
          <Button
            icon={<Plus aria-hidden size={14} />}
            onClick={() => {
              setDraft(blankDraft());
            }}
          >
            New calendar
          </Button>
        </div>
      ) : null}

      {draft ? (
        <CalendarEditor
          key={draft.id ?? "new"}
          initial={draft}
          novelId={novelId}
          series={series}
          onCancel={() => {
            setDraft(null);
          }}
          onSaved={(message) => {
            toast.show({ title: message });
            setDraft(null);
            load();
          }}
          onStale={() => {
            toast.show({
              title: "This calendar was changed somewhere else. Your edit was not saved.",
              description: "The latest version is shown.",
              tone: "danger",
            });
            setDraft(null);
            load();
          }}
        />
      ) : null}
    </section>
  );
}

function CalendarEditor({
  initial,
  novelId,
  series,
  onCancel,
  onSaved,
  onStale,
}: {
  initial: Draft;
  novelId: string;
  series: { id: string; title: string } | null;
  onCancel: () => void;
  onSaved: (message: string) => void;
  onStale: () => void;
}) {
  const headingId = useId();
  const [draft, setDraft] = useState(initial);
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const definition = definitionOf(draft);
  const problems = [
    ...(draft.name.trim() ? [] : ["The calendar needs a name."]),
    ...calendarProblems(definition),
  ];

  const setMonth = (index: number, patch: Partial<MonthDraft>) => {
    setDraft((d) => ({
      ...d,
      months: d.months.map((m, i) => (i === index ? { ...m, ...patch } : m)),
    }));
  };
  const setEra = (index: number, patch: Partial<EraDraft>) => {
    setDraft((d) => ({ ...d, eras: d.eras.map((e, i) => (i === index ? { ...e, ...patch } : e)) }));
  };
  function move<T>(list: T[], index: number, by: number): T[] {
    const next = [...list];
    const [item] = next.splice(index, 1);
    if (item !== undefined) next.splice(index + by, 0, item);
    return next;
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (problems.length > 0) return;
    setBusy(true);
    setError(null);
    const body = { name: draft.name.trim(), ...definition };
    try {
      if (draft.id === null) {
        await apiFetch(`/novels/${novelId}/calendars`, {
          method: "POST",
          body: { ...body, scope: draft.scope },
          headers: { "idempotency-key": idempotencyKey },
        });
        onSaved(`Added “${body.name}”`);
      } else {
        await apiFetch(`/calendars/${draft.id}`, {
          method: "PATCH",
          body: { ...body, expectedVersion: draft.version },
        });
        onSaved(`Saved “${body.name}”`);
      }
    } catch (failure) {
      if (failure instanceof ApiClientError && failure.code === "version_conflict") onStale();
      else setError(errorMessage(failure, "The calendar could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-[var(--radius-panel)] border border-rule p-3"
      onSubmit={(event) => void save(event)}
    >
      <h3 id={headingId} className="font-semibold">
        {draft.id === null ? "New calendar" : `Edit “${initial.name}”`}
      </h3>
      <TextField
        label="Name"
        value={draft.name}
        maxLength={80}
        required
        onChange={(event) => {
          setDraft((d) => ({ ...d, name: event.target.value }));
        }}
      />
      {draft.id === null && series ? (
        <SelectField
          label="Used by"
          value={draft.scope}
          options={[
            { value: "novel", label: "This novel" },
            { value: "series", label: `Every book in ${series.title}` },
          ]}
          onChange={(event) => {
            setDraft((d) => ({
              ...d,
              scope: event.target.value === "series" ? "series" : "novel",
            }));
          }}
        />
      ) : null}

      <fieldset className="flex flex-col gap-2">
        <legend className="font-medium">Months</legend>
        <ol className="flex flex-col gap-2">
          {draft.months.map((month, index) => {
            const label = month.name.trim() || `month ${String(index + 1)}`;
            return (
              <li key={month.key} className="flex flex-wrap items-end gap-2">
                <div className="min-w-40 flex-1">
                  <TextField
                    label={`Month ${String(index + 1)} name`}
                    value={month.name}
                    maxLength={40}
                    onChange={(event) => {
                      setMonth(index, { name: event.target.value });
                    }}
                  />
                </div>
                <div className="w-24">
                  <TextField
                    label="Days"
                    inputMode="numeric"
                    aria-label={`Days in ${label}`}
                    value={month.days}
                    onChange={(event) => {
                      setMonth(index, { days: event.target.value });
                    }}
                  />
                </div>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    aria-label={`Move ${label} up`}
                    disabled={index === 0}
                    icon={<ArrowUp aria-hidden size={14} />}
                    onClick={() => {
                      setDraft((d) => ({ ...d, months: move(d.months, index, -1) }));
                    }}
                  />
                  <Button
                    variant="ghost"
                    aria-label={`Move ${label} down`}
                    disabled={index === draft.months.length - 1}
                    icon={<ArrowDown aria-hidden size={14} />}
                    onClick={() => {
                      setDraft((d) => ({ ...d, months: move(d.months, index, 1) }));
                    }}
                  />
                  <Button
                    variant="ghost"
                    aria-label={`Remove ${label}`}
                    disabled={draft.months.length === 1}
                    icon={<Trash2 aria-hidden size={14} />}
                    onClick={() => {
                      setDraft((d) => ({ ...d, months: d.months.filter((_, i) => i !== index) }));
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ol>
        <div>
          <Button
            icon={<Plus aria-hidden size={14} />}
            disabled={draft.months.length >= 24}
            onClick={() => {
              setDraft((d) => ({
                ...d,
                months: [
                  ...d.months,
                  {
                    key: key(),
                    id: null,
                    name: `Month ${String(d.months.length + 1)}`,
                    days: "30",
                  },
                ],
              }));
            }}
          >
            Add month
          </Button>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="font-medium">Eras</legend>
        <p className="text-ink-muted">
          Each era starts in a year of one continuous count (year 1 is the first year of the first
          era). The label is written after the year, for example “TA” in “312 TA”. Only the first
          era can count backwards, like BCE.
        </p>
        <ol className="flex flex-col gap-3">
          {draft.eras.map((era, index) => {
            const label = era.name.trim() || `era ${String(index + 1)}`;
            const backward = index === 0 && era.backward;
            return (
              <li key={era.key} className="flex flex-wrap items-end gap-2">
                <div className="min-w-40 flex-1">
                  <TextField
                    label={`Era ${String(index + 1)} name`}
                    value={era.name}
                    maxLength={60}
                    onChange={(event) => {
                      setEra(index, { name: event.target.value });
                    }}
                  />
                </div>
                <div className="w-32">
                  <TextField
                    label="Label"
                    aria-label={`Label of ${label}`}
                    value={era.label}
                    maxLength={30}
                    onChange={(event) => {
                      setEra(index, { label: event.target.value });
                    }}
                  />
                </div>
                <div className="w-28">
                  <TextField
                    label="Starts in year"
                    aria-label={`${label} starts in year`}
                    inputMode="numeric"
                    disabled={backward}
                    value={backward ? "" : era.startYear}
                    onChange={(event) => {
                      setEra(index, { startYear: event.target.value });
                    }}
                  />
                </div>
                {index === 0 ? (
                  <label className="flex h-9 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={era.backward}
                      onChange={(event) => {
                        setEra(index, { backward: event.target.checked });
                      }}
                    />
                    Counts backwards
                  </label>
                ) : null}
                <Button
                  variant="ghost"
                  aria-label={`Remove ${label}`}
                  disabled={draft.eras.length === 1}
                  icon={<Trash2 aria-hidden size={14} />}
                  onClick={() => {
                    setDraft((d) => ({ ...d, eras: d.eras.filter((_, i) => i !== index) }));
                  }}
                />
              </li>
            );
          })}
        </ol>
        <div>
          <Button
            icon={<Plus aria-hidden size={14} />}
            disabled={draft.eras.length >= 12}
            onClick={() => {
              setDraft((d) => {
                const last = definitionOf(d).eras.at(-1);
                const start =
                  last?.startYear !== null && last?.startYear !== undefined
                    ? String(last.startYear + 1000)
                    : "1";
                return {
                  ...d,
                  eras: [
                    ...d.eras,
                    { key: key(), name: "", label: "", startYear: start, backward: false },
                  ],
                };
              });
            }}
          >
            Add era
          </Button>
        </div>
      </fieldset>

      <div aria-live="polite" className="flex flex-col gap-1">
        {problems.length > 0 ? (
          <>
            <p className="font-medium">Fix these before saving:</p>
            <ul className="list-disc pl-5 text-danger">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-ink-muted">
            {String(yearLength(definition))} days a year. Dates look like “
            {example(draft.name, definition)}”.
          </p>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={problems.length > 0}>
          {draft.id === null ? "Add calendar" : "Save calendar"}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
