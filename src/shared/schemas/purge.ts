import { z } from "zod";

// Permanent deletion of parts (ADR-115, FND-020). Acts, chapters and scenes go from the
// archive, Codex entries and snippets from the trash; always after a preview and a
// confirmation. Nothing here can be undone.

export const PURGE_KINDS = [
  "act",
  "chapter",
  "scene",
  "entry",
  "snippet",
  "library_asset",
  "research_document",
  "story_event",
] as const;
export type PurgeKind = (typeof PURGE_KINDS)[number];

export const PURGE_KIND_LABEL: Record<PurgeKind, string> = {
  act: "act",
  chapter: "chapter",
  scene: "scene",
  entry: "Codex entry",
  snippet: "snippet",
  library_asset: "image",
  research_document: "research document",
  story_event: "story event",
};

export const purgeTargetSchema = z.strictObject({
  kind: z.enum(PURGE_KINDS),
  id: z.uuid(),
});
export type PurgeTarget = z.infer<typeof purgeTargetSchema>;

export const purgeRequestSchema = z.strictObject({
  kind: z.enum(PURGE_KINDS),
  id: z.uuid(),
  expectedVersion: z.int().min(1),
  /** The author ticked "this can't be undone". */
  confirm: z.literal(true, { error: "Confirm that this can't be undone." }),
});
export type PurgeRequest = z.infer<typeof purgeRequestSchema>;

export interface PurgeLine {
  /** A stable name for tests and the audit record. */
  key: string;
  label: string;
  count: number;
}

export interface PurgePreviewDto {
  kind: PurgeKind;
  id: string;
  name: string;
  version: number;
  /** What is deleted with it. */
  goes: PurgeLine[];
  /** Links elsewhere that are cleared (the other side stays). */
  clears: PurgeLine[];
  /** Codex changes placed at a scene being deleted: move or remove them first. */
  blocked: { entry: string; scene: string }[];
}

export interface PurgeResultDto {
  kind: PurgeKind;
  id: string;
  goes: PurgeLine[];
  clears: PurgeLine[];
}
