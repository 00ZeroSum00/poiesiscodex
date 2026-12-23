import { z } from "zod";

// Page choices for PDF export (IO-009, ADR-146).

export const PDF_LAYOUTS = ["manuscript", "book"] as const;
export type PdfLayout = (typeof PDF_LAYOUTS)[number];
export const PDF_PAPERS = ["a4", "letter", "a5", "5x8", "6x9"] as const;
export type PdfPaper = (typeof PDF_PAPERS)[number];

export const PDF_LAYOUT_CHOICES: { value: PdfLayout; label: string }[] = [
  { value: "manuscript", label: "Manuscript (double-spaced)" },
  { value: "book", label: "Book" },
];

export const PDF_PAPER_CHOICES: Record<PdfLayout, { value: PdfPaper; label: string }[]> = {
  manuscript: [
    { value: "a4", label: "A4 (210 × 297 mm)" },
    { value: "letter", label: "Letter (8.5 × 11 in)" },
  ],
  book: [
    { value: "a5", label: "A5 (148 × 210 mm)" },
    { value: "5x8", label: "5 × 8 in" },
    { value: "6x9", label: "6 × 9 in" },
  ],
};

/** The paper to use with a layout: the one chosen when it fits, else the layout's first. */
export function paperFor(layout: PdfLayout, paper: PdfPaper): PdfPaper {
  if (PDF_PAPER_CHOICES[layout].some((choice) => choice.value === paper)) return paper;
  return layout === "book" ? "a5" : "a4";
}

export const pdfLayoutSchema = z.enum(PDF_LAYOUTS);
export const pdfPaperSchema = z.enum(PDF_PAPERS);
