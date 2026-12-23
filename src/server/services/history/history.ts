import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import type { Db } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { getRetention } from "@/server/services/history/retention.ts";
import { listImports } from "@/server/services/import/import.ts";
import { listArchived } from "@/server/services/structure/structure.ts";
import type { HistoryDto, RevisionSummary } from "@/shared/schemas/history.ts";

// History and storage for one novel (RVN-006, ADR-112): what is archived and can be restored,
// how many revisions are kept and of which kind, the import history and the retention rule.
// Counts only: no revision text is read here.

interface Counts {
  checkpoints: bigint;
  automatic: bigint;
  total: bigint;
}

const COUNTS = Prisma.sql`
  count(*) FILTER (WHERE reason = 'checkpoint' OR (reason = 'periodic' AND label <> ''))::bigint AS checkpoints,
  count(*) FILTER (WHERE reason = 'periodic' AND label = '')::bigint AS automatic,
  count(*)::bigint AS total`;

function summary(kind: RevisionSummary["kind"], row: Counts | undefined): RevisionSummary {
  const checkpoints = Number(row?.checkpoints ?? 0);
  const automatic = Number(row?.automatic ?? 0);
  const total = Number(row?.total ?? 0);
  return { kind, checkpoints, automatic, safety: total - checkpoints - automatic, total };
}

export async function getNovelHistory(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<HistoryDto> {
  const novel = await client.novel.findUnique({
    where: { id: novelId },
    select: {
      id: true,
      workspaceId: true,
      deletedAt: true,
      series: { select: { id: true, deletedAt: true } },
    },
  });
  if (!novel || novel.deletedAt) throw notFound();
  assertCan(actor, "library.read", { type: "novel", id: novel.id, workspaceId: novel.workspaceId });
  const seriesId = novel.series && !novel.series.deletedAt ? novel.series.id : null;
  const owner = {
    workspaceId: novel.workspaceId,
    OR: [{ novelId: novel.id }, ...(seriesId ? [{ seriesId }] : [])],
  };
  const ownerSql = seriesId
    ? Prisma.sql`("novelId" = ${novel.id}::uuid OR "seriesId" = ${seriesId}::uuid)`
    : Prisma.sql`"novelId" = ${novel.id}::uuid`;

  const [
    scenes,
    entries,
    snippets,
    structure,
    archivedEntries,
    archivedSnippets,
    chats,
    imports,
    retention,
    trashedEntries,
    trashedSnippets,
  ] = await Promise.all([
    client.$queryRaw<
      Counts[]
    >`SELECT ${COUNTS} FROM "SceneRevision" WHERE "novelId" = ${novel.id}::uuid`,
    client.$queryRaw<Counts[]>`SELECT ${COUNTS} FROM "CodexEntryRevision" WHERE "entryId" IN (
        SELECT id FROM "CodexEntry" WHERE "workspaceId" = ${novel.workspaceId}::uuid AND "deletedAt" IS NULL AND ${ownerSql})`,
    client.$queryRaw<Counts[]>`SELECT ${COUNTS} FROM "SnippetRevision" WHERE "snippetId" IN (
        SELECT id FROM "Snippet" WHERE "workspaceId" = ${novel.workspaceId}::uuid AND "deletedAt" IS NULL AND ${ownerSql})`,
    listArchived(client, actor, novel.id),
    client.codexEntry.findMany({
      where: { ...owner, deletedAt: null, archivedAt: { not: null } },
      orderBy: { name: "asc" },
      select: { id: true, name: true, type: true, version: true, archivedAt: true },
      take: 500,
    }),
    client.snippet.findMany({
      where: { ...owner, deletedAt: null, archivedAt: { not: null } },
      orderBy: { title: "asc" },
      select: { id: true, title: true, version: true, archivedAt: true },
      take: 500,
    }),
    // Chats are private: only the actor's own.
    client.chatThread.findMany({
      where: { novelId: novel.id, userId: actor.userId, archivedAt: { not: null } },
      orderBy: { archivedAt: "desc" },
      select: { id: true, title: true, version: true, archivedAt: true },
      take: 500,
    }),
    listImports(client, actor, novel.id),
    getRetention(client, actor),
    // The trash: what can be restored elsewhere or deleted permanently (ADR-115).
    client.codexEntry.findMany({
      where: { ...owner, deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, name: true, type: true, version: true, deletedAt: true },
      take: 500,
    }),
    client.snippet.findMany({
      where: { ...owner, deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, title: true, version: true, deletedAt: true },
      take: 500,
    }),
  ]);
  const iso = (value: Date | null) => (value ?? new Date(0)).toISOString();
  return {
    revisions: [
      summary("scenes", scenes[0]),
      summary("entries", entries[0]),
      summary("snippets", snippets[0]),
    ],
    archived: {
      structure,
      entries: archivedEntries.map((row) => ({ ...row, archivedAt: iso(row.archivedAt) })),
      snippets: archivedSnippets.map((row) => ({ ...row, archivedAt: iso(row.archivedAt) })),
      chats: chats.map((row) => ({ ...row, archivedAt: iso(row.archivedAt) })),
    },
    trash: {
      entries: trashedEntries.map((row) => ({ ...row, deletedAt: iso(row.deletedAt) })),
      snippets: trashedSnippets.map((row) => ({ ...row, deletedAt: iso(row.deletedAt) })),
    },
    canPurge: actor.workspace?.role === "owner",
    imports,
    retention,
  };
}
