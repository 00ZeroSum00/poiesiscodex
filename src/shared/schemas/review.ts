import type { MatrixCellDto, MatrixEntryDto } from "@/shared/schemas/codex.ts";
import type { StructureDto } from "@/shared/schemas/structure.ts";

// Review workspace data (REV-001…007, ADR-102): one read per page load.

export interface ReviewIndexDto {
  /** Scenes whose mentions are waiting to be (re)indexed. */
  pending: number;
  failed: number;
  /** Pending for more than five minutes (the job may have stalled). */
  stale: number;
  /** Scenes whose detected counts may still change (pending or failed). */
  sceneIds: string[];
}

export interface ReviewDto {
  /** Active acts, chapters and scenes in story order, with stored prose word counts. */
  structure: StructureDto;
  /** Active Codex entries visible from the novel. */
  entries: MatrixEntryDto[];
  /** Where entries appear: POV, manual reference, detected mentions in scene prose. */
  cells: MatrixCellDto[];
  index: ReviewIndexDto;
}
