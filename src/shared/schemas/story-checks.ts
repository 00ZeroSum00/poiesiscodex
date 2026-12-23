import { z } from "zod";

// Story checks (REV-008, ADR-148): what is asked, how far a check is, and what it found.

export const CHECK_STATES = ["running", "paused", "finished"] as const;
export type CheckState = (typeof CHECK_STATES)[number];

/** Why a check waits for the author. */
export const PAUSE_REASONS = [
  "by_you",
  "three_failures",
  "model_unavailable",
  "interrupted",
  "error",
] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

export const CHECK_SCENE_STATES = ["waiting", "checked", "not_checked", "skipped"] as const;
export type CheckSceneState = (typeof CHECK_SCENE_STATES)[number];

/** Why a scene has no result. "Not checked" ones can be tried again; skipped ones have nothing to do. */
export const NOT_CHECKED_REASONS = ["unreadable", "cut_off", "provider"] as const;
export const SKIP_REASONS = [
  "excluded",
  "archived",
  "empty",
  "nothing_to_compare",
  "gone",
] as const;
export type CheckSceneReason = (typeof NOT_CHECKED_REASONS)[number] | (typeof SKIP_REASONS)[number];

export const FINDING_STATUSES = ["open", "to_fix", "dismissed", "resolved"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const checkRequestSchema = z.strictObject({
  modelId: z.uuid(),
  /** Null: every scene of the novel that isn't archived. */
  sceneIds: z.array(z.uuid()).min(1).max(2000).nullable().default(null),
  /** Slower, and some models then run out of room before they answer. */
  thinking: z.boolean().default(false),
  /** Rest after each answer for as long as it took. False is full speed. */
  gentle: z.boolean().default(true),
});
export type CheckRequest = z.input<typeof checkRequestSchema>;
export type CheckRequestParsed = z.output<typeof checkRequestSchema>;

export const checkPreviewSchema = z
  .strictObject({
    check: checkRequestSchema,
    /** Also the exact text of each request; for one scene at a time. */
    texts: z.boolean().default(false),
  })
  .refine((r) => !r.texts || r.check.sceneIds?.length === 1, {
    error: "Choose one scene to see its exact text.",
    path: ["texts"],
  });

export const checkStartSchema = z.strictObject({
  check: checkRequestSchema,
  /** The preview the author saw; anything different is refused with the new preview. */
  previewHash: z.string().length(64),
});

export const checkResumeSchema = z.strictObject({
  /** Also try the scenes again that could not be checked. */
  retry: z.boolean().default(true),
});

export const findingUpdateSchema = z.strictObject({
  expectedVersion: z.int().min(1),
  status: z.enum(FINDING_STATUSES),
});

export interface CheckSourceDto {
  kind: "entry" | "scene";
  id: string;
  /** The mark it has in the request, such as C1. */
  mark: string;
  label: string;
  chars: number;
}

export interface CheckRequestPreviewDto {
  sources: CheckSourceDto[];
  estimate: number;
  messages: { role: "system" | "user" | "assistant"; content: string }[] | null;
}

export interface CheckScenePreviewDto {
  sceneId: string;
  label: string;
  /** Null when it will be checked. */
  skipped: CheckSceneReason | null;
  requests: CheckRequestPreviewDto[];
  /** Evidence there was no room for. */
  left: { entries: number; passages: number };
}

export interface CheckPreviewDto {
  model: { id: string; name: string; providerName: string };
  thinking: boolean;
  gentle: boolean;
  /** Earlier passages are also found by what they say, not only by the names in them (ADR-150). */
  byMeaning: boolean;
  scenes: CheckScenePreviewDto[];
  requests: number;
  issues: { blocking: boolean; code: string; message: string }[];
  ready: boolean;
  previewHash: string;
}

export interface LeftOutDto {
  quote: number;
  withdrawn: number;
  malformed: number;
  repeated: number;
  known: number;
}

export interface StoryCheckSceneDto {
  sceneId: string;
  label: string;
  state: CheckSceneState;
  reason: CheckSceneReason | null;
  detail: string | null;
  found: number;
  leftOut: LeftOutDto;
  seconds: number;
}

export interface StoryCheckDto {
  id: string;
  novelId: string;
  state: CheckState;
  reason: PauseReason | null;
  detail: string | null;
  modelId: string;
  modelName: string;
  thinking: boolean;
  gentle: boolean;
  counts: { total: number; waiting: number; checked: number; notChecked: number; skipped: number };
  found: number;
  leftOut: LeftOutDto;
  /** What it is doing now; null when it isn't running here. */
  now: {
    sceneId: string | null;
    phase: "preparing" | "answering" | "resting";
    until: string | null;
  } | null;
  /** From the scenes done so far; null until there are enough to say. */
  secondsLeft: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface StoryCheckDetailDto extends StoryCheckDto {
  scenes: StoryCheckSceneDto[];
}

/** current: same texts; changed: a text changed but both quotes are still there; gone: one isn't. */
export type FindingFreshness = "current" | "changed" | "gone";

export interface StoryFindingDto {
  id: string;
  checkId: string | null;
  sceneId: string;
  sceneLabel: string;
  sceneQuote: string;
  source: { kind: "entry" | "scene"; id: string; label: string };
  sourceQuote: string;
  explanation: string;
  certainty: "certain" | "likely" | "unsure";
  status: FindingStatus;
  freshness: FindingFreshness;
  version: number;
  createdAt: string;
}
