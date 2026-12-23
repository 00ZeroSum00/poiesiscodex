import { z } from "zod";

// Story structure contracts (PLN-001…020) shared by API routes, services and the browser.
// Text limits match the CHECK constraints in the `structure` migration.

export const SCENE_STATUSES = ["planned", "drafted", "revised", "final"] as const;
export const sceneStatusSchema = z.enum(SCENE_STATUSES);
export type SceneStatus = z.infer<typeof sceneStatusSchema>;
export const SCENE_STATUS_LABEL: Record<SceneStatus, string> = {
  planned: "Planned",
  drafted: "Drafted",
  revised: "Revised",
  final: "Final",
};

/** Story label palette from DESIGN.md §3 (ADR-045). Always shown with the label's name. */
export const LABEL_COLORS = [
  "madder",
  "ochre",
  "moss",
  "verdigris",
  "indigo",
  "plum",
  "slate",
  "rust",
  "sand",
  "graphite",
] as const;
export const labelColorSchema = z.enum(LABEL_COLORS);
export type LabelColor = z.infer<typeof labelColorSchema>;
export const LABEL_COLOR_NAME: Record<LabelColor, string> = {
  madder: "Madder",
  ochre: "Ochre",
  moss: "Moss",
  verdigris: "Verdigris",
  indigo: "Indigo",
  plum: "Plum",
  slate: "Slate",
  rust: "Rust",
  sand: "Sand",
  graphite: "Graphite",
};

export type NodeKind = "act" | "chapter" | "scene";

const text = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters.`);
const id = z.uuid();
const expectedVersion = z.int().min(1);
/** Where to insert among siblings: a sibling id to go after, null for first, absent for last. */
const afterId = id.nullable();

// ----- Create ---------------------------------------------------------------------------

export const actCreateSchema = z.strictObject({
  title: text(200).optional(),
  summary: text(5000).optional(),
  afterId: afterId.optional(),
});
export type ActCreate = z.infer<typeof actCreateSchema>;

export const chapterCreateSchema = z.strictObject({
  title: text(200).optional(),
  subtitle: text(200).optional(),
  summary: text(5000).optional(),
  afterId: afterId.optional(),
});
export type ChapterCreate = z.infer<typeof chapterCreateSchema>;

const labelIds = z
  .array(id)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, {
    error: "A label is listed twice.",
  });

export const sceneCreateSchema = z.strictObject({
  title: text(200).optional(),
  subtitle: text(200).optional(),
  summary: text(5000).optional(),
  status: sceneStatusSchema.optional(),
  povCharacter: text(200).optional(),
  aiExcluded: z.boolean().optional(),
  labelIds: labelIds.optional(),
  afterId: afterId.optional(),
});
export type SceneCreate = z.infer<typeof sceneCreateSchema>;

// ----- Update ---------------------------------------------------------------------------

const nothingToChange = (value: Record<string, unknown>) =>
  Object.keys(value).some((key) => key !== "expectedVersion");

export const actUpdateSchema = z
  .strictObject({
    expectedVersion,
    title: text(200).optional(),
    summary: text(5000).optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type ActUpdate = z.infer<typeof actUpdateSchema>;

export const chapterUpdateSchema = z
  .strictObject({
    expectedVersion,
    title: text(200).optional(),
    subtitle: text(200).optional(),
    summary: text(5000).optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type ChapterUpdate = z.infer<typeof chapterUpdateSchema>;

export const sceneUpdateSchema = z
  .strictObject({
    expectedVersion,
    title: text(200).optional(),
    subtitle: text(200).optional(),
    summary: text(5000).optional(),
    status: sceneStatusSchema.optional(),
    povCharacter: text(200).optional(),
    /** A character entry visible from the novel (ADR-062); null clears it. */
    povEntryId: id.nullable().optional(),
    aiExcluded: z.boolean().optional(),
    /** Replaces the scene's labels. */
    labelIds: labelIds.optional(),
    /** Replaces the scene's manual Codex references (CDX-012). */
    referenceIds: z
      .array(id)
      .max(200)
      .refine((ids) => new Set(ids).size === ids.length, { error: "An entry is listed twice." })
      .optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type SceneUpdate = z.infer<typeof sceneUpdateSchema>;

// ----- Structural operations ------------------------------------------------------------

/** Move a node: `parentId` is the new act (for a chapter) or chapter (for a scene). */
export const moveSchema = z.strictObject({
  expectedVersion,
  parentId: id.optional(),
  afterId,
});
export type MoveRequest = z.infer<typeof moveSchema>;

export const STRUCTURE_ACTIONS = ["archive", "unarchive"] as const;
export const structureLifecycleSchema = z.strictObject({
  expectedVersion,
  action: z.enum(STRUCTURE_ACTIONS),
  /**
   * Restore into this active parent when the original parent is still archived
   * (ADR-043). The node goes to the end of the destination.
   */
  destinationId: id.optional(),
});
export type StructureLifecycle = z.infer<typeof structureLifecycleSchema>;

export const duplicateSchema = z.strictObject({ expectedVersion });
export type DuplicateRequest = z.infer<typeof duplicateSchema>;

/** Split a chapter before `atId` (a scene), or an act before `atId` (a chapter). */
export const splitSchema = z.strictObject({
  expectedVersion,
  atId: id,
  title: text(200).optional(),
});
export type SplitRequest = z.infer<typeof splitSchema>;

// ----- Labels ---------------------------------------------------------------------------

const labelName = z
  .string()
  .trim()
  .min(1, "Enter a label name.")
  .max(60, "Keep label names under 60 characters.");

export const labelCreateSchema = z.strictObject({
  name: labelName,
  color: labelColorSchema.optional(),
});
export type LabelCreate = z.infer<typeof labelCreateSchema>;

export const labelUpdateSchema = z
  .strictObject({
    expectedVersion,
    name: labelName.optional(),
    color: labelColorSchema.optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type LabelUpdate = z.infer<typeof labelUpdateSchema>;

export const labelDeleteSchema = z.strictObject({ expectedVersion });

// ----- Templates (ADR-046) --------------------------------------------------------------

export const TEMPLATE_LIMITS = {
  acts: 50,
  chaptersPerAct: 200,
  scenesPerChapter: 200,
  scenes: 2000,
};

const templateScene = z.strictObject({ title: text(200), summary: text(5000).default("") });
const templateChapter = z.strictObject({
  title: text(200),
  summary: text(5000).default(""),
  scenes: z.array(templateScene).max(TEMPLATE_LIMITS.scenesPerChapter).default([]),
});
const templateAct = z.strictObject({
  title: text(200),
  summary: text(5000).default(""),
  chapters: z.array(templateChapter).max(TEMPLATE_LIMITS.chaptersPerAct).default([]),
});
export const templateBodySchema = z
  .strictObject({ acts: z.array(templateAct).min(1).max(TEMPLATE_LIMITS.acts) })
  .refine(
    (body) =>
      body.acts.reduce(
        (total, act) => total + act.chapters.reduce((sum, ch) => sum + ch.scenes.length, 0),
        0,
      ) <= TEMPLATE_LIMITS.scenes,
    { error: `A template can hold at most ${TEMPLATE_LIMITS.scenes} scenes.` },
  );
export type TemplateBody = z.infer<typeof templateBodySchema>;

export const templateCreateSchema = z.strictObject({
  name: z.string().trim().min(1, "Enter a name.").max(120, "Keep the name under 120 characters."),
  description: text(1000).optional(),
  /** Save this novel's active structure (titles and summaries only). */
  fromNovelId: id,
  /** Also save its labels, its own Codex fields and its writing and export defaults (ADR-117). */
  includeSetup: z.boolean().default(false),
});
export type TemplateCreate = z.infer<typeof templateCreateSchema>;

/** Built-in template ids look like `builtin:three-act`; user templates are UUIDs. */
export const templateIdSchema = z.union([z.uuid(), z.string().regex(/^builtin:[a-z0-9-]{1,40}$/)]);

export const templateApplySchema = z.strictObject({ templateId: templateIdSchema });
export type TemplateApply = z.infer<typeof templateApplySchema>;
/** Create from Outline (PLN-017): the pasted text; limits are checked by the parser. */
export const outlineCreateSchema = z.strictObject({ text: z.string().min(1).max(200_000) });

// ----- Responses ------------------------------------------------------------------------

export interface LabelDto {
  id: string;
  name: string;
  color: LabelColor;
  version: number;
}

export interface SceneDto {
  id: string;
  chapterId: string;
  title: string;
  subtitle: string;
  summary: string;
  status: SceneStatus;
  povCharacter: string;
  /** The POV character's Codex entry, if linked (ADR-062). */
  povEntryId: string | null;
  aiExcluded: boolean;
  labelIds: string[];
  /** Manual Codex references (CDX-012). */
  referenceIds: string[];
  version: number;
  archivedAt: string | null;
  /** Prose words (ADR-054); 0 until the scene is written. */
  wordCount: number;
}

export interface ChapterDto {
  id: string;
  actId: string;
  title: string;
  subtitle: string;
  summary: string;
  version: number;
  archivedAt: string | null;
  scenes: SceneDto[];
}

export interface ActDto {
  id: string;
  title: string;
  summary: string;
  version: number;
  archivedAt: string | null;
  chapters: ChapterDto[];
}

/** The active structure of one novel, in story order. Grid and Outline both render this. */
export interface StructureDto {
  novelId: string;
  acts: ActDto[];
  labels: LabelDto[];
}

/** One archived node shown in the archive manager (only the topmost archived node). */
export interface ArchivedItemDto {
  kind: NodeKind;
  id: string;
  title: string;
  summary: string;
  archivedAt: string;
  version: number;
  /** The node it belongs to and whether that is archived too (then a destination is needed). */
  parent: { kind: "act" | "chapter"; id: string; title: string; archived: boolean } | null;
  contains: { chapters: number; scenes: number };
}

/** Result of a move: the node's new parent and version (the client already moved it). */
export interface MoveResultDto {
  id: string;
  parentId: string;
  version: number;
}

export interface TemplateDto {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  counts: { acts: number; chapters: number; scenes: number };
  /** What else a new novel gets from it (ADR-117); null for outline-only templates. */
  setup: { labels: number; fields: number; settings: boolean } | null;
}

// ----- Scene details history (ADR-114, PLN-015) ----------------------------------------

export const SCENE_DETAIL_FIELDS = [
  "title",
  "subtitle",
  "summary",
  "status",
  "povCharacter",
  "povEntryId",
  "aiExcluded",
  "labelIds",
] as const;
export type SceneDetailField = (typeof SCENE_DETAIL_FIELDS)[number];

export const SCENE_DETAIL_LABEL: Record<SceneDetailField, string> = {
  title: "Title",
  subtitle: "Subtitle",
  summary: "Summary",
  status: "Status",
  povCharacter: "Point of view",
  povEntryId: "Point-of-view entry",
  aiExcluded: "Kept from AI",
  labelIds: "Labels",
};

export type SceneDetailValue = string | boolean | string[] | null;
export type SceneDetailValues = Record<SceneDetailField, SceneDetailValue>;

export interface SceneDetailChangeItemDto {
  field: SceneDetailField;
  /** Readable values: label and entry names, status names, Yes/No. */
  from: string;
  to: string;
}

export interface SceneDetailChangeDto {
  id: string;
  reason: "changed" | "restored";
  /** Restores: the change that was undone. */
  restoredFromId: string | null;
  sceneVersion: number;
  createdAt: string;
  changes: SceneDetailChangeItemDto[];
}

export interface SceneDetailHistoryDto {
  createdAt: string;
  changes: SceneDetailChangeDto[];
}

export const sceneDetailRestoreSchema = z.strictObject({ expectedVersion });
export type SceneDetailRestore = z.infer<typeof sceneDetailRestoreSchema>;

export interface SceneDetailRestoreDto {
  scene: SceneDto;
  /** Fields left as they are because what they pointed to is gone (a label, an entry). */
  skipped: SceneDetailField[];
}
