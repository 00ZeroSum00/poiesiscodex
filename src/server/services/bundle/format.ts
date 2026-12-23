import "server-only";
import { z } from "zod";
import {
  CODEX_TYPES,
  CODEX_VISIBILITIES,
  FAMILY_ROLES,
  FAMILY_WORDS,
  FIELD_KINDS,
  MENTION_SOURCES,
  PROGRESSION_OPERATIONS,
  SNIPPET_VISIBILITIES,
  choiceOptionSchema,
  entryLinkSchema,
} from "@/shared/schemas/codex.ts";
import { MAX_ERAS, MAX_MONTHS, MAX_MONTH_DAYS, MAX_YEAR } from "@/shared/chronology/calendar.ts";
import { MAX_REGION_POINTS } from "@/shared/atlas/geometry.ts";
import { FEATURE_KINDS } from "@/shared/schemas/atlas.ts";
import { TAG_MAX } from "@/shared/schemas/assets.ts";
import {
  CERTAINTIES,
  EVENT_KINDS,
  calendarEraSchema,
  calendarMonthSchema,
} from "@/shared/schemas/chronology.ts";
import { NOVEL_STATUSES, POVS, TENSES } from "@/shared/schemas/library.ts";
import { REVISION_REASONS } from "@/shared/schemas/manuscript.ts";
import { MAX_PLACE } from "@/shared/graph/graph.ts";
import { RESEARCH_AI_USES, RESEARCH_FORMATS } from "@/shared/schemas/research.ts";
import { LABEL_COLORS, SCENE_STATUSES } from "@/shared/schemas/structure.ts";

// Project bundle format 3 (ADR-070, ADR-126, ADR-131). One JSON file per table under data/,
// original files under assets/<id>/original (pictures, library images and maps, research
// documents), and a manifest with SHA-256 of every other file. Format 3 adds the Phase 14
// world: calendars, story events and their links, map layers, markers and regions and their
// links, and the family role of a relation. Format 1 (no library images or research) and
// format 2 (no Phase 14 world) bundles still import: their missing tables are empty and their
// relations are not family. Format 4 (Phase 17) adds a novel's book number in its series
// (P17-02), the extended family roles and the words chosen for each side (P17-03); older
// bundles have no numbers and neutral words.
// These schemas are the import's first line of defence: every row is checked here before
// any reference, document or picture check, and long before anything is written.

export const BUNDLE_FORMAT = "poiesiscodex-bundle";
export const BUNDLE_FORMAT_VERSION = 5;
export const BUNDLE_MAX_BYTES = 256 * 1024 * 1024;
export const BUNDLE_LIMITS = {
  maxFiles: 20_000,
  maxTotalBytes: 1024 * 1024 * 1024,
  maxFileBytes: 256 * 1024 * 1024,
};

const uuid = z.uuid();
const date = z.iso.datetime({ offset: true });
const nullableDate = date.nullable();
const str = (max: number) => z.string().max(max);
/** Not blank after trimming, as the database requires for titles and names. */
const named = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim().length > 0, "Empty");
const rank = z.string().regex(/^[0-9A-Za-z]{1,64}$/);
const label = str(120);
/**
 * Any JSON value (the file was parsed by JSON.parse, so it is JSON). Its meaning is checked
 * by the import: documents against the editor schema, field values against their field.
 */
const json = z.unknown().refine((value) => value !== undefined, "Required");

export const TABLES = [
  "series",
  "novels",
  "acts",
  "chapters",
  "scenes",
  "sceneLabels",
  "sceneLabelLinks",
  "sceneContents",
  "sceneRevisions",
  "codexTags",
  "codexEntries",
  "codexAliases",
  "codexEntryTags",
  "codexFields",
  "codexFieldValues",
  "codexRelations",
  "sceneReferences",
  "codexProgressions",
  "codexEntryRevisions",
  "snippets",
  "snippetRevisions",
  "assets",
  "libraryAssets",
  "assetLinks",
  "researchDocuments",
  "researchLinks",
  "storyCalendars",
  "storyEvents",
  "storyEventLinks",
  "mapLayers",
  "mapFeatures",
  "mapFeatureLinks",
  "graphPlaces",
] as const;
export type Table = (typeof TABLES)[number];

/** Tables added after format 1; an older bundle has none of them. */
export const ADDED_IN: Partial<Record<Table, number>> = {
  libraryAssets: 2,
  assetLinks: 2,
  researchDocuments: 2,
  researchLinks: 2,
  storyCalendars: 3,
  storyEvents: 3,
  storyEventLinks: 3,
  mapLayers: 3,
  mapFeatures: 3,
  mapFeatureLinks: 3,
  graphPlaces: 5,
};

const owner = { novelId: uuid.nullable(), seriesId: uuid.nullable() };
const storyDate = z.strictObject({
  year: z.int().min(-MAX_YEAR).max(MAX_YEAR),
  month: z.int().min(1).max(MAX_MONTHS).nullable(),
  day: z.int().min(1).max(MAX_MONTH_DAYS).nullable(),
});
const fraction = z.number().min(0).max(1);
const place = z.number().min(-MAX_PLACE).max(MAX_PLACE);
/** An event's or map feature's link: exactly one of an entry or a scene (checked later). */
const linkTarget = { entryId: uuid.nullable(), sceneId: uuid.nullable(), createdAt: date };

export const ROW_SCHEMAS = {
  series: z.strictObject({
    id: uuid,
    title: named(200),
    description: str(5000),
    coverAssetId: uuid.nullable(),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  novels: z.strictObject({
    id: uuid,
    seriesId: uuid.nullable(),
    seriesRank: rank.nullable(),
    /** Format 4: the author's book number (ADR-137); absent before. */
    seriesNumber: z
      .number()
      .min(0)
      .max(9999.99)
      .refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6)
      .nullable()
      .default(null),
    title: named(200),
    subtitle: str(200),
    authorName: str(200),
    penName: str(200),
    description: str(5000),
    coverAssetId: uuid.nullable(),
    status: z.enum(NOVEL_STATUSES),
    defaultPov: z.enum(POVS).nullable(),
    defaultTense: z.enum(TENSES).nullable(),
    language: z
      .string()
      .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/)
      .max(35),
    exportDefaults: json.default({}),
    /** Format 5: names in chats are listed on entries (chats themselves never travel). */
    chatMentions: z.boolean().default(false),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  acts: z.strictObject({
    id: uuid,
    novelId: uuid,
    rank,
    title: str(200),
    summary: str(5000),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  chapters: z.strictObject({
    id: uuid,
    novelId: uuid,
    actId: uuid,
    rank,
    title: str(200),
    subtitle: str(200),
    summary: str(5000),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  scenes: z.strictObject({
    id: uuid,
    novelId: uuid,
    chapterId: uuid,
    rank,
    title: str(200),
    subtitle: str(200),
    summary: str(5000),
    status: z.enum(SCENE_STATUSES),
    povCharacter: str(200),
    povEntryId: uuid.nullable(),
    aiExcluded: z.boolean(),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  sceneLabels: z.strictObject({
    id: uuid,
    novelId: uuid,
    name: named(60),
    color: z.enum(LABEL_COLORS),
    rank,
    createdAt: date,
    updatedAt: date,
  }),
  sceneLabelLinks: z.strictObject({ sceneId: uuid, labelId: uuid, createdAt: date }),
  sceneContents: z.strictObject({
    sceneId: uuid,
    doc: json,
    schemaVersion: z.int().min(1),
    wordCount: z.int().min(0),
    createdAt: date,
    updatedAt: date,
  }),
  sceneRevisions: z.strictObject({
    id: uuid,
    sceneId: uuid,
    doc: json,
    schemaVersion: z.int().min(1),
    contentVersion: z.int().min(0),
    wordCount: z.int().min(0),
    reason: z.enum(REVISION_REASONS),
    label,
    createdAt: date,
  }),
  codexTags: z.strictObject({ id: uuid, name: named(40), color: z.enum(LABEL_COLORS) }),
  codexEntries: z.strictObject({
    id: uuid,
    ...owner,
    type: z.enum(CODEX_TYPES),
    category: str(80),
    name: str(200).min(1),
    description: json,
    research: json,
    links: z.array(entryLinkSchema).max(30),
    color: z.enum(LABEL_COLORS).nullable(),
    thumbnailAssetId: uuid.nullable(),
    aiVisibility: z.enum(CODEX_VISIBILITIES),
    trackingEnabled: z.boolean(),
    caseSensitive: z.boolean(),
    pluralize: z.boolean(),
    trackIn: z.array(z.enum(MENTION_SOURCES)).max(4),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  codexAliases: z.strictObject({
    id: uuid,
    entryId: uuid,
    value: str(120).min(1),
    normalized: str(240).min(1),
    isExclusion: z.boolean(),
    createdAt: date,
  }),
  codexEntryTags: z.strictObject({ entryId: uuid, tagId: uuid }),
  codexFields: z.strictObject({
    id: uuid,
    ...owner,
    label: str(80).min(1),
    kind: z.enum(FIELD_KINDS),
    options: z.array(choiceOptionSchema).max(40),
    appliesTo: z.array(z.enum(CODEX_TYPES)).max(6),
    aiVisible: z.boolean(),
    rank,
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  codexFieldValues: z.strictObject({ entryId: uuid, fieldId: uuid, value: json, updatedAt: date }),
  codexRelations: z.strictObject({
    id: uuid,
    sourceId: uuid,
    targetId: uuid,
    kind: str(80),
    directional: z.boolean(),
    /** Format 3 (ADR-130); older bundles have no family links. */
    family: z.enum(FAMILY_ROLES).default("none"),
    /** Format 4 (ADR-138): the words for each side; neutral before. */
    sourceWord: z.enum(FAMILY_WORDS).default("neutral"),
    targetWord: z.enum(FAMILY_WORDS).default("neutral"),
    notes: str(2000),
    createdAt: date,
    updatedAt: date,
  }),
  sceneReferences: z.strictObject({
    sceneId: uuid,
    entryId: uuid,
    provenance: z.enum(["manual", "extraction", "ai_accepted"]),
    createdAt: date,
  }),
  codexProgressions: z.strictObject({
    id: uuid,
    entryId: uuid,
    anchorSceneId: uuid,
    operation: z.enum(PROGRESSION_OPERATIONS),
    fieldId: uuid.nullable(),
    value: json,
    note: str(500),
    sequence: z.int().min(1),
    aiVisible: z.boolean(),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  codexEntryRevisions: z.strictObject({
    id: uuid,
    entryId: uuid,
    snapshot: json,
    entryVersion: z.int().min(1),
    reason: z.enum(REVISION_REASONS),
    label,
    createdAt: date,
  }),
  snippets: z.strictObject({
    id: uuid,
    ...owner,
    title: str(200).min(1),
    doc: json,
    schemaVersion: z.int().min(1),
    wordCount: z.int().min(0),
    category: str(60),
    starred: z.boolean(),
    pinned: z.boolean(),
    aiVisibility: z.enum(SNIPPET_VISIBILITIES),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  snippetRevisions: z.strictObject({
    id: uuid,
    snippetId: uuid,
    title: str(200),
    doc: json,
    schemaVersion: z.int().min(1),
    bodyVersion: z.int().min(1),
    wordCount: z.int().min(0),
    reason: z.enum(REVISION_REASONS),
    label,
    createdAt: date,
  }),
  assets: z.strictObject({
    id: uuid,
    kind: z.enum(["cover", "codex_thumbnail", "library_image", "research_source"]),
    originalName: str(255),
    altText: str(500),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    crop: z
      .strictObject({
        x: z.int().min(0),
        y: z.int().min(0),
        width: z.int().min(1),
        height: z.int().min(1),
      })
      .nullable(),
  }),
  /** Images and maps (ADR-122); `assetId` is a library_image row of `assets`. */
  libraryAssets: z.strictObject({
    id: uuid,
    ...owner,
    assetId: uuid,
    title: named(200),
    caption: str(2000),
    altText: str(500),
    folder: str(80),
    tags: z.array(str(40).min(1)).max(TAG_MAX),
    isMap: z.boolean(),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  assetLinks: z.strictObject({
    id: uuid,
    libraryAssetId: uuid,
    entryId: uuid.nullable(),
    sceneId: uuid.nullable(),
    createdAt: date,
  }),
  /** Research documents (ADR-123); `assetId` is a research_source row of `assets`. Their
   * passages are not carried: the text is read again from the file after import. */
  researchDocuments: z.strictObject({
    id: uuid,
    ...owner,
    assetId: uuid,
    title: named(300),
    author: str(300),
    publisher: str(300),
    year: str(40),
    url: str(2000).refine((value) => value === "" || /^https?:\/\/[^\s]+$/i.test(value)),
    notes: str(10_000),
    format: z.enum(RESEARCH_FORMATS),
    aiUse: z.enum(RESEARCH_AI_USES),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  researchLinks: z.strictObject({
    id: uuid,
    documentId: uuid,
    entryId: uuid.nullable(),
    sceneId: uuid.nullable(),
    createdAt: date,
  }),
  /** Calendars (ADR-128): months and eras are checked again by `calendarProblems`. */
  storyCalendars: z.strictObject({
    id: uuid,
    ...owner,
    name: named(80),
    months: z.array(calendarMonthSchema).min(1).max(MAX_MONTHS),
    eras: z.array(calendarEraSchema).min(1).max(MAX_ERAS),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  /** Story events (ADR-128); their order in time is worked out again from the dates. */
  storyEvents: z.strictObject({
    id: uuid,
    ...owner,
    calendarId: uuid.nullable(),
    title: named(200),
    notes: str(5000),
    kind: z.enum(EVENT_KINDS),
    start: storyDate,
    end: storyDate.nullable(),
    certainty: z.enum(CERTAINTIES),
    color: z.enum(LABEL_COLORS).nullable(),
    archivedAt: nullableDate,
    createdAt: date,
    updatedAt: date,
  }),
  storyEventLinks: z.strictObject({ id: uuid, eventId: uuid, ...linkTarget }),
  /** Layers of a map (ADR-129): a `libraryAssets` row marked as a map. */
  mapLayers: z.strictObject({
    id: uuid,
    libraryAssetId: uuid,
    name: named(80),
    position: z.int().min(0),
    shownByDefault: z.boolean(),
    createdAt: date,
    updatedAt: date,
  }),
  /** Markers and regions; points are fractions of the image (checked by `pointsProblem`). */
  mapFeatures: z.strictObject({
    id: uuid,
    libraryAssetId: uuid,
    layerId: uuid.nullable(),
    kind: z.enum(FEATURE_KINDS),
    label: named(120),
    notes: str(5000),
    color: z.enum(LABEL_COLORS).nullable(),
    points: z
      .array(z.strictObject({ x: fraction, y: fraction }))
      .min(1)
      .max(MAX_REGION_POINTS),
    createdAt: date,
    updatedAt: date,
  }),
  mapFeatureLinks: z.strictObject({ id: uuid, featureId: uuid, ...linkTarget }),
  /** Where entries were put in a novel's graph (P18-03). */
  graphPlaces: z.strictObject({ novelId: uuid, entryId: uuid, x: place, y: place }),
} satisfies Record<Table, z.ZodType>;

export type Rows = { [T in Table]: z.infer<(typeof ROW_SCHEMAS)[T]>[] };

/**
 * The parts of an entry revision that restoring one writes back (entries.ts). Checked
 * strictly so a crafted bundle cannot store values the app's own forms would refuse;
 * other keys of the snapshot are kept as they are.
 */
export const entrySnapshotSchema = z.looseObject({
  name: str(200).min(1),
  type: z.enum(CODEX_TYPES),
  category: str(80),
  color: z.enum(LABEL_COLORS).nullable(),
  description: json,
  research: json,
  links: z.array(entryLinkSchema).max(30),
  aliases: z.array(str(200)).max(100),
  exclusions: z.array(str(200)).max(100),
  tagIds: z.array(uuid).max(100),
  fields: z.record(uuid, json),
  aiVisibility: z.enum(CODEX_VISIBILITIES),
  trackingEnabled: z.boolean(),
  caseSensitive: z.boolean(),
  pluralize: z.boolean(),
  trackIn: z.array(z.enum(MENTION_SOURCES)).max(4),
});

export const manifestSchema = z.strictObject({
  format: z.literal(BUNDLE_FORMAT),
  formatVersion: z.int().min(1),
  appVersion: str(40),
  /** The newest database migration of the app that wrote the bundle. */
  schema: str(200),
  createdAt: date,
  kind: z.enum(["novel", "series"]),
  title: str(200),
  /** Partial: an older bundle cannot count tables that came later. */
  counts: z.partialRecord(z.enum(TABLES), z.int().min(0)),
  /** Rows that could not travel with a single book of a series (ADR-070). */
  omitted: z.strictObject({ progressions: z.int().min(0) }),
  /** SHA-256 (hex) of every other file in the archive. */
  files: z.record(str(255), z.string().regex(/^[0-9a-f]{64}$/)),
});
export type Manifest = z.infer<typeof manifestSchema>;

export function dataFile(table: Table): string {
  return `data/${table}.json`;
}

export function assetFile(id: string): string {
  return `assets/${id}/original`;
}
