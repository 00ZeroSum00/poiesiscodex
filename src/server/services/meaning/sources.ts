import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { aiParagraphs } from "@/shared/text/ai-text.ts";

// What search by meaning may read (ADR-150): scenes, Codex entries and musings of the novels it
// is switched on for, without anything set to never be sent to AI and without the trash. The
// index is compared with this list, so every way of saving, importing or restoring is covered.

export type SourceKind = "scene" | "entry" | "snippet";

export interface Item {
  kind: SourceKind;
  id: string;
  stamp: string;
}

/** The items as a subquery: kind, id, stamp, changed. Null: every novel it is on for. */
function itemsSql(workspaceId: string, novelIds: readonly string[] | null): Prisma.Sql {
  const some = novelIds ? Prisma.sql`AND n."id" = ANY(${[...novelIds]}::uuid[])` : Prisma.empty;
  const novels = Prisma.sql`
    SELECT n."id", n."seriesId" FROM "Novel" n
    JOIN "MeaningNovel" m ON m."novelId" = n."id"
    LEFT JOIN "Series" r ON r."id" = n."seriesId"
    WHERE n."workspaceId" = ${workspaceId}::uuid AND n."deletedAt" IS NULL
      AND r."deletedAt" IS NULL ${some}`;
  return Prisma.sql`
    WITH chosen AS (${novels})
    SELECT 'scene' AS kind, s."id", s."version" || ':' || c."version" AS stamp,
           GREATEST(s."updatedAt", c."updatedAt") AS changed
    FROM "Scene" s JOIN "SceneContent" c ON c."sceneId" = s."id"
    WHERE s."novelId" IN (SELECT "id" FROM chosen) AND NOT s."aiExcluded"
    UNION ALL
    SELECT 'entry', e."id", e."version"::text, e."updatedAt" FROM "CodexEntry" e
    WHERE e."deletedAt" IS NULL AND e."aiVisibility" <> 'never'
      AND (e."novelId" IN (SELECT "id" FROM chosen) OR e."seriesId" IN (SELECT "seriesId" FROM chosen))
    UNION ALL
    SELECT 'snippet', p."id", p."version" || ':' || p."bodyVersion", p."updatedAt" FROM "Snippet" p
    WHERE p."deletedAt" IS NULL AND p."aiVisibility" <> 'never'
      AND (p."novelId" IN (SELECT "id" FROM chosen) OR p."seriesId" IN (SELECT "seriesId" FROM chosen))`;
}

/** Joins stored passages, `x`, to the items, `i`. */
const JOIN = Prisma.sql`i."id" = COALESCE(x."sceneId", x."entryId", x."snippetId")`;

/** The next source whose vectors are missing or out of date, once it has rested from typing. */
export async function nextDue(
  client: Db,
  workspaceId: string,
  settledBefore: Date,
): Promise<Item | null> {
  const rows = await client.$queryRaw<Item[]>`
    SELECT i.kind, i."id", i.stamp FROM (${itemsSql(workspaceId, null)}) i
    LEFT JOIN "PassageIndex" x ON ${JOIN}
    WHERE (x."id" IS NULL OR x."stamp" <> i.stamp) AND i.changed <= ${settledBefore}
    ORDER BY i.changed DESC, i."id" LIMIT 1`;
  return rows[0] ?? null;
}

/** The source as it may be read now, or null when it may not (any more). */
export async function currentItem(
  client: Db | Tx,
  workspaceId: string,
  id: string,
): Promise<Item | null> {
  const rows = await client.$queryRaw<Item[]>`
    SELECT i.kind, i."id", i.stamp FROM (${itemsSql(workspaceId, null)}) i WHERE i."id" = ${id}::uuid`;
  return rows[0] ?? null;
}

/** Removes vectors of everything that may no longer be read. */
export async function removeObsolete(client: Db | Tx, workspaceId: string): Promise<number> {
  return client.$executeRaw`
    DELETE FROM "PassageIndex" x WHERE x."workspaceId" = ${workspaceId}::uuid
      AND NOT EXISTS (SELECT 1 FROM (${itemsSql(workspaceId, null)}) i WHERE ${JOIN})`;
}

export async function countItems(
  client: Db | Tx,
  workspaceId: string,
  novelIds: readonly string[] | null,
): Promise<{ total: number; done: number; unreadable: number }> {
  const rows = await client.$queryRaw<{ total: number; done: number; unreadable: number }[]>`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE x."stamp" = i.stamp AND NOT x."failed")::int AS done,
           count(*) FILTER (WHERE x."stamp" = i.stamp AND x."failed")::int AS unreadable
    FROM (${itemsSql(workspaceId, novelIds)}) i LEFT JOIN "PassageIndex" x ON ${JOIN}`;
  return rows[0] ?? { total: 0, done: 0, unreadable: 0 };
}

export interface StoredPassages {
  kind: SourceKind;
  id: string;
  hashes: string[];
  vectors: Uint8Array;
}

/** The stored vectors of everything that may be read in these novels and their series. */
export async function storedPassages(
  client: Db,
  workspaceId: string,
  novelIds: readonly string[],
): Promise<StoredPassages[]> {
  return client.$queryRaw<StoredPassages[]>`
    SELECT i.kind, i."id", x."hashes", x."vectors" FROM (${itemsSql(workspaceId, novelIds)}) i
    JOIN "PassageIndex" x ON ${JOIN}
    WHERE NOT x."failed" AND cardinality(x."hashes") > 0`;
}

export interface SourceText {
  /** The name it stands under: part of what the model reads. Empty for scenes. */
  title: string;
  paragraphs: string[];
}

/** The text of these sources as AI may see it. */
export async function sourceTexts(
  client: Db,
  items: readonly Pick<Item, "kind" | "id">[],
): Promise<Map<string, SourceText>> {
  const ids = (kind: SourceKind) => items.filter((i) => i.kind === kind).map((i) => i.id);
  const [scenes, entries, snippets] = await Promise.all([
    client.sceneContent.findMany({
      where: { sceneId: { in: ids("scene") } },
      select: { sceneId: true, doc: true },
    }),
    client.codexEntry.findMany({
      where: { id: { in: ids("entry") } },
      select: { id: true, name: true, description: true },
    }),
    client.snippet.findMany({
      where: { id: { in: ids("snippet") } },
      select: { id: true, title: true, doc: true },
    }),
  ]);
  return new Map<string, SourceText>([
    ...scenes.map((s) => [s.sceneId, { title: "", paragraphs: aiParagraphs(s.doc) }] as const),
    ...entries.map(
      (e) => [e.id, { title: e.name, paragraphs: aiParagraphs(e.description) }] as const,
    ),
    ...snippets.map((s) => [s.id, { title: s.title, paragraphs: aiParagraphs(s.doc) }] as const),
  ]);
}
