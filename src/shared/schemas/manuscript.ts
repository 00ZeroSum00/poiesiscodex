import { z } from "zod";
import { EXPORT_FORMATS } from "@/shared/schemas/export.ts";
import { pdfLayoutSchema, pdfPaperSchema } from "@/shared/schemas/pdf-page.ts";

export { EXPORT_FORMATS, type ManuscriptExportFormat } from "@/shared/schemas/export.ts";
import { SCHEMA_VERSION, type DocJson } from "@/shared/editor/schema.ts";

// Contracts for scene prose, revisions, scene splitting and export (Phase 4).

export const CLIENT_ID = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Invalid client ID.");

export const saveContentSchema = z.strictObject({
  /** The content version this edit is based on (0 = the scene had no prose yet). */
  expectedVersion: z.number().int().min(0),
  clientId: CLIENT_ID,
  schemaVersion: z.literal(SCHEMA_VERSION),
  doc: z.looseObject({ type: z.literal("doc") }),
});
export type SaveContentRequest = z.infer<typeof saveContentSchema>;

export const REVISION_REASONS = [
  "checkpoint",
  "periodic",
  "before_restore",
  "before_split",
  "before_destructive",
  "quarantine",
  "before_ai",
  "imported",
] as const;
export type RevisionReason = (typeof REVISION_REASONS)[number];

export const REVISION_REASON_LABEL: Record<RevisionReason, string> = {
  checkpoint: "Checkpoint",
  periodic: "Automatic",
  before_restore: "Before restoring",
  before_split: "Before splitting",
  before_destructive: "Before a deletion",
  quarantine: "Unreadable copy",
  before_ai: "Before AI text",
  imported: "Imported",
};

export const checkpointSchema = z.strictObject({
  /** The content version the author is looking at; must be the saved one. */
  expectedVersion: z.number().int().min(1),
  label: z.string().trim().max(120).optional(),
  reason: z.enum(["checkpoint", "before_destructive", "before_ai"]).optional(),
});
export type CheckpointRequest = z.infer<typeof checkpointSchema>;

export const restoreSchema = z.strictObject({
  expectedVersion: z.number().int().min(0),
  clientId: CLIENT_ID.optional(),
});
export type RestoreRequest = z.infer<typeof restoreSchema>;

export const splitContentSchema = z.strictObject({
  /** Version of the scene's metadata (structure). */
  expectedVersion: z.number().int().min(1),
  expectedContentVersion: z.number().int().min(1),
  /** Index of the first top-level block that moves to the new scene. */
  atBlock: z.number().int().min(1),
  title: z.string().trim().max(200).optional(),
});
export type SplitContentRequest = z.infer<typeof splitContentSchema>;

export const revisionListQuerySchema = z.object({
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const flag = z
  .enum(["0", "1"])
  .default("0")
  .transform((value) => value === "1");

const flagOn = z
  .enum(["0", "1"])
  .default("1")
  .transform((value) => value === "1");

export const exportQuerySchema = z.object({
  format: z.enum(EXPORT_FORMATS).default("markdown"),
  scope: z.enum(["novel", "act", "chapter", "scene"]).default("novel"),
  id: z.uuid().optional(),
  beats: flag,
  excluded: flag,
  /** Not for Markdown and plain text (IO-002): act headings, chapter subtitles, scene summaries. */
  acts: flagOn,
  subtitles: flagOn,
  summaries: flag,
  /** PDF only (IO-009). */
  layout: pdfLayoutSchema.default("manuscript"),
  paper: pdfPaperSchema.default("a4"),
});

/** What POST novels/[novelId]/pdf takes: the same choices as the other exports. */
export const pdfRequestSchema = z.strictObject({
  scope: z.enum(["novel", "act", "chapter", "scene"]),
  id: z.uuid().optional(),
  beats: z.boolean(),
  excluded: z.boolean(),
  acts: z.boolean(),
  subtitles: z.boolean(),
  summaries: z.boolean(),
  layout: pdfLayoutSchema,
  paper: pdfPaperSchema,
});
export type PdfRequest = z.infer<typeof pdfRequestSchema>;
export type ExportQuery = z.infer<typeof exportQuerySchema>;

export type ContentState = "ok" | "quarantined";

export interface ContentDto {
  sceneId: string;
  version: number;
  schemaVersion: number;
  wordCount: number;
  updatedAt: string | null;
  state: ContentState;
  /** The document when readable; null when quarantined. */
  doc: DocJson | null;
  /** The stored data as-is when it cannot be read, so the author can export it. */
  raw?: unknown;
  reason?: string;
}

export interface SaveResultDto {
  sceneId: string;
  version: number;
  wordCount: number;
  updatedAt: string;
  /** True when this was a retry of a save the server had already applied. */
  replayed: boolean;
}

export interface RevisionDto {
  id: string;
  sceneId: string;
  reason: RevisionReason;
  label: string;
  contentVersion: number;
  wordCount: number;
  createdAt: string;
}

export interface RevisionDetailDto extends RevisionDto {
  readable: boolean;
  doc: DocJson | null;
  raw?: unknown;
}

export interface SplitContentResultDto {
  original: ContentDto;
  newSceneId: string;
}
