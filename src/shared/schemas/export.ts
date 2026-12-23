import { z } from "zod";
import { pdfLayoutSchema, pdfPaperSchema } from "@/shared/schemas/pdf-page.ts";

// Manuscript export formats (HTML added in Phase 11, IO-009) and a novel's export defaults (IO-001/002, LIB-014). Kept apart
// from the editor schemas so library screens can use them without loading the editor.

export const EXPORT_FORMATS = ["markdown", "text", "docx", "html", "epub", "pdf"] as const;
export type ManuscriptExportFormat = (typeof EXPORT_FORMATS)[number];

/** In the order the dialogs offer them. */
export const EXPORT_FORMAT_CHOICES: { value: ManuscriptExportFormat; label: string }[] = [
  { value: "docx", label: "Word document (.docx)" },
  { value: "epub", label: "E-book (.epub)" },
  { value: "pdf", label: "PDF (.pdf)" },
  { value: "html", label: "Web page (.html)" },
  { value: "markdown", label: "Markdown (.md)" },
  { value: "text", label: "Plain text (.txt)" },
];

/** Formats with act titles, chapter subtitles and scene summaries to choose. */
export function hasLayoutChoices(format: ManuscriptExportFormat): boolean {
  return format !== "markdown" && format !== "text";
}

/** A novel's export dialog defaults (LIB-014). Unknown or damaged values fall back. */
export const exportDefaultsSchema = z.object({
  format: z.enum(EXPORT_FORMATS).catch("docx"),
  beats: z.boolean().catch(false),
  excluded: z.boolean().catch(false),
  acts: z.boolean().catch(true),
  subtitles: z.boolean().catch(true),
  summaries: z.boolean().catch(false),
  /** PDF only: how pages look and their size (paperFor makes the two agree). */
  layout: pdfLayoutSchema.catch("manuscript"),
  paper: pdfPaperSchema.catch("a4"),
});
export type ExportDefaults = z.infer<typeof exportDefaultsSchema>;

export function readExportDefaults(value: unknown): ExportDefaults {
  return exportDefaultsSchema.parse(typeof value === "object" && value !== null ? value : {});
}

export const exportDefaultsPatchSchema = z.strictObject({
  format: z.enum(EXPORT_FORMATS).optional(),
  beats: z.boolean().optional(),
  excluded: z.boolean().optional(),
  acts: z.boolean().optional(),
  subtitles: z.boolean().optional(),
  summaries: z.boolean().optional(),
  layout: pdfLayoutSchema.optional(),
  paper: pdfPaperSchema.optional(),
});

export type PdfExportState = "waiting" | "working" | "ready" | "failed";

/** A PDF being made in the background, or ready to download. */
export interface PdfExportDto {
  id: string;
  state: PdfExportState;
  /** 0–100 */
  progress: number;
  fileName: string;
  pages: number | null;
  bytes: number | null;
  /** Letters the PDF's fonts have no shape for: they show as empty boxes. */
  missing: string[];
}
