import "server-only";
import { ProviderError } from "@/server/ai/errors.ts";
import { passageHash, passagesOf } from "@/server/ai/meaning/passages.ts";
import { similarity, splitVectors } from "@/server/ai/meaning/vectors.ts";
import { wordingFor } from "@/server/ai/meaning/wording.ts";
import type { Db } from "@/server/db/client.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { aiWorkspace, providerApiError } from "@/server/services/ai/common.ts";
import { embed, meaningModel } from "@/server/services/meaning/model.ts";
import { coverageOf } from "@/server/services/meaning/settings.ts";
import { sourceTexts, storedPassages, type SourceKind } from "@/server/services/meaning/sources.ts";
import { firstBooks, searchBounds, type Bounds } from "@/server/services/search/search.ts";
import {
  MEANING_LIMIT,
  meaningSearchSchema,
  type MeaningHitDto,
  type MeaningResultDto,
  type MeaningSearch,
} from "@/shared/schemas/meaning.ts";

// Search by meaning (CTX-013, ADR-150). The same bounds as the exact search decide where it
// looks, and again what is shown. Only the question goes to the model; everything else is
// arithmetic here. A passage is shown only as it stands in the text now.

interface Ranked {
  kind: SourceKind;
  id: string;
  /** Its passages, closest first. */
  passages: { hash: string; score: number }[];
}

export async function meaningSearch(
  client: Db,
  actor: Actor,
  raw: MeaningSearch,
): Promise<MeaningResultDto> {
  const query = meaningSearchSchema.parse(raw);
  const workspaceId = aiWorkspace(actor, "ai.use");
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const bounds = await searchBounds(client, workspaceId, query);
  const index = await client.meaningIndex.findUnique({
    where: { workspaceId },
    include: { novels: { select: { novelId: true } } },
  });
  const inScope = await client.novel.findMany({
    where: {
      workspaceId,
      deletedAt: null,
      ...(bounds.novelIds
        ? { id: { in: bounds.novelIds } }
        : { OR: [{ seriesId: null }, { series: { deletedAt: null } }] }),
    },
    select: { id: true },
  });
  const on = new Set(index?.novels.map((n) => n.novelId));
  const novelIds = inScope.map((n) => n.id).filter((id) => on.has(id));
  const base = { query: query.q, scope: query.scope, novelsOff: inScope.length - novelIds.length };
  if (!index || novelIds.length === 0) {
    return { ...base, state: "off", total: 0, done: 0, unreadable: 0, hits: [] };
  }
  const coverage = await coverageOf(client, index, novelIds);
  if (coverage.done === 0) return { ...base, ...coverage, hits: [] };

  const model = await meaningModel(workspaceId, index.modelId);
  let question: Int8Array | undefined;
  try {
    [question] = await embed(model, [wordingFor(model.modelId).query(query.q)]);
  } catch (error) {
    if (error instanceof ProviderError) throw providerApiError(error);
    throw error;
  }
  if (!question) return { ...base, ...coverage, hits: [] };
  const asked = question;
  const ranked: Ranked[] = (await storedPassages(client, workspaceId, novelIds))
    .map((row) => ({
      kind: row.kind,
      id: row.id,
      passages: splitVectors(row.vectors, row.hashes.length)
        .map((v, i) => ({ hash: row.hashes[i] ?? "", score: similarity(asked, v) }))
        .filter((p) => p.score > -1)
        .sort((a, b) => b.score - a.score),
    }))
    .filter((row) => row.passages.length > 0)
    .sort((a, b) => (b.passages[0]?.score ?? 0) - (a.passages[0]?.score ?? 0));

  const hits: MeaningHitDto[] = [];
  for (let at = 0; at < ranked.length && hits.length < MEANING_LIMIT; at += MEANING_LIMIT) {
    const some = ranked.slice(at, at + MEANING_LIMIT);
    hits.push(...(await describe(client, bounds, query, some)));
  }
  return { ...base, ...coverage, hits: hits.slice(0, MEANING_LIMIT) };
}

/** Results for these sources, in their order; those that may not be shown now are left out. */
async function describe(
  client: Db,
  bounds: Bounds,
  query: { scope: string; novelId?: string | undefined },
  ranked: Ranked[],
): Promise<MeaningHitDto[]> {
  const ids = (kind: SourceKind) => ranked.filter((r) => r.kind === kind).map((r) => r.id);
  const owner = {
    novelId: true,
    seriesId: true,
    archivedAt: true,
    novel: { select: { title: true } },
    series: { select: { title: true } },
  } as const;
  const [texts, scenes, entries, snippets] = await Promise.all([
    sourceTexts(client, ranked),
    client.scene.findMany({
      where: {
        id: { in: ids("scene") },
        aiExcluded: false,
        ...(bounds.novelIds ? { novelId: { in: bounds.novelIds } } : {}),
      },
      select: {
        id: true,
        novelId: true,
        title: true,
        archivedAt: true,
        novel: { select: { title: true, archivedAt: true } },
        chapter: {
          select: { title: true, archivedAt: true, act: { select: { archivedAt: true } } },
        },
      },
    }),
    client.codexEntry.findMany({
      where: {
        AND: [bounds.owners, { id: { in: ids("entry") } }],
        deletedAt: null,
        aiVisibility: { not: "never" },
      },
      select: { id: true, name: true, type: true, ...owner },
    }),
    client.snippet.findMany({
      where: {
        AND: [bounds.snippetOwners, { id: { in: ids("snippet") } }],
        deletedAt: null,
        aiVisibility: { not: "never" },
      },
      select: { id: true, title: true, ...owner },
    }),
  ]);
  const books = await firstBooks(
    client,
    [...entries, ...snippets].flatMap((row) => (row.seriesId ? [row.seriesId] : [])),
  );
  const owned = (row: (typeof snippets)[number] | (typeof entries)[number]) => ({
    novelId:
      row.novelId ??
      (query.scope === "novel" ? (query.novelId ?? null) : (books.get(row.seriesId ?? "") ?? null)),
    ownerTitle: row.series?.title ?? row.novel?.title ?? "",
    ownerKind: row.seriesId ? ("series" as const) : ("novel" as const),
    archived: row.archivedAt !== null,
  });
  const found = new Map<string, Omit<MeaningHitDto, "passage">>([
    ...scenes.map(
      (row) =>
        [
          row.id,
          {
            kind: "scene" as const,
            id: row.id,
            title: row.title || "Untitled scene",
            novelId: row.novelId,
            ownerTitle: row.novel.title,
            ownerKind: "novel" as const,
            where: row.chapter.title || "Untitled chapter",
            archived: [row, row.chapter, row.chapter.act, row.novel].some(
              (part) => part.archivedAt !== null,
            ),
          },
        ] as const,
    ),
    ...entries.map(
      (row) =>
        [
          row.id,
          { kind: "entry" as const, id: row.id, title: row.name, where: row.type, ...owned(row) },
        ] as const,
    ),
    ...snippets.map(
      (row) =>
        [
          row.id,
          { kind: "snippet" as const, id: row.id, title: row.title, where: "", ...owned(row) },
        ] as const,
    ),
  ]);
  return ranked.flatMap((row) => {
    const hit = found.get(row.id);
    const source = texts.get(row.id);
    if (!hit || !source) return [];
    const now = new Map(
      passagesOf(source.paragraphs).map((p) => [passageHash(source.title, p.text), p.text]),
    );
    const passage = row.passages.map((p) => now.get(p.hash)).find((text) => text !== undefined);
    return passage === undefined ? [] : [{ ...hit, passage }];
  });
}
