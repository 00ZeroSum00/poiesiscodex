import { z } from "zod";
import { MAX_ERAS, MAX_MONTHS, MAX_MONTH_DAYS, MAX_YEAR } from "@/shared/chronology/calendar.ts";
import { scopeSchema, type ScopeDto } from "@/shared/schemas/codex.ts";
import { labelColorSchema, type LabelColor } from "@/shared/schemas/structure.ts";

// Calendars for story dates (ADR-128, EXN-003). Shapes only: whether a calendar holds
// together (era order, duplicate month names) is checked by `calendarProblems`.

const required = (max: number) =>
  z.string().trim().min(1, "This can't be empty.").max(max, `Keep this under ${max} characters.`);

export const calendarMonthSchema = z.strictObject({
  /**
   * Stable identity of the month, so dates follow it when months are reordered or renamed.
   * Leave out for a new month; the server gives it one.
   */
  id: z
    .string()
    .regex(/^[A-Za-z0-9-]{1,40}$/)
    .optional(),
  name: required(40),
  days: z
    .int("Use a whole number of days.")
    .min(1, "A month has at least 1 day.")
    .max(MAX_MONTH_DAYS, `A month has at most ${MAX_MONTH_DAYS} days.`),
});

export const calendarEraSchema = z.strictObject({
  name: required(60),
  label: z.string().trim().max(30, "Keep this under 30 characters."),
  startYear: z.int("Use a whole year.").min(-MAX_YEAR).max(MAX_YEAR).nullable(),
  backward: z.boolean(),
});

const months = z
  .array(calendarMonthSchema)
  .min(1, "Add at least one month.")
  .max(MAX_MONTHS, `A calendar has at most ${MAX_MONTHS} months.`);
const eras = z
  .array(calendarEraSchema)
  .min(1, "Add at least one era.")
  .max(MAX_ERAS, `A calendar has at most ${MAX_ERAS} eras.`);

export const calendarCreateSchema = z.strictObject({
  scope: scopeSchema.default("novel"),
  name: required(80),
  months,
  eras,
});
export type CalendarCreate = z.infer<typeof calendarCreateSchema>;

export const calendarUpdateSchema = z
  .strictObject({
    expectedVersion: z.int().min(1),
    name: required(80).optional(),
    months: months.optional(),
    eras: eras.optional(),
    archived: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).some((key) => key !== "expectedVersion"), {
    error: "Nothing to change.",
  });
export type CalendarUpdate = z.infer<typeof calendarUpdateSchema>;

export const calendarDeleteSchema = z.strictObject({ expectedVersion: z.int().min(1) });

export interface CalendarDto {
  id: string;
  name: string;
  scope: ScopeDto;
  months: { id: string; name: string; days: number }[];
  eras: { name: string; label: string; startYear: number | null; backward: boolean }[];
  version: number;
  archivedAt: string | null;
}

// ----- Story events (P14-02) -----------------------------------------------------------------

export const EVENT_KINDS = ["event", "birth", "death", "marriage"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const EVENT_KIND_LABEL: Record<EventKind, string> = {
  event: "Event",
  birth: "Birth",
  death: "Death",
  marriage: "Marriage",
};

export const CERTAINTIES = ["exact", "approximate", "uncertain"] as const;
export const CERTAINTY_LABEL: Record<(typeof CERTAINTIES)[number], string> = {
  exact: "Exact",
  approximate: "Approximate (c.)",
  uncertain: "Uncertain (?)",
};

export const EVENT_ACTIONS = ["archive", "unarchive", "trash", "restore"] as const;

/** A year, optionally a month, optionally a day. The calendar's own lengths are checked later. */
export const storyDateSchema = z.strictObject({
  year: z
    .int("Use a whole year.")
    .min(-MAX_YEAR)
    .max(MAX_YEAR, `Keep the year within ${MAX_YEAR.toLocaleString("en")} of year 0.`),
  month: z.int().min(1).max(MAX_MONTHS).nullable().default(null),
  day: z.int().min(1).max(MAX_MONTH_DAYS).nullable().default(null),
});
export type StoryDateInput = z.infer<typeof storyDateSchema>;

const uniqueIds = z
  .array(z.uuid())
  .max(50, "Link at most 50.")
  .refine((list) => new Set(list).size === list.length, "Listed twice.");

export const eventCreateSchema = z.strictObject({
  scope: scopeSchema.default("novel"),
  title: required(200),
  notes: z.string().trim().max(5000, "Keep this under 5000 characters.").default(""),
  kind: z.enum(EVENT_KINDS).default("event"),
  /** null: Gregorian. */
  calendarId: z.uuid().nullable().default(null),
  start: storyDateSchema,
  end: storyDateSchema.nullable().default(null),
  certainty: z.enum(CERTAINTIES).default("exact"),
  color: labelColorSchema.nullable().default(null),
  entryIds: uniqueIds.default([]),
  sceneIds: uniqueIds.default([]),
});
export type EventCreate = z.infer<typeof eventCreateSchema>;

export const eventUpdateSchema = z
  .strictObject({
    expectedVersion: z.int().min(1),
    title: required(200).optional(),
    notes: z.string().trim().max(5000, "Keep this under 5000 characters.").optional(),
    kind: z.enum(EVENT_KINDS).optional(),
    calendarId: z.uuid().nullable().optional(),
    start: storyDateSchema.optional(),
    end: storyDateSchema.nullable().optional(),
    certainty: z.enum(CERTAINTIES).optional(),
    color: labelColorSchema.nullable().optional(),
    /** The whole set of linked entries and scenes (links not listed are removed). */
    entryIds: uniqueIds.optional(),
    sceneIds: uniqueIds.optional(),
  })
  .refine((value) => Object.keys(value).some((key) => key !== "expectedVersion"), {
    error: "Nothing to change.",
  });
export type EventUpdate = z.infer<typeof eventUpdateSchema>;

export const eventLifecycleSchema = z.strictObject({
  expectedVersion: z.int().min(1),
  action: z.enum(EVENT_ACTIONS),
});
export type EventLifecycle = z.infer<typeof eventLifecycleSchema>;

export const eventListQuerySchema = z.strictObject({
  /** "gregorian" or a calendar id. */
  calendar: z.union([z.literal("gregorian"), z.uuid()]).optional(),
  kind: z.enum(EVENT_KINDS).optional(),
  certainty: z.enum(CERTAINTIES).optional(),
  entryId: z.uuid().optional(),
  sceneId: z.uuid().optional(),
  /** Which events: in use (default), archived, or in the trash. */
  show: z.enum(["active", "archived", "trash"]).default("active"),
});
export type EventListQuery = z.infer<typeof eventListQuerySchema>;

export interface StoryDateDto {
  year: number;
  month: number | null;
  day: number | null;
}

export interface EventDto {
  id: string;
  scope: ScopeDto;
  title: string;
  notes: string;
  kind: EventKind;
  /** null: Gregorian. */
  calendarId: string | null;
  calendarName: string;
  start: StoryDateDto;
  end: StoryDateDto | null;
  certainty: (typeof CERTAINTIES)[number];
  color: LabelColor | null;
  /** The date as its calendar writes it, with the certainty marks. */
  when: string;
  /** First and last day on the calendar's day line, for ordering within one calendar. */
  sortFirst: number;
  sortLast: number;
  entries: {
    id: string;
    name: string;
    type: string;
    /** The entry's novel, or null for a series entry. */
    novelId: string | null;
    available: boolean;
  }[];
  scenes: { id: string; title: string; novelId: string; available: boolean }[];
  version: number;
  archivedAt: string | null;
  deletedAt: string | null;
}
