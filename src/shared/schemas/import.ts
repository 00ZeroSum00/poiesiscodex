import { z } from "zod";
import type { Block, ImportFormat, ImportReport } from "@/shared/import/blocks.ts";
import { LEVEL_ROLES, type ImportMapping } from "@/shared/import/mapping.ts";

// Import requests and responses (IO-005…007, ADR-107…109).

export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_ACCEPT = ".docx,.html,.htm,.md,.markdown,.txt,.text";

export const importMappingSchema = z.strictObject({
  levels: z.record(z.string().regex(/^[0-9]$/), z.enum(LEVEL_ROLES)),
  breaks: z.strictObject({
    rules: z.boolean(),
    pageBreaks: z.boolean(),
    markers: z.boolean(),
    custom: z.string().trim().max(40, "Keep the marker under 40 characters."),
  }),
}) satisfies z.ZodType<ImportMapping>;

export const importTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("new_act"),
    title: z.string().trim().max(200, "Keep this under 200 characters."),
  }),
  z.strictObject({ kind: z.literal("act"), actId: z.uuid() }),
]);
export type ImportTarget = z.infer<typeof importTargetSchema>;

export const importCommitSchema = z.strictObject({
  importId: z.uuid(),
  mapping: importMappingSchema,
  /** Where chapters go when the mapping makes no acts (ignored otherwise: acts go last). */
  target: importTargetSchema,
});
export type ImportCommit = z.infer<typeof importCommitSchema>;

export interface ImportPreviewDto {
  /** The staged original file; pass it to commit. */
  importId: string;
  fileName: string;
  format: ImportFormat;
  bytes: number;
  blocks: Block[];
  report: ImportReport;
  suggested: ImportMapping;
}

export interface ImportCounts {
  acts: number;
  chapters: number;
  scenes: number;
  words: number;
}

export interface ImportRecordDto {
  id: string;
  fileName: string;
  format: ImportFormat;
  bytes: number;
  counts: ImportCounts;
  report: { unsupported: { kind: string; count: number }[]; notes: string[] };
  createdAt: string;
}

export interface ImportResultDto {
  record: ImportRecordDto;
  /** The first scene created, to open it. */
  firstSceneId: string | null;
}
