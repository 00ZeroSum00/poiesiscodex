import { z } from "zod";
import { labelColorSchema, type LabelColor } from "@/shared/schemas/structure.ts";

// Codex and snippet contracts (CDX-*, SNP-*, LIB-009/010) shared by routes, services and the
// browser. Text limits match the CHECK constraints in the `codex` migration.

export const CODEX_TYPES = ["character", "location", "item", "lore", "subplot", "other"] as const;
export const codexTypeSchema = z.enum(CODEX_TYPES);
export type CodexType = z.infer<typeof codexTypeSchema>;
export const CODEX_TYPE_LABEL: Record<CodexType, string> = {
  character: "Character",
  location: "Location",
  item: "Item",
  lore: "Lore",
  subplot: "Subplot",
  other: "Other",
};
export const CODEX_TYPE_PLURAL: Record<CodexType, string> = {
  character: "Characters",
  location: "Locations",
  item: "Items",
  lore: "Lore",
  subplot: "Subplots",
  other: "Other",
};

/** ADR-065, OD-06. Stored now; the context engine enforces it from Phase 8. */
export const CODEX_VISIBILITIES = ["always", "detected", "manual", "never"] as const;
export const codexVisibilitySchema = z.enum(CODEX_VISIBILITIES);
export type CodexVisibility = z.infer<typeof codexVisibilitySchema>;
export const CODEX_VISIBILITY_LABEL: Record<CodexVisibility, string> = {
  always: "Always",
  detected: "When mentioned or referenced",
  manual: "Only when I add it",
  never: "Never",
};

export const SNIPPET_VISIBILITIES = ["always", "manual", "never"] as const;
export const snippetVisibilitySchema = z.enum(SNIPPET_VISIBILITIES);
export type SnippetVisibility = z.infer<typeof snippetVisibilitySchema>;
export const SNIPPET_VISIBILITY_LABEL: Record<SnippetVisibility, string> = {
  always: "Always",
  manual: "Only when I add it",
  never: "Never",
};

export const FIELD_KINDS = ["text", "rich_text", "choice", "entry_ref"] as const;
export const fieldKindSchema = z.enum(FIELD_KINDS);
export type FieldKind = z.infer<typeof fieldKindSchema>;
export const FIELD_KIND_LABEL: Record<FieldKind, string> = {
  text: "Single line",
  rich_text: "Rich text",
  choice: "Choice",
  entry_ref: "Codex entry",
};

export const MENTION_SOURCES = ["scene", "summary", "snippet", "entry"] as const;
export const mentionSourceSchema = z.enum(MENTION_SOURCES);
export type MentionSource = z.infer<typeof mentionSourceSchema>;
export const MENTION_SOURCE_LABEL: Record<MentionSource, string> = {
  scene: "Manuscript",
  summary: "Scene summaries",
  snippet: "Musings",
  entry: "Other Codex entries",
};

export const PROGRESSION_OPERATIONS = ["append", "replace", "field"] as const;
export const progressionOperationSchema = z.enum(PROGRESSION_OPERATIONS);
export type ProgressionOperation = z.infer<typeof progressionOperationSchema>;
export const PROGRESSION_OPERATION_LABEL: Record<ProgressionOperation, string> = {
  append: "Add to the description",
  replace: "Replace the description",
  field: "Change a field",
};

/** Original starter set of snippet categories (SNP-004); any text is allowed. */
export const SNIPPET_STARTER_CATEGORIES = [
  "Research",
  "Style guide",
  "Glossary",
  "Chronology",
  "Ideas",
  "Deleted passages",
  "Chapter notes",
  "Checklist",
] as const;

export const SCOPES = ["novel", "series"] as const;
export const scopeSchema = z.enum(SCOPES);
export type Scope = z.infer<typeof scopeSchema>;

const text = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters.`);
const required = (max: number) =>
  z.string().trim().min(1, "This can't be empty.").max(max, `Keep this under ${max} characters.`);
const id = z.uuid();
const expectedVersion = z.int().min(1);
const docSchema = z.looseObject({ type: z.literal("doc") });
const unique = (list: readonly unknown[]) => new Set(list).size === list.length;

const nothingToChange = (value: Record<string, unknown>) =>
  Object.keys(value).some((key) => key !== "expectedVersion");

export const httpLinkSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }, "Use a web address starting with http:// or https://.");

export const entryLinkSchema = z.strictObject({ label: text(120), url: httpLinkSchema });
export type EntryLink = z.infer<typeof entryLinkSchema>;

const aliasList = z
  .array(required(120))
  .max(50, "Up to 50 at a time.")
  .refine((list) => unique(list.map((value) => value.toLowerCase())), "Listed twice.");

// ----- Entries ----------------------------------------------------------------------------

export const entryCreateSchema = z.strictObject({
  type: codexTypeSchema,
  name: required(200),
  /** "series" puts the entry in the novel's series (shared by every book). */
  scope: scopeSchema.default("novel"),
  category: text(80).optional(),
  aliases: aliasList.optional(),
});
export type EntryCreate = z.infer<typeof entryCreateSchema>;

export const entryUpdateSchema = z
  .strictObject({
    expectedVersion,
    name: required(200).optional(),
    type: codexTypeSchema.optional(),
    category: text(80).optional(),
    description: docSchema.optional(),
    research: docSchema.optional(),
    links: z.array(entryLinkSchema).max(30).optional(),
    color: labelColorSchema.nullable().optional(),
    aiVisibility: codexVisibilitySchema.optional(),
    trackingEnabled: z.boolean().optional(),
    caseSensitive: z.boolean().optional(),
    pluralize: z.boolean().optional(),
    trackIn: z.array(mentionSourceSchema).max(4).refine(unique, "Listed twice.").optional(),
    /** Replace the whole list. */
    aliases: aliasList.optional(),
    exclusions: aliasList.optional(),
    tagIds: z.array(id).max(30).refine(unique, "Listed twice.").optional(),
    /** Field values by field id; null clears a value. Validated per field kind. */
    fields: z.record(id, z.unknown()).optional(),
    thumbnailAssetId: id.nullable().optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type EntryUpdate = z.infer<typeof entryUpdateSchema>;

export const ENTRY_ACTIONS = ["archive", "unarchive", "trash", "restore"] as const;
export const entryLifecycleSchema = z.strictObject({
  action: z.enum(ENTRY_ACTIONS),
  expectedVersion,
});
export type EntryLifecycle = z.infer<typeof entryLifecycleSchema>;

export const entryListQuerySchema = z.strictObject({
  q: text(200).optional(),
  type: codexTypeSchema.optional(),
  tagId: id.optional(),
  show: z.enum(["active", "archived", "trash"]).default("active"),
});
export type EntryListQuery = z.infer<typeof entryListQuerySchema>;

/** Move an entry between its novel and that novel's series (LIB-009). */
export const entryScopeSchema = z.strictObject({
  expectedVersion,
  to: scopeSchema,
  /** For a series entry moving to one novel: which book. */
  novelId: id.optional(),
  /** Required when the preview listed anything that would become invalid. */
  confirm: z.literal("detach").optional(),
});
export type EntryScopeChange = z.infer<typeof entryScopeSchema>;

export const entryScopeQuerySchema = z.strictObject({
  to: scopeSchema,
  novelId: id.optional(),
});

// ----- Tags -------------------------------------------------------------------------------

export const tagCreateSchema = z.strictObject({
  name: required(40),
  color: labelColorSchema.default("slate"),
});
export type TagCreate = z.infer<typeof tagCreateSchema>;

export const tagUpdateSchema = z
  .strictObject({
    expectedVersion,
    name: required(40).optional(),
    color: labelColorSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.color !== undefined, {
    error: "Nothing to change.",
  });
export type TagUpdate = z.infer<typeof tagUpdateSchema>;
export const tagDeleteSchema = z.strictObject({ expectedVersion });

// ----- Custom fields ----------------------------------------------------------------------

export const choiceOptionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  label: required(60),
  color: labelColorSchema.default("slate"),
});
export type ChoiceOption = z.infer<typeof choiceOptionSchema>;
const options = z
  .array(choiceOptionSchema)
  .max(40)
  .refine((list) => unique(list.map((option) => option.id)), "An option is listed twice.");

export const fieldCreateSchema = z.strictObject({
  scope: scopeSchema.default("novel"),
  label: required(80),
  kind: fieldKindSchema,
  options: options.optional(),
  appliesTo: z.array(codexTypeSchema).max(6).refine(unique, "Listed twice.").optional(),
  aiVisible: z.boolean().optional(),
});
export type FieldCreate = z.infer<typeof fieldCreateSchema>;

export const fieldUpdateSchema = z
  .strictObject({
    expectedVersion,
    label: required(80).optional(),
    options: options.optional(),
    appliesTo: z.array(codexTypeSchema).max(6).refine(unique, "Listed twice.").optional(),
    aiVisible: z.boolean().optional(),
    /** Change the kind; existing values are converted or cleared (ADR-058). */
    kind: fieldKindSchema.optional(),
    /** Move after this field (null: first). */
    afterId: id.nullable().optional(),
    archived: z.boolean().optional(),
    /** Required when the change affects stored values (see the impact count). */
    confirm: z.literal(true).optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type FieldUpdate = z.infer<typeof fieldUpdateSchema>;

export const fieldDeleteSchema = z.strictObject({
  expectedVersion,
  confirm: z.literal(true).optional(),
});

/** Value shapes per kind. `entry_ref` values are entry ids, checked for scope by the service. */
export const FIELD_VALUE_SCHEMAS = {
  text: text(500),
  rich_text: docSchema,
  choice: z.string().regex(/^[a-z0-9-]{1,40}$/),
  entry_ref: id,
} as const;

// ----- Relations --------------------------------------------------------------------------

/**
 * Family roles as stored (ADR-130, ADR-138). Parent, grandparent and aunt/uncle links point
 * from the elder (source) to the younger (target); the others are mutual.
 */
export const FAMILY_ROLES = [
  "none",
  "parent_biological",
  "parent_other",
  "parent_step",
  "grandparent",
  "aunt_uncle",
  "partner",
  "engaged",
  "married",
  "divorced",
  "sibling",
  "half_sibling",
  "step_sibling",
  "cousin",
] as const;
export type FamilyRole = (typeof FAMILY_ROLES)[number];

/** One-way roles, elder → younger. */
export const ELDER_ROLES = [
  "parent_biological",
  "parent_other",
  "parent_step",
  "grandparent",
  "aunt_uncle",
] as const satisfies readonly FamilyRole[];
/** Roles that make the source a parent of the target (they place people in a tree). */
export const PARENT_ROLES = [
  "parent_biological",
  "parent_other",
  "parent_step",
] as const satisfies readonly FamilyRole[];
export const PARTNER_ROLES = [
  "partner",
  "engaged",
  "married",
  "divorced",
] as const satisfies readonly FamilyRole[];
export const SIBLING_ROLES = [
  "sibling",
  "half_sibling",
  "step_sibling",
] as const satisfies readonly FamilyRole[];

export const isElderRole = (role: FamilyRole): boolean =>
  (ELDER_ROLES as readonly FamilyRole[]).includes(role);
export const isParentRole = (role: FamilyRole): role is (typeof PARENT_ROLES)[number] =>
  (PARENT_ROLES as readonly FamilyRole[]).includes(role);
export const isPartnerRole = (role: FamilyRole): role is (typeof PARTNER_ROLES)[number] =>
  (PARTNER_ROLES as readonly FamilyRole[]).includes(role);
export const isSiblingRole = (role: FamilyRole): role is (typeof SIBLING_ROLES)[number] =>
  (SIBLING_ROLES as readonly FamilyRole[]).includes(role);

/** The direction a family role forces (null: not family, the author's choice stands). */
export function familyDirectional(role: FamilyRole): boolean | null {
  if (role === "none") return null;
  return isElderRole(role);
}

/** The words chosen for one side of a family link (ADR-138). */
export const FAMILY_WORDS = ["neutral", "masculine", "feminine"] as const;
export type FamilyWord = (typeof FAMILY_WORDS)[number];

/**
 * A family role as seen from the entry the relation is added on: a younger-side choice
 * ("child_…", "grandchild", "niece_nephew") stores the other entry as the elder.
 */
export const FAMILY_CHOICES = [
  "none",
  "parent_biological",
  "parent_other",
  "parent_step",
  "child_biological",
  "child_other",
  "child_step",
  "grandparent",
  "grandchild",
  "aunt_uncle",
  "niece_nephew",
  "sibling",
  "half_sibling",
  "step_sibling",
  "cousin",
  "partner",
  "engaged",
  "married",
  "divorced",
] as const;
export type FamilyChoice = (typeof FAMILY_CHOICES)[number];

const YOUNGER_OF: Partial<Record<FamilyChoice, FamilyRole>> = {
  child_biological: "parent_biological",
  child_other: "parent_other",
  child_step: "parent_step",
  grandchild: "grandparent",
  niece_nephew: "aunt_uncle",
};
const YOUNGER_CHOICE: Partial<Record<FamilyRole, FamilyChoice>> = {
  parent_biological: "child_biological",
  parent_other: "child_other",
  parent_step: "child_step",
  grandparent: "grandchild",
  aunt_uncle: "niece_nephew",
};

/** The stored role of a choice, and whether the choosing entry is the target (younger). */
export function storedFamilyRole(choice: FamilyChoice): { role: FamilyRole; younger: boolean } {
  const role = YOUNGER_OF[choice];
  return role ? { role, younger: true } : { role: choice as FamilyRole, younger: false };
}

/** A stored role as seen from its source (`isSource`) or its target. */
export function familyChoiceFrom(role: FamilyRole, isSource: boolean): FamilyChoice {
  if (!isSource) {
    const younger = YOUNGER_CHOICE[role];
    if (younger) return younger;
  }
  return role;
}

/** [neutral, masculine, feminine] wording of each choice, read “<entry> … <other>”. */
const FAMILY_WORDING: Record<FamilyChoice, readonly [string, string, string]> = {
  none: ["Not family", "Not family", "Not family"],
  parent_biological: ["Parent of", "Father of", "Mother of"],
  parent_other: [
    "Parent of (adoptive or other)",
    "Father of (adoptive or other)",
    "Mother of (adoptive or other)",
  ],
  parent_step: ["Step-parent of", "Stepfather of", "Stepmother of"],
  child_biological: ["Child of", "Son of", "Daughter of"],
  child_other: [
    "Child of (adoptive or other)",
    "Son of (adoptive or other)",
    "Daughter of (adoptive or other)",
  ],
  child_step: ["Stepchild of", "Stepson of", "Stepdaughter of"],
  grandparent: ["Grandparent of", "Grandfather of", "Grandmother of"],
  grandchild: ["Grandchild of", "Grandson of", "Granddaughter of"],
  aunt_uncle: ["Aunt or uncle of", "Uncle of", "Aunt of"],
  niece_nephew: ["Niece or nephew of", "Nephew of", "Niece of"],
  sibling: ["Sibling of", "Brother of", "Sister of"],
  half_sibling: ["Half-sibling of", "Half-brother of", "Half-sister of"],
  step_sibling: ["Step-sibling of", "Stepbrother of", "Stepsister of"],
  cousin: ["Cousin of", "Cousin of", "Cousin of"],
  partner: ["Partner of", "Partner of", "Partner of"],
  engaged: ["Engaged to", "Engaged to", "Engaged to"],
  married: ["Married to", "Husband of", "Wife of"],
  divorced: ["Divorced from", "Ex-husband of", "Ex-wife of"],
};
const WORD_INDEX: Record<FamilyWord, 0 | 1 | 2> = { neutral: 0, masculine: 1, feminine: 2 };

/** How a choice reads with the describing entry's word: “Son of”, “Mother of”, “Married to”. */
export function familyLabel(choice: FamilyChoice, word: FamilyWord = "neutral"): string {
  return FAMILY_WORDING[choice][WORD_INDEX[word]];
}

/** The role picker's groups, in order (P17-04): each choice once. */
export const FAMILY_CHOICE_GROUPS: readonly { label: string; choices: readonly FamilyChoice[] }[] =
  [
    {
      label: "Parents and children",
      choices: [
        "parent_biological",
        "child_biological",
        "parent_other",
        "child_other",
        "parent_step",
        "child_step",
      ],
    },
    { label: "Siblings", choices: ["sibling", "half_sibling", "step_sibling"] },
    { label: "Partners", choices: ["partner", "engaged", "married", "divorced"] },
    {
      label: "Extended family",
      choices: ["grandparent", "grandchild", "aunt_uncle", "niece_nephew", "cousin"],
    },
  ];

/** How the other entry sees a choice made on this one: “Child of” ↔ “Parent of”. */
export function familyCounterpart(choice: FamilyChoice): FamilyChoice {
  const { role, younger } = storedFamilyRole(choice);
  return familyChoiceFrom(role, younger);
}

/** The neutral wording of each choice (pickers, older call sites). */
export const FAMILY_CHOICE_LABEL = Object.fromEntries(
  FAMILY_CHOICES.map((choice) => [choice, familyLabel(choice)]),
) as Record<FamilyChoice, string>;

/** Whether the words of a choice differ by word (a picker shows the word choice only then). */
export function familyHasWords(choice: FamilyChoice): boolean {
  const [n, m, f] = FAMILY_WORDING[choice];
  return n !== m || n !== f;
}

/** A stored link worded from one end: the describing entry's word picks the words. */
export function familyLabelFrom(
  link: { family: FamilyRole; sourceWord: FamilyWord; targetWord: FamilyWord },
  isSource: boolean,
): string {
  return familyLabel(
    familyChoiceFrom(link.family, isSource),
    isSource ? link.sourceWord : link.targetWord,
  );
}

export const relationCreateSchema = z.strictObject({
  targetId: id,
  kind: text(80).default(""),
  directional: z.boolean().default(true),
  notes: text(2000).default(""),
  family: z.enum(FAMILY_CHOICES).default("none"),
  /** Family only: the word for this entry (“Son”) and for the other (“Mother”). */
  word: z.enum(FAMILY_WORDS).default("neutral"),
  otherWord: z.enum(FAMILY_WORDS).default("neutral"),
});
export type RelationCreate = z.infer<typeof relationCreateSchema>;

export const relationUpdateSchema = z
  .strictObject({
    expectedVersion,
    kind: text(80).optional(),
    directional: z.boolean().optional(),
    notes: text(2000).optional(),
    /** As stored: the relation's source stays the elder. */
    family: z.enum(FAMILY_ROLES).optional(),
    /** As stored: the words for the source and the target (family links only). */
    sourceWord: z.enum(FAMILY_WORDS).optional(),
    targetWord: z.enum(FAMILY_WORDS).optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type RelationUpdate = z.infer<typeof relationUpdateSchema>;

export const relationDeleteSchema = z.strictObject({ expectedVersion });

// ----- Progressions -----------------------------------------------------------------------

export const progressionCreateSchema = z
  .strictObject({
    anchorSceneId: id,
    operation: progressionOperationSchema,
    fieldId: id.optional(),
    value: z.unknown(),
    note: text(500).default(""),
    aiVisible: z.boolean().default(true),
  })
  .refine((value) => (value.operation === "field") === (value.fieldId !== undefined), {
    error: "Choose a field for a field change, and only then.",
  });
export type ProgressionCreate = z.infer<typeof progressionCreateSchema>;

export const progressionUpdateSchema = z
  .strictObject({
    expectedVersion,
    anchorSceneId: id.optional(),
    value: z.unknown().optional(),
    note: text(500).optional(),
    aiVisible: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type ProgressionUpdate = z.infer<typeof progressionUpdateSchema>;

export const resolveQuerySchema = z.strictObject({
  sceneId: id,
  inclusive: z.enum(["0", "1"]).default("1"),
});

// ----- Series membership impact (LIB-010) -------------------------------------------------

export const MEMBERSHIP_RESOLUTIONS = ["detach", "copy"] as const;
export const membershipResolutionSchema = z.enum(MEMBERSHIP_RESOLUTIONS);
export type MembershipResolution = z.infer<typeof membershipResolutionSchema>;

// ----- Snippets ---------------------------------------------------------------------------

export const snippetCreateSchema = z.strictObject({
  scope: scopeSchema.default("novel"),
  title: required(200),
  category: text(60).optional(),
  doc: docSchema.optional(),
});
export type SnippetCreate = z.infer<typeof snippetCreateSchema>;

export const snippetUpdateSchema = z
  .strictObject({
    expectedVersion,
    title: required(200).optional(),
    category: text(60).optional(),
    starred: z.boolean().optional(),
    pinned: z.boolean().optional(),
    aiVisibility: snippetVisibilitySchema.optional(),
  })
  .refine(nothingToChange, { error: "Nothing to change." });
export type SnippetUpdate = z.infer<typeof snippetUpdateSchema>;

export const snippetLifecycleSchema = entryLifecycleSchema;

export const snippetListQuerySchema = z.strictObject({
  q: text(200).optional(),
  category: text(60).optional(),
  show: z.enum(["active", "archived", "trash"]).default("active"),
});
export type SnippetListQuery = z.infer<typeof snippetListQuerySchema>;

// ----- History, export ---------------------------------------------------------------------

export const codexCheckpointSchema = z.strictObject({ label: text(120).default("") });
/** Restoring checks the version the author is looking at (entry version / snippet body version). */
export const codexRestoreSchema = z.strictObject({ expectedVersion: z.int().min(0) });
export const snippetExportQuerySchema = z.strictObject({
  format: z.enum(["markdown", "text"]).default("markdown"),
});

// ----- DTOs -------------------------------------------------------------------------------

export interface DocShape {
  type: "doc";
  content?: unknown[];
}

export interface ScopeDto {
  kind: Scope;
  id: string;
  title: string;
}

export interface TagDto {
  id: string;
  name: string;
  color: LabelColor;
  version: number;
}

export interface EntrySummaryDto {
  id: string;
  type: CodexType;
  name: string;
  category: string;
  scope: ScopeDto;
  color: LabelColor | null;
  /** Thumbnail URL, when there is one. */
  thumbnail: string | null;
  aliases: string[];
  tagIds: string[];
  aiVisibility: CodexVisibility;
  wordCount: number;
  version: number;
  archivedAt: string | null;
  deletedAt: string | null;
}

export interface EntryDto extends EntrySummaryDto {
  description: DocShape;
  research: DocShape;
  links: EntryLink[];
  exclusions: string[];
  trackingEnabled: boolean;
  caseSensitive: boolean;
  pluralize: boolean;
  trackIn: MentionSource[];
  fields: Record<string, unknown>;
  thumbnailAssetId: string | null;
  /** The picture's crop in its stored original, for re-cropping (CDX-002). */
  thumbnailCrop: { x: number; y: number; width: number; height: number } | null;
  thumbnailAlt: string;
  updatedAt: string;
}

export interface FieldDto {
  id: string;
  scope: ScopeDto;
  label: string;
  kind: FieldKind;
  options: ChoiceOption[];
  appliesTo: CodexType[];
  aiVisible: boolean;
  version: number;
  archivedAt: string | null;
  /** How many entries have a value for this field. */
  valueCount: number;
}

/** What a field change would do to stored values (ADR-058). */
export interface FieldImpactDto {
  values: number;
  converted: number;
  cleared: number;
  progressions: number;
}

export interface RelationDto {
  id: string;
  /** "out": this entry is the source; "in": a reverse view of another entry's relation. */
  direction: "out" | "in";
  kind: string;
  directional: boolean;
  /** As stored: with direction "out" and an elder role, this entry is the elder. */
  family: FamilyRole;
  /** As stored (ADR-138): the source's and the target's words. */
  sourceWord: FamilyWord;
  targetWord: FamilyWord;
  /** The family link worded from this entry (“Son of”), or null when not family. */
  familyLabel: string | null;
  /** E.g. more than two biological parents (a warning, never a refusal). */
  warning: string | null;
  notes: string;
  version: number;
  other: { id: string; name: string; type: CodexType; scope: ScopeDto; archived: boolean };
}

export interface SceneLabelDto {
  sceneId: string;
  novelId: string;
  /** "Book · Chapter · Scene" style label. */
  label: string;
  archived: boolean;
}

export type ProgressionWarning =
  | "anchor_archived"
  | "anchor_out_of_scope"
  | "anchor_missing"
  | "field_missing"
  | "same_field_same_scene";

export const PROGRESSION_WARNING_TEXT: Record<ProgressionWarning, string> = {
  anchor_archived: "Its scene is archived, so it is left out until you move or restore it.",
  anchor_out_of_scope: "Its scene is in a book this entry no longer belongs to, so it is left out.",
  anchor_missing: "Its scene no longer exists, so it is left out.",
  field_missing: "The field it changes was deleted or archived, so it is left out.",
  same_field_same_scene:
    "Another change to the same field happens at the same scene; they apply in the order created.",
};

export interface ProgressionDto {
  id: string;
  anchor: SceneLabelDto;
  operation: ProgressionOperation;
  fieldId: string | null;
  value: unknown;
  note: string;
  sequence: number;
  aiVisible: boolean;
  version: number;
  archivedAt: string | null;
  warning: ProgressionWarning | null;
}

export interface ResolvedEntryDto {
  sceneId: string;
  inclusive: boolean;
  description: DocShape;
  fields: Record<string, unknown>;
  applied: string[];
  later: string[];
  warnings: { progressionId: string; reason: ProgressionWarning }[];
}

/**
 * Where a scene sits, for grouping (P17-05, CDX-022): its book (in a series), act, chapter
 * and scene, each worded as the author sees them, and its place in story order.
 */
export interface ScenePlaceDto {
  /** Only when the scope has more than one book: “Book 2 · Kindling” (or “Book 1.5 · …”). */
  book: { id: string; label: string } | null;
  act: { id: string; label: string };
  chapter: { id: string; label: string };
  scene: { id: string; label: string };
  /** Index in story order across the scope's books. */
  order: number;
  /** The scene, its chapter, act or book is archived. */
  archived: boolean;
}

export interface MentionDto {
  sourceType: MentionSource;
  sourceId: string;
  sceneId: string | null;
  novelId: string | null;
  /** Where it is, for display. */
  label: string;
  /** For scene text and summaries in the entry's scope: book, act, chapter, scene. */
  place: ScenePlaceDto | null;
  /** Before / match / after, see `splitExcerpt`. */
  excerpt: string;
  /** Position of this match among this entry's matches in the same source (jump to it). */
  occurrence: number;
  candidate: boolean;
  candidates: { id: string; name: string }[];
}

export interface MentionTimelineDto {
  sceneId: string;
  label: string;
  mentions: number;
  referenced: boolean;
}

export interface EntryMentionsDto {
  index: { pending: number; failed: number; stale: number };
  counts: { mentions: number; scenes: number; references: number; candidates: number };
  mentions: MentionDto[];
  timeline: MentionTimelineDto[];
}

export interface ScopeImpactDto {
  progressions: { id: string; anchor: SceneLabelDto }[];
  references: SceneLabelDto[];
  povScenes: SceneLabelDto[];
  relations: { id: string; otherName: string }[];
  fieldValues: number;
}

export interface MembershipImpactDto {
  /** Series entries this novel uses (references, POV, progressions in its scenes). */
  entries: { id: string; name: string; type: CodexType }[];
  progressions: number;
  references: number;
  povScenes: number;
  /** This novel's entries that relate to series entries. */
  relations: number;
}

export interface SnippetDto {
  id: string;
  scope: ScopeDto;
  title: string;
  doc: DocShape;
  bodyVersion: number;
  wordCount: number;
  category: string;
  starred: boolean;
  pinned: boolean;
  aiVisibility: SnippetVisibility;
  version: number;
  archivedAt: string | null;
  deletedAt: string | null;
  updatedAt: string;
}

export type SnippetSummaryDto = Omit<SnippetDto, "doc"> & { preview: string };

export interface EntryRevisionDto {
  id: string;
  entryVersion: number;
  reason: string;
  label: string;
  createdAt: string;
  name: string;
}

export interface SnippetRevisionDto {
  id: string;
  bodyVersion: number;
  reason: string;
  label: string;
  wordCount: number;
  createdAt: string;
  title: string;
}

// ----- Matrix (PLN-008, ADR-074) -----------------------------------------------------------

export interface MatrixEntryDto {
  id: string;
  name: string;
  type: CodexType;
  category: string;
  tags: string[];
  scope: "novel" | "series";
  /** Choice-field values: field id → option id. */
  choices: Record<string, string>;
}

export interface MatrixFieldDto {
  id: string;
  label: string;
  options: ChoiceOption[];
}

/** Where an entry appears in a scene. */
export interface MatrixCellDto {
  sceneId: string;
  entryId: string;
  pov: boolean;
  reference: boolean;
  /** Detected mentions in the scene's prose. */
  mentions: number;
}

export interface MatrixDto {
  entries: MatrixEntryDto[];
  fields: MatrixFieldDto[];
  cells: MatrixCellDto[];
}
