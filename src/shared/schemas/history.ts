import { z } from "zod";
import type { ArchivedItemDto } from "@/shared/schemas/structure.ts";
import type { ImportRecordDto } from "@/shared/schemas/import.ts";

// Revision retention and the History and storage view (RVN-004, RVN-006, ADR-111, ADR-112).

export const RETENTION_CHOICES = [30, 90, 365] as const;
export type RetentionDays = (typeof RETENTION_CHOICES)[number];
/** The newest revisions of every scene, entry and snippet that retention never removes. */
export const RETENTION_KEEP_NEWEST = 20;

const days = z.union([z.literal(30), z.literal(90), z.literal(365)]);

export const retentionPreviewQuerySchema = z.strictObject({
  days: z.enum(["30", "90", "365"]).transform((value) => Number(value) as RetentionDays),
});

export const retentionUpdateSchema = z
  .strictObject({
    expectedVersion: z.int().min(1),
    days: days.nullable(),
    /** Turning removal on (or shortening it) needs an explicit confirmation. */
    confirm: z.literal(true).optional(),
  })
  .refine((value) => value.days === null || value.confirm === true, {
    error: "Confirm that older automatic revisions will be removed.",
    path: ["confirm"],
  });
export type RetentionUpdate = z.infer<typeof retentionUpdateSchema>;

export const pruneSchema = z.strictObject({ days, confirm: z.literal(true) });
export type PruneRequest = z.infer<typeof pruneSchema>;

export interface RevisionCounts {
  scenes: number;
  entries: number;
  snippets: number;
  total: number;
}

export interface RetentionDto {
  days: RetentionDays | null;
  workspaceVersion: number;
  canChange: boolean;
}

export interface RetentionPreviewDto {
  days: RetentionDays;
  /** Automatic revisions that would be removed now, across the whole workspace. */
  removable: RevisionCounts;
}

export interface RevisionSummary {
  kind: "scenes" | "entries" | "snippets";
  checkpoints: number;
  automatic: number;
  safety: number;
  total: number;
}

export interface HistoryDto {
  revisions: RevisionSummary[];
  archived: {
    structure: ArchivedItemDto[];
    entries: { id: string; name: string; type: string; version: number; archivedAt: string }[];
    snippets: { id: string; title: string; version: number; archivedAt: string }[];
    chats: { id: string; title: string; version: number; archivedAt: string }[];
  };
  /** Entries and snippets in the trash (ADR-115). */
  trash: {
    entries: { id: string; name: string; type: string; version: number; deletedAt: string }[];
    snippets: { id: string; title: string; version: number; deletedAt: string }[];
  };
  /** Only the workspace owner deletes permanently. */
  canPurge: boolean;
  imports: ImportRecordDto[];
  retention: RetentionDto;
}
