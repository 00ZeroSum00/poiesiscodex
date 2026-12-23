import { z } from "zod";
import { SEARCH_SCOPES, type SearchScope } from "./search.ts";

// Search by meaning (CTX-013, ADR-150): the switch for a novel, how far the index is, and results.

/** Results shown: they are ordered by closeness, and the far end means less and less. */
export const MEANING_LIMIT = 15;

export const meaningSettingsSchema = z.strictObject({
  on: z.boolean(),
  /** The embedding model, for every novel of the library at once. Needed the first time. */
  modelId: z.uuid().optional(),
});
export type MeaningSettings = z.infer<typeof meaningSettingsSchema>;

export const meaningActionSchema = z.strictObject({
  /** pause and go on are for the whole library; again starts it from nothing. */
  action: z.enum(["pause", "continue", "again"]),
});
export type MeaningAction = z.infer<typeof meaningActionSchema>["action"];

/**
 * waiting: another AI task has the computer. retrying: the model failed and is tried again
 * later. paused: until the author goes on.
 */
export type MeaningState = "off" | "ready" | "indexing" | "waiting" | "retrying" | "paused";

export interface MeaningCoverage {
  state: MeaningState;
  /** Scenes, Codex entries and musings: all, those up to date, those the model could not read. */
  total: number;
  done: number;
  unreadable: number;
}

export interface MeaningStatusDto extends MeaningCoverage {
  on: boolean;
  /** Null until a model has been chosen for the library. */
  model: { id: string; name: string } | null;
  /** Other novels it is on for, which a change of model also affects. */
  otherNovels: number;
  pausedBy: "you" | "interrupted" | null;
  problem: string | null;
  retryAt: string | null;
}

export const meaningSearchSchema = z
  .strictObject({
    q: z.string().trim().min(2, "Type at least 2 characters.").max(500),
    scope: z.enum(SEARCH_SCOPES).default("library"),
    novelId: z.uuid().optional(),
    seriesId: z.uuid().optional(),
  })
  .refine((value) => value.scope !== "novel" || value.novelId !== undefined, {
    error: "A novel search needs novelId.",
    path: ["novelId"],
  })
  .refine((value) => value.scope !== "series" || value.seriesId !== undefined, {
    error: "A series search needs seriesId.",
    path: ["seriesId"],
  });
export type MeaningSearch = z.input<typeof meaningSearchSchema>;

export interface MeaningHitDto {
  kind: "scene" | "entry" | "snippet";
  id: string;
  title: string;
  /** A novel where it can be opened. */
  novelId: string | null;
  /** The novel or series it belongs to. */
  ownerTitle: string;
  ownerKind: "novel" | "series";
  /** A scene's chapter, an entry's type. */
  where: string;
  /** The passage that was closest. */
  passage: string;
  archived: boolean;
}

export interface MeaningResultDto extends MeaningCoverage {
  query: string;
  scope: SearchScope;
  hits: MeaningHitDto[];
  /** Novels in this scope for which search by meaning is off, so they weren't searched. */
  novelsOff: number;
}
