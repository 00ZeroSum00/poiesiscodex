import { z } from "zod";
import { assetScopeSchema, type AssetLinkDto } from "@/shared/schemas/assets.ts";

// Research library (ADR-123): documents with citation details and extracted, searchable text.

export const RESEARCH_MAX_BYTES = 50 * 1024 * 1024;
/** Extraction limits: pages read from a PDF, characters kept, seconds per document. */
export const RESEARCH_MAX_PAGES = 2_000;
export const RESEARCH_MAX_CHARS = 5_000_000;
export const RESEARCH_MAX_SECONDS = 60;
/** Passages are cut near this length, at a sentence or word boundary. */
export const PASSAGE_TARGET_CHARS = 1_200;

export const RESEARCH_FORMATS = ["pdf", "docx", "markdown", "html", "text"] as const;
export type ResearchFormat = (typeof RESEARCH_FORMATS)[number];
export const RESEARCH_FORMAT_LABEL: Record<ResearchFormat, string> = {
  pdf: "PDF",
  docx: "Word",
  markdown: "Markdown",
  html: "HTML",
  text: "Text",
};

export const RESEARCH_STATUSES = ["pending", "ready", "no_text", "failed"] as const;
export type ResearchStatus = (typeof RESEARCH_STATUSES)[number];

export const RESEARCH_AI_USES = ["never", "when_chosen"] as const;
export type ResearchAiUse = (typeof RESEARCH_AI_USES)[number];

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep this under ${String(max)} characters.`);

/** A web address to show and copy; the app never fetches it. */
const url = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => value === "" || /^https?:\/\/[^\s]+$/i.test(value), {
    error: "Use a web address starting with http:// or https://, or leave it empty.",
  });

const citation = {
  title: z.string().trim().min(1, "Give the document a title.").max(300),
  author: text(300),
  publisher: text(300),
  year: text(40),
  url,
  notes: text(10_000),
  aiUse: z.enum(RESEARCH_AI_USES),
};

/** The form fields sent with an upload (multipart: text values). */
export const researchUploadFieldsSchema = z.strictObject({
  title: citation.title,
  author: citation.author.default(""),
  publisher: citation.publisher.default(""),
  year: citation.year.default(""),
  url: citation.url.default(""),
  notes: citation.notes.default(""),
  aiUse: citation.aiUse.default("never"),
  scope: z
    .string()
    .default('{"level":"account"}')
    .transform((value, ctx) => {
      try {
        return assetScopeSchema.parse(JSON.parse(value));
      } catch {
        ctx.addIssue({ code: "custom", message: "Choose where the document belongs." });
        return z.NEVER;
      }
    }),
});
export type ResearchUploadFields = z.infer<typeof researchUploadFieldsSchema>;

export const researchUpdateSchema = z.strictObject({
  expectedVersion: z.int().min(1),
  title: citation.title.optional(),
  author: citation.author.optional(),
  publisher: citation.publisher.optional(),
  year: citation.year.optional(),
  url: citation.url.optional(),
  notes: citation.notes.optional(),
  aiUse: citation.aiUse.optional(),
});
export type ResearchUpdate = z.infer<typeof researchUpdateSchema>;

export const researchLifecycleSchema = z.strictObject({
  action: z.enum(["archive", "unarchive", "trash", "restore"]),
  expectedVersion: z.int().min(1),
});

export const researchListQuerySchema = z.strictObject({
  novelId: z.uuid().optional(),
  entryId: z.uuid().optional(),
  sceneId: z.uuid().optional(),
  /** Title, author or publisher contains this. */
  q: z.string().max(200).optional(),
  view: z.enum(["active", "archived", "trash"]).default("active"),
});
export type ResearchListQuery = z.infer<typeof researchListQuerySchema>;

export const researchPassagesQuerySchema = z.strictObject({
  from: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const RESEARCH_SEARCH_LIMIT = 100;

export const researchSearchQuerySchema = z.strictObject({
  q: z.string().trim().min(2, "Type at least two characters.").max(200),
  /** Only documents and notes this novel can see; otherwise everything you can read. */
  novelId: z.uuid().optional(),
  /** For choosing AI context (ADR-125): only active documents set to "Only when I choose it",
   * and no notes. */
  forAi: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});
export type ResearchSearchQuery = z.infer<typeof researchSearchQuerySchema>;

export interface ResearchDocumentDto {
  id: string;
  assetId: string;
  title: string;
  author: string;
  publisher: string;
  year: string;
  url: string;
  notes: string;
  format: ResearchFormat;
  status: ResearchStatus;
  statusMessage: string;
  pageCount: number | null;
  charCount: number;
  passageCount: number;
  aiUse: ResearchAiUse;
  scope: { level: "account" | "series" | "novel"; id: string | null; title: string };
  originalName: string;
  storedBytes: number;
  version: number;
  archived: boolean;
  trashed: boolean;
  extractedAt: string | null;
  createdAt: string;
  updatedAt: string;
  links: AssetLinkDto[];
}

export interface ResearchPassageDto {
  id: string;
  ordinal: number;
  page: number | null;
  section: string;
  text: string;
}

export interface ResearchPassagesDto {
  documentId: string;
  total: number;
  from: number;
  passages: ResearchPassageDto[];
}

export interface ResearchExcerptDto {
  before: string;
  match: string;
  after: string;
}

export interface ResearchSearchResultDto {
  query: string;
  documents: {
    id: string;
    title: string;
    author: string;
    year: string;
    archived: boolean;
    /** Passages that match, in reading order (at most five per document). */
    hits: {
      passageId: string;
      ordinal: number;
      page: number | null;
      section: string;
      excerpt: ResearchExcerptDto;
    }[];
    /** All matching passages in this document. */
    total: number;
  }[];
  /** Snippets in the Research category; novelId is where it opens (a series' first book). */
  snippets: { id: string; title: string; novelId: string | null; excerpt: ResearchExcerptDto }[];
  /** Codex entries whose Research notes match. */
  entries: { id: string; name: string; novelId: string | null; excerpt: ResearchExcerptDto }[];
  /** True when there were more matching passages than were looked at. */
  limited: boolean;
}

/** Where a passage is, for lists and the AI manifest: "p. 12", or the section. */
export function passagePlace(passage: { page: number | null; section: string }): string {
  if (passage.page !== null) return `p. ${String(passage.page)}`;
  return passage.section || "Start";
}

/** A plain citation line: Author. Title. Publisher, Year. URL */
export function citationText(doc: {
  title: string;
  author: string;
  publisher: string;
  year: string;
  url: string;
}): string {
  const tail = [doc.publisher, doc.year].filter(Boolean).join(", ");
  return [doc.author, doc.title, tail, doc.url]
    .filter(Boolean)
    .map((part) => (/[.!?]$/.test(part) || part === doc.url ? part : `${part}.`))
    .join(" ");
}

export const researchOriginalUrl = (id: string) => `/api/v1/research-documents/${id}/original`;
