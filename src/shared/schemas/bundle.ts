// Project bundle import results (IO-004, ADR-070), shared by the server and the import dialog.

export interface ImportSummaryDto {
  kind: "novel" | "series";
  title: string;
  createdAt: string;
  appVersion: string;
  counts: {
    novels: number;
    acts: number;
    chapters: number;
    scenes: number;
    words: number;
    entries: number;
    snippets: number;
    /** Covers and Codex pictures. */
    pictures: number;
    /** Library images and maps (format 2). */
    images: number;
    /** Research documents (format 2); their text is read again after import. */
    research: number;
    /** Story events (format 3). */
    events: number;
    /** Map markers and regions (format 3). */
    mapFeatures: number;
    /** Relations with a family role (format 3). */
    familyLinks: number;
    revisions: number;
  };
  /** Things that will not come across, in plain words. Empty when everything fits. */
  warnings: string[];
}

export interface ImportResultDto extends ImportSummaryDto {
  seriesId: string | null;
  novelIds: string[];
}
