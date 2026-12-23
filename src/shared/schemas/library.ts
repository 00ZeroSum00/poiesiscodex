import { z } from "zod";
import { exportDefaultsPatchSchema, type ExportDefaults } from "@/shared/schemas/export.ts";
import { templateIdSchema } from "@/shared/schemas/structure.ts";

// Library contracts shared by API routes, services and the browser (LIB-001…007, LIB-014).
// Text limits match the CHECK constraints in the `library` migration.

export const NOVEL_STATUSES = [
  "idea",
  "planning",
  "drafting",
  "revising",
  "finished",
  "on_hold",
] as const;
export const novelStatusSchema = z.enum(NOVEL_STATUSES);
export type NovelStatus = z.infer<typeof novelStatusSchema>;
export const NOVEL_STATUS_LABEL: Record<NovelStatus, string> = {
  idea: "Idea",
  planning: "Planning",
  drafting: "Drafting",
  revising: "Revising",
  finished: "Finished",
  on_hold: "On hold",
};

export const POVS = ["first", "second", "third_limited", "third_omniscient", "multiple"] as const;
export const povSchema = z.enum(POVS);
export type Pov = z.infer<typeof povSchema>;
export const POV_LABEL: Record<Pov, string> = {
  first: "First person",
  second: "Second person",
  third_limited: "Third person limited",
  third_omniscient: "Third person omniscient",
  multiple: "Multiple / mixed",
};

export const TENSES = ["past", "present", "mixed"] as const;
export const tenseSchema = z.enum(TENSES);
export type Tense = z.infer<typeof tenseSchema>;
export const TENSE_LABEL: Record<Tense, string> = {
  past: "Past",
  present: "Present",
  mixed: "Mixed",
};

const trimmed = (max: number) => z.string().trim().max(max);
const title = z
  .string()
  .trim()
  .min(1, "Enter a title.")
  .max(200, "Keep the title under 200 characters.");
export const languageSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/, "Use a language tag such as en, en-GB or fr.");
const id = z.uuid();
const expectedVersion = z.int().min(1);

// ----- Novels ---------------------------------------------------------------------------

export const novelCreateSchema = z.strictObject({
  title,
  subtitle: trimmed(200).optional(),
  authorName: trimmed(200).optional(),
  penName: trimmed(200).optional(),
  description: trimmed(5000).optional(),
  status: novelStatusSchema.optional(),
  language: languageSchema.optional(),
  seriesId: id.nullable().optional(),
  /** Start from a template: its outline, and its labels, fields and defaults (ADR-117). */
  templateId: templateIdSchema.optional(),
});
export type NovelCreate = z.infer<typeof novelCreateSchema>;

/**
 * A book number in a series (P17-02, ADR-137): 0–9999.99 with at most two decimals, so
 * 0 (a prequel), 1.5 (a novella) and gaps are allowed. A label only: reading order is the
 * series order.
 */
export const seriesNumberSchema = z
  .number({ error: "A book number must be a number." })
  .min(0, { error: "A book number can't be below 0." })
  .max(9999.99, { error: "A book number can't be above 9999.99." })
  .refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6, {
    error: "A book number can have at most two decimals.",
  })
  .transform((n) => Math.round(n * 100) / 100);

/** How a book number is written: 2, 1.5, 0.25 (no trailing zeros). */
export function formatSeriesNumber(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** “Book 1.5” when the author set a number, else “Book 2 of 3” from the reading order. */
export function bookLabel(place: {
  number: number | null;
  position: number;
  total: number;
}): string {
  return place.number === null
    ? `Book ${String(place.position)} of ${String(place.total)}`
    : `Book ${formatSeriesNumber(place.number)}`;
}

export const novelUpdateSchema = z.strictObject({
  expectedVersion,
  title: title.optional(),
  subtitle: trimmed(200).optional(),
  authorName: trimmed(200).optional(),
  penName: trimmed(200).optional(),
  description: trimmed(5000).optional(),
  status: novelStatusSchema.optional(),
  language: languageSchema.optional(),
  defaultPov: povSchema.nullable().optional(),
  defaultTense: tenseSchema.nullable().optional(),
  /** Export dialog defaults (LIB-014); merged into the stored ones. */
  exportDefaults: exportDefaultsPatchSchema.optional(),
  /** List names from your Workshop chats on Codex entries (WSH-009). */
  chatMentions: z.boolean().optional(),
  /** Join a series (added at the end) or leave it (null). */
  seriesId: id.nullable().optional(),
  /**
   * The book number in its series (null: use the reading position). Cleared when the
   * novel leaves or changes series, unless the same request sets a new one.
   */
  seriesNumber: seriesNumberSchema.nullable().optional(),
  /**
   * When leaving a series affects Codex links (LIB-010): detach them, or copy the series
   * entries the book uses into the book. Without it such a change is refused with 409.
   */
  codexResolution: z.enum(["detach", "copy"]).optional(),
});
export type NovelUpdate = z.infer<typeof novelUpdateSchema>;

export const LIFECYCLE_ACTIONS = ["archive", "unarchive", "trash", "untrash"] as const;
export const lifecycleSchema = z.strictObject({
  expectedVersion,
  action: z.enum(LIFECYCLE_ACTIONS),
  /**
   * Restoring a novel whose series is archived or in the trash needs an explicit
   * destination: take it out of the series and restore it as a standalone novel.
   */
  detachFromSeries: z.boolean().optional(),
  /** As for novelUpdateSchema.codexResolution, when detachFromSeries takes it out. */
  codexResolution: z.enum(["detach", "copy"]).optional(),
});
export type LifecycleRequest = z.infer<typeof lifecycleSchema>;

export const purgeSchema = z.strictObject({
  expectedVersion,
  /** The exact current title, typed by the owner, confirms a permanent deletion. */
  confirmTitle: z.string(),
});
export type PurgeRequest = z.infer<typeof purgeSchema>;

export const libraryMoveSchema = z.strictObject({
  expectedVersion,
  /** Place after this item in manual library order; null puts it first. */
  afterId: id.nullable(),
});
export type LibraryMove = z.infer<typeof libraryMoveSchema>;

// ----- Series ---------------------------------------------------------------------------

export const seriesCreateSchema = z.strictObject({
  title,
  description: trimmed(5000).optional(),
});
export type SeriesCreate = z.infer<typeof seriesCreateSchema>;

export const seriesUpdateSchema = z.strictObject({
  expectedVersion,
  title: title.optional(),
  description: trimmed(5000).optional(),
});
export type SeriesUpdate = z.infer<typeof seriesUpdateSchema>;

export const seriesOrderSchema = z.strictObject({
  expectedVersion,
  /** Every novel currently in the series (including archived), in the new reading order. */
  novelIds: z.array(id).max(500),
});
export type SeriesOrder = z.infer<typeof seriesOrderSchema>;

// ----- Listing ----------------------------------------------------------------------------

export const LIBRARY_SHOW = ["active", "archived", "trash"] as const;
export const LIBRARY_SORTS = ["manual", "title", "updated", "created"] as const;

export const libraryQuerySchema = z.strictObject({
  q: z.string().trim().max(200).optional(),
  status: novelStatusSchema.optional(),
  show: z.enum(LIBRARY_SHOW).default("active"),
  sort: z.enum(LIBRARY_SORTS).default("manual"),
  seriesId: id.optional(),
  cursor: id.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type LibraryQuery = z.infer<typeof libraryQuerySchema>;
export type LibraryShow = (typeof LIBRARY_SHOW)[number];
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

// ----- Covers -----------------------------------------------------------------------------

/** Crop rectangle in the original image's pixels. Covers are always 2:3 (width:height). */
export const cropSchema = z.strictObject({
  x: z.int().min(0),
  y: z.int().min(0),
  width: z.int().min(1),
  height: z.int().min(1),
});
export type Crop = z.infer<typeof cropSchema>;

export const coverCropSchema = z.strictObject({
  expectedVersion,
  crop: cropSchema,
  altText: trimmed(500).optional(),
});

export const coverRemoveSchema = z.strictObject({ expectedVersion });

export const COVER_MAX_BYTES = 10 * 1024 * 1024;
export const COVER_ACCEPT = ["image/jpeg", "image/png", "image/webp"] as const;
export const COVER_ASPECT = 2 / 3;

// ----- Responses ----------------------------------------------------------------------------

export interface CoverDto {
  assetId: string;
  altText: string;
  coverUrl: string;
  thumbUrl: string;
  width: number;
  height: number;
  crop: Crop | null;
}

export interface NovelDto {
  id: string;
  title: string;
  subtitle: string;
  authorName: string;
  penName: string;
  description: string;
  status: NovelStatus;
  defaultPov: Pov | null;
  defaultTense: Tense | null;
  language: string;
  exportDefaults: ExportDefaults;
  /** Names in your Workshop chats are listed on Codex entries. */
  chatMentions: boolean;
  series: {
    id: string;
    title: string;
    position: number;
    total: number;
    /** The author's book number (P17-02), or null to show the position. */
    number: number | null;
  } | null;
  cover: CoverDto | null;
  archivedAt: string | null;
  deletedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface SeriesBookDto {
  id: string;
  title: string;
  position: number;
  /** The author's book number (P17-02), or null to show the position. */
  number: number | null;
  status: NovelStatus;
  cover: CoverDto | null;
  archivedAt: string | null;
  /** The novel's own version, for edits made from the series page. */
  version: number;
}

export interface SeriesDto {
  id: string;
  title: string;
  description: string;
  cover: CoverDto | null;
  books: SeriesBookDto[];
  archivedAt: string | null;
  deletedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
