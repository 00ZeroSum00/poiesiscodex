import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import type { Db } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { workspaceOf } from "@/server/services/library/common.ts";
import {
  SEARCH_LIMIT,
  type EntryHitDto,
  type ExcerptDto,
  type SceneHitDto,
  type SearchQuery,
  type SearchResultDto,
  type SnippetHitDto,
} from "@/shared/schemas/search.ts";
import { normalizeForSearch } from "@/shared/text/search.ts";
import { proseText } from "@/shared/text/word-count.ts";

// Search (PLN-012, UI-009, ADR-073). A plain, case-insensitive substring match: scene prose
// against SceneContent.searchText, titles and summaries directly, Codex entries and snippets
// against their own search text. Trash is never searched; archived items are marked. The
// query is data: LIKE wildcards in it are escaped, so "50%" finds "50%".

const EXCERPT_RADIUS = 60;

/** Escapes LIKE wildcards; PostgreSQL's default escape character is the backslash. */
export function likePattern(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** The text around the first match, cut at word boundaries where possible. */
export function excerptOf(text: string, query: string): ExcerptDto | null {
  const plain = text.replace(/\s+/g, " ").trim();
  const lower = plain.toLowerCase();
  // Lower-casing can change the length of a few characters; then fall back to the lower text.
  const source = lower.length === plain.length ? plain : lower;
  const at = lower.indexOf(query);
  if (at < 0) return null;
  let start = Math.max(0, at - EXCERPT_RADIUS);
  let end = Math.min(source.length, at + query.length + EXCERPT_RADIUS);
  if (start > 0) {
    const space = source.indexOf(" ", start);
    if (space >= 0 && space < at) start = space + 1;
  }
  if (end < source.length) {
    const space = source.lastIndexOf(" ", end);
    if (space > at + query.length) end = space;
  }
  return {
    before: (start > 0 ? "…" : "") + source.slice(start, at),
    match: source.slice(at, at + query.length),
    after: source.slice(at + query.length, end) + (end < source.length ? "…" : ""),
  };
}

export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  for (
    let at = haystack.indexOf(needle);
    at >= 0;
    at = haystack.indexOf(needle, at + needle.length)
  )
    count++;
  return count;
}

export interface Bounds {
  novelIds: string[] | null;
  /** Codex and snippet owners. */
  owners: Prisma.CodexEntryWhereInput;
  snippetOwners: Prisma.SnippetWhereInput;
}

/** Where a search looks: novels, and the owners of Codex entries and snippets. */
export async function searchBounds(
  client: Db,
  workspaceId: string,
  query: Pick<SearchQuery, "scope" | "novelId" | "seriesId">,
): Promise<Bounds> {
  if (query.scope === "novel") {
    const novel = await client.novel.findFirst({
      where: { id: query.novelId ?? "", workspaceId, deletedAt: null },
      select: { id: true, seriesId: true, series: { select: { deletedAt: true } } },
    });
    if (!novel) throw notFound();
    const seriesId = novel.series && !novel.series.deletedAt ? novel.seriesId : null;
    const owners = [
      { novelId: novel.id, seriesId: null },
      ...(seriesId ? [{ novelId: null, seriesId }] : []),
    ];
    return { novelIds: [novel.id], owners: { OR: owners }, snippetOwners: { OR: owners } };
  }
  if (query.scope === "series") {
    const series = await client.series.findFirst({
      where: { id: query.seriesId ?? "", workspaceId, deletedAt: null },
      select: { id: true, novels: { where: { deletedAt: null }, select: { id: true } } },
    });
    if (!series) throw notFound();
    const novelIds = series.novels.map((novel) => novel.id);
    const owners = [{ seriesId: series.id }, { novelId: { in: novelIds } }];
    return { novelIds, owners: { OR: owners }, snippetOwners: { OR: owners } };
  }
  const live = {
    OR: [
      { novel: { deletedAt: null, OR: [{ seriesId: null }, { series: { deletedAt: null } }] } },
      { series: { deletedAt: null } },
    ],
  };
  return {
    novelIds: null,
    owners: { workspaceId, ...live },
    snippetOwners: { workspaceId, ...live },
  };
}

/** For entries and snippets owned by a series: the first book, where the panel can open. */
export async function firstBooks(client: Db, seriesIds: string[]): Promise<Map<string, string>> {
  if (seriesIds.length === 0) return new Map();
  const books = await client.novel.findMany({
    where: { seriesId: { in: seriesIds }, deletedAt: null },
    orderBy: [{ seriesRank: "asc" }],
    select: { id: true, seriesId: true },
  });
  const first = new Map<string, string>();
  for (const book of books) {
    if (book.seriesId && !first.has(book.seriesId)) first.set(book.seriesId, book.id);
  }
  return first;
}

export async function search(
  client: Db,
  actor: Actor,
  query: SearchQuery,
): Promise<SearchResultDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const needle = normalizeForSearch(query.q);
  const pattern = likePattern(needle);
  const contains = { contains: pattern, mode: "insensitive" as const };
  const scope = await searchBounds(client, workspaceId, query);
  const more: SearchResultDto["more"] = [];
  const take = SEARCH_LIMIT + 1;

  // Scenes: prose, title or summary.
  const sceneRows = await client.scene.findMany({
    where: {
      workspaceId,
      ...(scope.novelIds
        ? { novelId: { in: scope.novelIds } }
        : {
            novel: { deletedAt: null, OR: [{ seriesId: null }, { series: { deletedAt: null } }] },
          }),
      OR: [
        { content: { searchText: { contains: pattern } } },
        { title: contains },
        { summary: contains },
      ],
    },
    orderBy: [
      { novel: { title: "asc" } },
      { chapter: { act: { rank: "asc" } } },
      { chapter: { rank: "asc" } },
      { rank: "asc" },
    ],
    take,
    select: {
      id: true,
      novelId: true,
      title: true,
      summary: true,
      archivedAt: true,
      novel: { select: { title: true, archivedAt: true } },
      chapter: {
        select: { title: true, archivedAt: true, act: { select: { archivedAt: true } } },
      },
      content: { select: { doc: true, searchText: true } },
    },
  });
  if (sceneRows.length > SEARCH_LIMIT) more.push("scenes");
  const scenes: SceneHitDto[] = sceneRows.slice(0, SEARCH_LIMIT).map((row) => {
    const prose = row.content?.searchText ?? "";
    const occurrences = countOccurrences(prose, needle);
    const field: SceneHitDto["field"] =
      occurrences > 0 ? "prose" : row.title.toLowerCase().includes(needle) ? "title" : "summary";
    const excerpt =
      field === "prose"
        ? excerptOf(
            proseText(row.content?.doc, {
              purpose: "export",
              includeBeats: true,
              includeExcludedSections: true,
            }),
            needle,
          )
        : field === "summary"
          ? excerptOf(row.summary, needle)
          : null;
    return {
      id: row.id,
      novelId: row.novelId,
      novelTitle: row.novel.title,
      title: row.title || "Untitled scene",
      where: row.chapter.title || "Untitled chapter",
      field,
      excerpt,
      occurrences,
      archived:
        row.archivedAt !== null ||
        row.chapter.archivedAt !== null ||
        row.chapter.act.archivedAt !== null ||
        row.novel.archivedAt !== null,
    };
  });

  // Codex entries.
  const entryRows = await client.codexEntry.findMany({
    where: { ...scope.owners, deletedAt: null, searchText: { contains: pattern } },
    orderBy: [{ name: "asc" }],
    take,
    select: {
      id: true,
      name: true,
      type: true,
      novelId: true,
      seriesId: true,
      archivedAt: true,
      description: true,
      novel: { select: { title: true } },
      series: { select: { title: true } },
    },
  });
  if (entryRows.length > SEARCH_LIMIT) more.push("entries");
  const shownEntries = entryRows.slice(0, SEARCH_LIMIT);

  const snippetRows = await client.snippet.findMany({
    where: { ...scope.snippetOwners, deletedAt: null, searchText: { contains: pattern } },
    orderBy: [{ title: "asc" }],
    take,
    select: {
      id: true,
      title: true,
      novelId: true,
      seriesId: true,
      archivedAt: true,
      doc: true,
      novel: { select: { title: true } },
      series: { select: { title: true } },
    },
  });
  if (snippetRows.length > SEARCH_LIMIT) more.push("snippets");
  const shownSnippets = snippetRows.slice(0, SEARCH_LIMIT);

  const books = await firstBooks(
    client,
    [...shownEntries, ...shownSnippets].flatMap((row) => (row.seriesId ? [row.seriesId] : [])),
  );
  // In a novel search, a series item opens in this novel.
  const openIn = (row: { novelId: string | null; seriesId: string | null }) =>
    row.novelId ??
    (query.scope === "novel" ? (query.novelId ?? null) : (books.get(row.seriesId ?? "") ?? null));

  const entries: EntryHitDto[] = shownEntries.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    scope: row.seriesId ? "series" : "novel",
    novelId: openIn(row),
    ownerTitle: row.series?.title ?? row.novel?.title ?? "",
    excerpt: row.name.toLowerCase().includes(needle)
      ? null
      : excerptOf(proseText(row.description, { purpose: "words" }), needle),
    archived: row.archivedAt !== null,
  }));
  const snippets: SnippetHitDto[] = shownSnippets.map((row) => ({
    id: row.id,
    title: row.title,
    scope: row.seriesId ? "series" : "novel",
    novelId: openIn(row),
    ownerTitle: row.series?.title ?? row.novel?.title ?? "",
    excerpt: excerptOf(proseText(row.doc, { purpose: "words" }), needle),
    archived: row.archivedAt !== null,
  }));

  // The library itself: only in a library search.
  const result: SearchResultDto = {
    query: query.q,
    scope: query.scope,
    scenes,
    entries,
    snippets,
    novels: [],
    series: [],
    more,
  };
  if (query.scope === "library") {
    const novelRows = await client.novel.findMany({
      where: {
        workspaceId,
        deletedAt: null,
        AND: [
          { OR: [{ seriesId: null }, { series: { deletedAt: null } }] },
          { OR: [{ title: contains }, { subtitle: contains }, { description: contains }] },
        ],
      },
      orderBy: [{ title: "asc" }],
      take,
      select: {
        id: true,
        title: true,
        subtitle: true,
        archivedAt: true,
        series: { select: { title: true, archivedAt: true } },
      },
    });
    if (novelRows.length > SEARCH_LIMIT) more.push("novels");
    result.novels = novelRows.slice(0, SEARCH_LIMIT).map((row) => ({
      id: row.id,
      title: row.title,
      subtitle: row.subtitle,
      seriesTitle: row.series?.title ?? null,
      archived: row.archivedAt !== null || (row.series?.archivedAt ?? null) !== null,
    }));
    const seriesRows = await client.series.findMany({
      where: {
        workspaceId,
        deletedAt: null,
        OR: [{ title: contains }, { description: contains }],
      },
      orderBy: [{ title: "asc" }],
      take,
      select: {
        id: true,
        title: true,
        archivedAt: true,
        _count: { select: { novels: { where: { deletedAt: null } } } },
      },
    });
    if (seriesRows.length > SEARCH_LIMIT) more.push("series");
    result.series = seriesRows.slice(0, SEARCH_LIMIT).map((row) => ({
      id: row.id,
      title: row.title,
      books: row._count.novels,
      archived: row.archivedAt !== null,
    }));
  }
  return result;
}
