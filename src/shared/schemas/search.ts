import { z } from "zod";

// Search (PLN-012, UI-009, ADR-073): one query across scenes, Codex, snippets and the library.

export const SEARCH_SCOPES = ["novel", "series", "library"] as const;
export type SearchScope = (typeof SEARCH_SCOPES)[number];
export const SEARCH_LIMIT = 20;

const id = z.uuid();

export const searchQuerySchema = z
  .strictObject({
    q: z.string().trim().min(2, "Type at least 2 characters.").max(200),
    scope: z.enum(SEARCH_SCOPES).default("library"),
    novelId: id.optional(),
    seriesId: id.optional(),
  })
  .refine((value) => value.scope !== "novel" || value.novelId !== undefined, {
    error: "A novel search needs novelId.",
    path: ["novelId"],
  })
  .refine((value) => value.scope !== "series" || value.seriesId !== undefined, {
    error: "A series search needs seriesId.",
    path: ["seriesId"],
  });
export type SearchQuery = z.infer<typeof searchQuerySchema>;

/** The text around a match, split so the match can be marked without parsing HTML. */
export interface ExcerptDto {
  before: string;
  match: string;
  after: string;
}

export interface SceneHitDto {
  id: string;
  novelId: string;
  novelTitle: string;
  title: string;
  /** "Chapter 3 · Scene 2" style position, from the outline. */
  where: string;
  field: "prose" | "title" | "summary";
  excerpt: ExcerptDto | null;
  /** How often the text occurs in the scene's prose. */
  occurrences: number;
  archived: boolean;
}

export interface EntryHitDto {
  id: string;
  name: string;
  type: string;
  scope: "novel" | "series";
  /** A novel where the entry can be opened. */
  novelId: string | null;
  ownerTitle: string;
  excerpt: ExcerptDto | null;
  archived: boolean;
}

export interface SnippetHitDto {
  id: string;
  title: string;
  scope: "novel" | "series";
  novelId: string | null;
  ownerTitle: string;
  excerpt: ExcerptDto | null;
  archived: boolean;
}

export interface NovelHitDto {
  id: string;
  title: string;
  subtitle: string;
  seriesTitle: string | null;
  archived: boolean;
}

export interface SeriesHitDto {
  id: string;
  title: string;
  books: number;
  archived: boolean;
}

export interface SearchResultDto {
  query: string;
  scope: SearchScope;
  scenes: SceneHitDto[];
  entries: EntryHitDto[];
  snippets: SnippetHitDto[];
  novels: NovelHitDto[];
  series: SeriesHitDto[];
  /** Kinds with more matches than shown. */
  more: ("scenes" | "entries" | "snippets" | "novels" | "series")[];
}
