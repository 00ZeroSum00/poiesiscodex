// Story order and story-state resolution (ADR-063, CDX-013/014, MP§8). Pure functions over
// loaded data: nothing here reads or changes stored records.
//
// Story order is (series reading position, act rank, chapter rank, scene rank). A novel
// outside a series has position "" (it is its own whole story). Progressions anchored at or
// before the target scene apply in story order, ties broken by their sequence number.

export interface StoryPosition {
  /** The novel's series rank, or "" for a standalone novel. */
  book: string;
  act: string;
  chapter: string;
  scene: string;
}

/** Ranks are fractional-index keys compared code unit by code unit (ASCII). */
function compareKey(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareStory(a: StoryPosition, b: StoryPosition): number {
  return (
    compareKey(a.book, b.book) ||
    compareKey(a.act, b.act) ||
    compareKey(a.chapter, b.chapter) ||
    compareKey(a.scene, b.scene)
  );
}

/** Where an anchor scene stands, as seen from the entry's scope. */
export type AnchorState =
  | { ok: true; position: StoryPosition }
  | { ok: false; reason: "anchor_archived" | "anchor_out_of_scope" | "anchor_missing" };

export type ProgressionOperation = "append" | "replace" | "field";

export interface ProgressionInput {
  id: string;
  sequence: number;
  operation: ProgressionOperation;
  fieldId: string | null;
  /** append/replace: a note document; field: the field's value. */
  value: unknown;
  anchorSceneId: string;
  archived: boolean;
}

export interface NoteDoc {
  type: "doc";
  content?: unknown[];
}

export interface EntryState {
  description: NoteDoc;
  fields: Record<string, unknown>;
}

export type WarningReason =
  | "anchor_archived"
  | "anchor_out_of_scope"
  | "anchor_missing"
  | "field_missing"
  | "same_field_same_scene";

export interface ResolveWarning {
  progressionId: string;
  reason: WarningReason;
}

export interface ResolveResult {
  state: EntryState;
  /** IDs applied, in the order they were applied. */
  applied: string[];
  /** Valid progressions that come later in the story than the target. */
  later: string[];
  warnings: ResolveWarning[];
}

export interface ResolveOptions {
  /** A change anchored at the target scene applies there (default) or only after it. */
  inclusive?: boolean;
  /** Fields that exist (not archived); updates to other fields are excluded. */
  liveFields: ReadonlySet<string>;
}

function appendDocs(a: NoteDoc, b: unknown): NoteDoc {
  const extra =
    typeof b === "object" && b !== null && Array.isArray((b as NoteDoc).content)
      ? ((b as NoteDoc).content ?? [])
      : [];
  return { type: "doc", content: [...(a.content ?? []), ...extra] };
}

function asDoc(value: unknown, fallback: NoteDoc): NoteDoc {
  return typeof value === "object" && value !== null && (value as { type?: unknown }).type === "doc"
    ? (value as NoteDoc)
    : fallback;
}

/** Orders valid progressions by story position then sequence; reports the invalid ones. */
export function orderProgressions(
  progressions: readonly ProgressionInput[],
  anchors: ReadonlyMap<string, AnchorState>,
  liveFields: ReadonlySet<string>,
): {
  ordered: { progression: ProgressionInput; position: StoryPosition }[];
  warnings: ResolveWarning[];
} {
  const warnings: ResolveWarning[] = [];
  const ordered: { progression: ProgressionInput; position: StoryPosition }[] = [];
  for (const progression of progressions) {
    if (progression.archived) continue;
    const anchor = anchors.get(progression.anchorSceneId) ?? {
      ok: false,
      reason: "anchor_missing",
    };
    if (!anchor.ok) {
      warnings.push({ progressionId: progression.id, reason: anchor.reason });
      continue;
    }
    if (
      progression.operation === "field" &&
      (progression.fieldId === null || !liveFields.has(progression.fieldId))
    ) {
      warnings.push({ progressionId: progression.id, reason: "field_missing" });
      continue;
    }
    ordered.push({ progression, position: anchor.position });
  }
  ordered.sort(
    (a, b) =>
      compareStory(a.position, b.position) || a.progression.sequence - b.progression.sequence,
  );
  // Two updates of one field at one scene: both apply in sequence order, but say so.
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1];
    const b = ordered[i];
    if (
      a &&
      b &&
      a.progression.operation === "field" &&
      b.progression.operation === "field" &&
      a.progression.fieldId === b.progression.fieldId &&
      a.progression.anchorSceneId === b.progression.anchorSceneId
    ) {
      warnings.push({ progressionId: b.progression.id, reason: "same_field_same_scene" });
    }
  }
  return { ordered, warnings };
}

/** The entry as it stands at `target` (CDX-014). */
export function resolveStoryState(
  base: EntryState,
  progressions: readonly ProgressionInput[],
  anchors: ReadonlyMap<string, AnchorState>,
  target: StoryPosition,
  options: ResolveOptions,
): ResolveResult {
  const inclusive = options.inclusive ?? true;
  const { ordered, warnings } = orderProgressions(progressions, anchors, options.liveFields);
  let description = base.description;
  const fields: Record<string, unknown> = { ...base.fields };
  const applied: string[] = [];
  const later: string[] = [];
  for (const { progression, position } of ordered) {
    const order = compareStory(position, target);
    if (order > 0 || (order === 0 && !inclusive)) {
      later.push(progression.id);
      continue;
    }
    if (progression.operation === "append") {
      description = appendDocs(description, progression.value);
    } else if (progression.operation === "replace") {
      description = asDoc(progression.value, description);
    } else if (progression.fieldId !== null) {
      fields[progression.fieldId] = progression.value;
    }
    applied.push(progression.id);
  }
  return { state: { description, fields }, applied, later, warnings };
}
