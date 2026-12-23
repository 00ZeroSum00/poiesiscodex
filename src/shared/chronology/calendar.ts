// Calendars and story dates (ADR-128, EXN-003). Pure functions: nothing here reads or changes
// stored records, and nothing depends on manuscript order.
//
// A date is a year, an optional month and an optional day in one calendar. Years are counted
// on one continuous line ("absolute years", which may be zero or negative); eras only change
// how a year is shown. Every date maps to a range of whole days on that line: its first and
// last day (`dateSpan`). Those day numbers sort dates of one calendar; dates of different
// calendars are never compared or converted.
//
// Gregorian uses astronomical year numbering internally (year 0 is 1 BCE) with its leap years,
// proleptic before 1582. A custom calendar has fixed months (no leap rules in Phase 14), so
// every year has the same number of days.

export const MAX_YEAR = 1_000_000;
export const MAX_MONTHS = 24;
export const MAX_MONTH_DAYS = 100;
export const MAX_ERAS = 12;

export interface CalendarMonth {
  /** Stable identity (stored calendars); dates keep their month by it. */
  id?: string | undefined;
  name: string;
  days: number;
}

export interface CalendarEra {
  name: string;
  /** Shown after the year: "TA", "of the Third Age", or "" to show nothing. */
  label: string;
  /** First absolute year of the era. `null` only for a first era that counts backwards. */
  startYear: number | null;
  /** Counts down towards the next era (like BCE). Only the first era may. */
  backward: boolean;
}

export interface CalendarDefinition {
  months: CalendarMonth[];
  eras: CalendarEra[];
}

export interface Calendar extends CalendarDefinition {
  /** "gregorian", or a stored calendar's id. */
  id: string;
  name: string;
  gregorian: boolean;
}

export type DatePrecision = "year" | "month" | "day";
export type DateCertainty = "exact" | "approximate" | "uncertain";

export interface StoryDate {
  /** Absolute year (Gregorian: astronomical, 0 = 1 BCE). */
  year: number;
  /** 1-based; `null` when only the year is known. */
  month: number | null;
  /** 1-based; `null` when only the year or month is known. Needs a month. */
  day: number | null;
}

export const GREGORIAN_ID = "gregorian";

export const GREGORIAN: Calendar = {
  id: GREGORIAN_ID,
  name: "Gregorian",
  gregorian: true,
  months: [
    { name: "January", days: 31 },
    { name: "February", days: 28 },
    { name: "March", days: 31 },
    { name: "April", days: 30 },
    { name: "May", days: 31 },
    { name: "June", days: 30 },
    { name: "July", days: 31 },
    { name: "August", days: 31 },
    { name: "September", days: 30 },
    { name: "October", days: 31 },
    { name: "November", days: 30 },
    { name: "December", days: 31 },
  ],
  eras: [
    { name: "Before Common Era", label: "BCE", startYear: null, backward: true },
    { name: "Common Era", label: "", startYear: 1, backward: false },
  ],
};

// ----- Checking a calendar ------------------------------------------------------------------

/**
 * Problems with a calendar definition, in plain words; empty when it can be used. Names are
 * expected to be trimmed already (the schema does that).
 */
export function calendarProblems(def: CalendarDefinition): string[] {
  const problems: string[] = [];
  if (def.months.length < 1 || def.months.length > MAX_MONTHS)
    problems.push(`A calendar has 1 to ${String(MAX_MONTHS)} months.`);
  const monthNames = new Set<string>();
  def.months.forEach((month, index) => {
    const which = `Month ${String(index + 1)}`;
    if (!month.name) problems.push(`${which} needs a name.`);
    if (!Number.isInteger(month.days) || month.days < 1 || month.days > MAX_MONTH_DAYS)
      problems.push(`${which} has 1 to ${String(MAX_MONTH_DAYS)} days.`);
    const key = month.name.toLocaleLowerCase("en");
    if (month.name && monthNames.has(key)) problems.push(`Two months are called “${month.name}”.`);
    monthNames.add(key);
  });
  if (def.eras.length < 1 || def.eras.length > MAX_ERAS)
    problems.push(`A calendar has 1 to ${String(MAX_ERAS)} eras.`);
  let previous: number | null = null;
  def.eras.forEach((era, index) => {
    const which = era.name ? `“${era.name}”` : `Era ${String(index + 1)}`;
    if (!era.name) problems.push(`Era ${String(index + 1)} needs a name.`);
    if (era.backward) {
      if (index !== 0) problems.push(`Only the first era can count backwards (${which}).`);
      else if (def.eras.length < 2)
        problems.push(`${which} counts backwards, so another era must follow it.`);
      if (era.startYear !== null) problems.push(`${which} counts backwards and has no start year.`);
      return;
    }
    if (era.startYear === null || !Number.isInteger(era.startYear))
      problems.push(`${which} needs a start year.`);
    else if (Math.abs(era.startYear) > MAX_YEAR)
      problems.push(`${which} starts too far from year 0.`);
    else {
      if (previous !== null && era.startYear <= previous)
        problems.push(`Eras must be in order: ${which} starts before the era above it ends.`);
      previous = era.startYear;
    }
  });
  return problems;
}

// ----- Days --------------------------------------------------------------------------------

function isGregorianLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInYear(calendar: Calendar, year: number): number {
  const base = calendar.months.reduce((sum, month) => sum + month.days, 0);
  return calendar.gregorian && isGregorianLeap(year) ? base + 1 : base;
}

export function daysInMonth(calendar: Calendar, year: number, month: number): number {
  const days = calendar.months[month - 1]?.days ?? 0;
  return calendar.gregorian && month === 2 && isGregorianLeap(year) ? days + 1 : days;
}

/** Days since 1 January of year 0 (Gregorian; after Hinnant's days_from_civil). */
function gregorianDay(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  // The formula counts from 1 March of year 0; January and February of year 0 (a leap
  // year) are 60 days, so 1 January of year 0 becomes day 0.
  return era * 146_097 + doe + 60;
}

/** The day number of a full date. Day 0 is the first day of year 0. */
function dayNumber(calendar: Calendar, year: number, month: number, day: number): number {
  if (calendar.gregorian) return gregorianDay(year, month, day);
  let before = 0;
  for (let m = 1; m < month; m++) before += calendar.months[m - 1]?.days ?? 0;
  return year * daysInYear(calendar, year) + before + day - 1;
}

export function precisionOf(date: StoryDate): DatePrecision {
  return date.day !== null ? "day" : date.month !== null ? "month" : "year";
}

/** Why a date can't be used in this calendar, or null. */
export function dateProblem(calendar: Calendar, date: StoryDate): string | null {
  if (!Number.isInteger(date.year) || Math.abs(date.year) > MAX_YEAR)
    return `The year must be a whole number within ${MAX_YEAR.toLocaleString("en")} of year 0.`;
  const first = calendar.eras[0];
  if (first && !first.backward && first.startYear !== null && date.year < first.startYear)
    return `This calendar starts in year 1 of ${first.name}.`;
  if (date.month === null) return date.day === null ? null : "Choose a month for this day.";
  if (!Number.isInteger(date.month) || date.month < 1 || date.month > calendar.months.length)
    return "That month is not in this calendar.";
  if (date.day === null) return null;
  const days = daysInMonth(calendar, date.year, date.month);
  if (!Number.isInteger(date.day) || date.day < 1 || date.day > days) {
    const month = calendar.months[date.month - 1]?.name ?? "";
    return `${month} has ${String(days)} days${calendar.gregorian && date.month === 2 ? " that year" : ""}.`;
  }
  return null;
}

/** First and last day of the period a date names (a year, a month or one day). */
export function dateSpan(calendar: Calendar, date: StoryDate): { first: number; last: number } {
  if (date.month === null) {
    const first = dayNumber(calendar, date.year, 1, 1);
    return { first, last: first + daysInYear(calendar, date.year) - 1 };
  }
  if (date.day === null) {
    const first = dayNumber(calendar, date.year, date.month, 1);
    return { first, last: first + daysInMonth(calendar, date.year, date.month) - 1 };
  }
  const day = dayNumber(calendar, date.year, date.month, date.day);
  return { first: day, last: day };
}

/** Why a range can't be used, or null. The end may be less precise than the start. */
export function rangeProblem(calendar: Calendar, start: StoryDate, end: StoryDate): string | null {
  const problem = dateProblem(calendar, start) ?? dateProblem(calendar, end);
  if (problem) return problem;
  if (dateSpan(calendar, end).last < dateSpan(calendar, start).first)
    return "The end is before the start.";
  return null;
}

/**
 * Orders dates of one calendar: by their first day, then the shorter (more precise) period
 * first, so "1888" comes before "March 1888" only when it starts earlier.
 */
export function compareDates(calendar: Calendar, a: StoryDate, b: StoryDate): number {
  const x = dateSpan(calendar, a);
  const y = dateSpan(calendar, b);
  return x.first - y.first || x.last - y.last;
}

// ----- Eras --------------------------------------------------------------------------------

/** The era a year falls in and the year as counted in it; null before the first era. */
export function eraYearOf(
  calendar: Calendar,
  year: number,
): { era: number; eraYear: number } | null {
  const eras = calendar.eras;
  for (let index = eras.length - 1; index >= 0; index--) {
    const era = eras[index];
    if (!era) continue;
    if (era.backward) {
      const next = eras[index + 1]?.startYear;
      return next === null || next === undefined ? null : { era: index, eraYear: next - year };
    }
    if (era.startYear !== null && year >= era.startYear)
      return { era: index, eraYear: year - era.startYear + 1 };
  }
  return null;
}

/** The absolute year for a year counted in an era (the inverse of `eraYearOf`). */
export function yearFromEra(calendar: Calendar, era: number, eraYear: number): number | null {
  const chosen = calendar.eras[era];
  if (!chosen || !Number.isInteger(eraYear) || eraYear < 1) return null;
  if (chosen.backward) {
    const next = calendar.eras[era + 1]?.startYear;
    if (next === null || next === undefined) return null;
    const year = next - eraYear;
    return Math.abs(year) > MAX_YEAR ? null : year;
  }
  if (chosen.startYear === null) return null;
  const year = chosen.startYear + eraYear - 1;
  // A year past the next era's start belongs to that era: refuse rather than mislabel it.
  const next = calendar.eras[era + 1]?.startYear;
  if (next !== null && next !== undefined && year >= next) return null;
  return Math.abs(year) > MAX_YEAR ? null : year;
}

// ----- Words -------------------------------------------------------------------------------

function yearWords(calendar: Calendar, year: number): string {
  const counted = eraYearOf(calendar, year);
  if (!counted) return `year ${String(year)}`;
  const label = calendar.eras[counted.era]?.label ?? "";
  return label ? `${String(counted.eraYear)} ${label}` : String(counted.eraYear);
}

/** "12 March 1888", "March 44 BCE", "312 TA". */
export function formatDate(
  calendar: Calendar,
  date: StoryDate,
  certainty: DateCertainty = "exact",
): string {
  const year = yearWords(calendar, date.year);
  const month = date.month === null ? "" : (calendar.months[date.month - 1]?.name ?? "");
  const text =
    date.month === null
      ? year
      : date.day === null
        ? `${month} ${year}`
        : `${String(date.day)} ${month} ${year}`;
  if (certainty === "approximate") return `c. ${text}`;
  if (certainty === "uncertain") return `${text} (?)`;
  return text;
}

/** One date, or "start – end" for a range. */
export function formatRange(
  calendar: Calendar,
  start: StoryDate,
  end: StoryDate | null,
  certainty: DateCertainty = "exact",
): string {
  if (!end) return formatDate(calendar, start, certainty);
  const text = `${formatDate(calendar, start)} – ${formatDate(calendar, end)}`;
  if (certainty === "approximate") return `c. ${text}`;
  if (certainty === "uncertain") return `${text} (?)`;
  return text;
}
