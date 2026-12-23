"use client";

import { SelectField, TextField } from "@/components/ui/field.tsx";
import {
  dateProblem,
  daysInMonth,
  eraYearOf,
  yearFromEra,
  type Calendar,
  type StoryDate,
} from "@/shared/chronology/calendar.ts";

// Date fields in a calendar's own terms (P14-03, ADR-128): an era, the year counted in it,
// an optional month by name and an optional day. Years are entered as the author counts
// them ("44" in "Before Common Era"); the absolute year is worked out here.

export interface DateDraft {
  era: number;
  eraYear: string;
  /** "" when only the year is known. */
  month: string;
  /** "" when only the year or month is known. */
  day: string;
}

/** A draft for a date (or a sensible starting point when there is none). */
export function draftOfDate(calendar: Calendar, date: StoryDate | null): DateDraft {
  const fallbackEra = Math.max(
    0,
    calendar.eras.findIndex((era) => !era.backward),
  );
  if (!date) {
    const era = calendar.eras[fallbackEra];
    return { era: fallbackEra, eraYear: era ? "1" : "", month: "", day: "" };
  }
  const counted = eraYearOf(calendar, date.year);
  return {
    era: counted?.era ?? fallbackEra,
    eraYear: counted ? String(counted.eraYear) : String(date.year),
    month: date.month === null ? "" : String(date.month),
    day: date.day === null ? "" : String(date.day),
  };
}

const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

/** The date a draft names, or the reason it names none. */
export function dateOfDraft(
  calendar: Calendar,
  draft: DateDraft,
): { date: StoryDate } | { problem: string } {
  const eraYear = whole(draft.eraYear);
  if (!Number.isInteger(eraYear) || eraYear < 1) return { problem: "Enter a year of 1 or more." };
  const year = yearFromEra(calendar, draft.era, eraYear);
  if (year === null) {
    const era = calendar.eras[draft.era];
    return { problem: `That year is not in ${era?.name ?? "this era"}.` };
  }
  const month = draft.month ? Number(draft.month) : null;
  const day = draft.day.trim() === "" ? null : whole(draft.day);
  if (day !== null && !Number.isInteger(day)) return { problem: "Enter the day as a number." };
  const date: StoryDate = { year, month, day: month === null ? null : day };
  const problem = dateProblem(calendar, date);
  return problem ? { problem } : { date };
}

export function DateFields({
  calendar,
  legend,
  draft,
  onChange,
  problem,
  disabled = false,
}: {
  calendar: Calendar;
  legend: string;
  draft: DateDraft;
  onChange: (draft: DateDraft) => void;
  /** Shown under the fields when the date can't be used. */
  problem: string | null;
  disabled?: boolean;
}) {
  const monthNumber = draft.month ? Number(draft.month) : null;
  const year = yearFromEra(calendar, draft.era, whole(draft.eraYear));
  const days = monthNumber && year !== null ? daysInMonth(calendar, year, monthNumber) : null;
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="font-medium">{legend}</legend>
      <div className="flex flex-wrap items-start gap-2">
        {calendar.eras.length > 1 ? (
          <div className="min-w-36 flex-1">
            <SelectField
              label={`${legend}: era`}
              value={String(draft.era)}
              onChange={(event) => {
                onChange({ ...draft, era: Number(event.target.value) });
              }}
              options={calendar.eras.map((era, index) => ({
                value: String(index),
                label: era.label ? `${era.name} (${era.label})` : era.name,
              }))}
            />
          </div>
        ) : null}
        <div className="w-28">
          <TextField
            label={`${legend}: year`}
            inputMode="numeric"
            value={draft.eraYear}
            onChange={(event) => {
              onChange({ ...draft, eraYear: event.target.value });
            }}
          />
        </div>
        <div className="min-w-36 flex-1">
          <SelectField
            label={`${legend}: month`}
            value={draft.month}
            onChange={(event) => {
              onChange({
                ...draft,
                month: event.target.value,
                day: event.target.value ? draft.day : "",
              });
            }}
            options={[
              { value: "", label: "No month (whole year)" },
              ...calendar.months.map((month, index) => ({
                value: String(index + 1),
                label: month.name,
              })),
            ]}
          />
        </div>
        <div className="w-24">
          <TextField
            label={`${legend}: day`}
            inputMode="numeric"
            disabled={disabled || !draft.month}
            hint={days ? `1–${String(days)}` : undefined}
            value={draft.day}
            onChange={(event) => {
              onChange({ ...draft, day: event.target.value });
            }}
          />
        </div>
      </div>
      {problem ? <p className="text-xs text-danger">{problem}</p> : null}
    </fieldset>
  );
}
