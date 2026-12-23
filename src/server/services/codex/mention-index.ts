import "server-only";
import type { MentionSourceType } from "@/generated/prisma/client.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import { enqueueJob } from "@/server/jobs/queue.ts";
import type { OwnerScope } from "@/server/services/codex/common.ts";
import { detectMentions, excerptAround, type MatchRule } from "@/shared/codex/mentions.ts";
import { proseText } from "@/shared/text/word-count.ts";

// Mention indexing (ADR-061, CDX-010). A source is a scene's prose, a scene's summary, a
// snippet or an entry's description. Saving a source marks it pending and queues a job in
// the same transaction; the job publishes only if the source version and the scope's rules
// version are still the ones it computed from, so an older job can never overwrite newer
// results.

interface LoadedSource {
  workspaceId: string;
  owner: OwnerScope;
  sceneId: string | null;
  version: number;
  text: string;
  /** An entry's own description never mentions itself. */
  selfEntryId: string | null;
}

const MAX_MENTIONS_PER_SOURCE = 5000;

async function loadSource(
  client: Db | Tx,
  type: MentionSourceType,
  id: string,
): Promise<LoadedSource | null> {
  if (type === "scene") {
    const content = await client.sceneContent.findUnique({
      where: { sceneId: id },
      select: { workspaceId: true, novelId: true, version: true, doc: true },
    });
    if (!content) return null;
    return {
      workspaceId: content.workspaceId,
      owner: { novelId: content.novelId, seriesId: null },
      sceneId: id,
      version: content.version,
      text: proseText(content.doc, { purpose: "words" }),
      selfEntryId: null,
    };
  }
  if (type === "summary") {
    const scene = await client.scene.findUnique({
      where: { id },
      select: { workspaceId: true, novelId: true, version: true, summary: true },
    });
    if (!scene) return null;
    return {
      workspaceId: scene.workspaceId,
      owner: { novelId: scene.novelId, seriesId: null },
      sceneId: id,
      version: scene.version,
      text: scene.summary,
      selfEntryId: null,
    };
  }
  if (type === "snippet") {
    const snippet = await client.snippet.findUnique({
      where: { id },
      select: { workspaceId: true, novelId: true, seriesId: true, bodyVersion: true, doc: true },
    });
    if (!snippet) return null;
    return {
      workspaceId: snippet.workspaceId,
      owner: { novelId: snippet.novelId, seriesId: snippet.seriesId },
      sceneId: null,
      version: snippet.bodyVersion,
      text: proseText(snippet.doc, { purpose: "words" }),
      selfEntryId: null,
    };
  }
  const entry = await client.codexEntry.findUnique({
    where: { id },
    select: { workspaceId: true, novelId: true, seriesId: true, version: true, description: true },
  });
  if (!entry) return null;
  return {
    workspaceId: entry.workspaceId,
    owner: { novelId: entry.novelId, seriesId: entry.seriesId },
    sceneId: null,
    version: entry.version,
    text: proseText(entry.description, { purpose: "words" }),
    selfEntryId: id,
  };
}

/** "<novel rules>:<series rules>" for a source's scope; changes whenever matching may. */
export async function rulesStamp(client: Db | Tx, owner: OwnerScope): Promise<string> {
  if (owner.novelId) {
    const novel = await client.novel.findUnique({
      where: { id: owner.novelId },
      select: {
        codexRulesVersion: true,
        series: { select: { codexRulesVersion: true, deletedAt: true } },
      },
    });
    const series = novel?.series && !novel.series.deletedAt ? novel.series : null;
    return `${String(novel?.codexRulesVersion ?? 0)}:${series ? String(series.codexRulesVersion) : "-"}`;
  }
  const series = await client.series.findUnique({
    where: { id: owner.seriesId ?? "" },
    select: { codexRulesVersion: true },
  });
  return `-:${String(series?.codexRulesVersion ?? 0)}`;
}

/**
 * Matching rules of the entries a source can see that are tracked in that kind of source
 * (null: every tracked entry, for chats, which have one switch per novel).
 */
export async function matchRules(
  client: Db | Tx,
  owner: OwnerScope,
  type: MentionSourceType | null,
): Promise<MatchRule[]> {
  const scopes: OwnerScope[] = [];
  if (owner.novelId) {
    scopes.push({ novelId: owner.novelId, seriesId: null });
    const novel = await client.novel.findUnique({
      where: { id: owner.novelId },
      select: { series: { select: { id: true, deletedAt: true } } },
    });
    if (novel?.series && !novel.series.deletedAt) {
      scopes.push({ novelId: null, seriesId: novel.series.id });
    }
  } else if (owner.seriesId) {
    scopes.push({ novelId: null, seriesId: owner.seriesId });
  }
  if (scopes.length === 0) return [];
  const entries = await client.codexEntry.findMany({
    where: {
      OR: scopes,
      archivedAt: null,
      deletedAt: null,
      trackingEnabled: true,
      ...(type === null ? {} : { trackIn: { has: type } }),
    },
    select: {
      id: true,
      name: true,
      caseSensitive: true,
      pluralize: true,
      aliases: { select: { value: true, isExclusion: true } },
    },
    orderBy: { id: "asc" },
  });
  return entries.map((entry) => ({
    entryId: entry.id,
    terms: [entry.name, ...entry.aliases.filter((a) => !a.isExclusion).map((a) => a.value)],
    exclusions: entry.aliases.filter((a) => a.isExclusion).map((a) => a.value),
    caseSensitive: entry.caseSensitive,
    pluralize: entry.pluralize,
  }));
}

/**
 * Marks a source pending and queues its indexing. Call inside the transaction that saved
 * the source, after the save (so the version read here is the new one).
 */
export async function queueSourceIndex(
  tx: Tx,
  type: MentionSourceType,
  sourceId: string,
  workspaceId: string,
  owner: OwnerScope,
  version: number,
  /** Set to re-run work that already ran for this version (the refresh action). */
  nonce = "",
  /** The scope's rules stamp, when the caller already read it in this transaction. */
  knownStamp?: string,
): Promise<void> {
  await tx.mentionSource.upsert({
    where: { sourceType_sourceId: { sourceType: type, sourceId } },
    create: {
      sourceType: type,
      sourceId,
      workspaceId,
      novelId: owner.novelId,
      seriesId: owner.seriesId,
      state: "pending",
    },
    update: { state: "pending", error: null, novelId: owner.novelId, seriesId: owner.seriesId },
  });
  const stamp = knownStamp ?? (await rulesStamp(tx, owner));
  await enqueueJob(tx, {
    type: "mentions.index",
    workspaceId,
    scope: { sourceType: type, sourceId },
    idempotencyKey: `mentions:${type}:${sourceId}:${String(version)}:${stamp}${nonce ? `:${nonce}` : ""}`,
  });
}

export type IndexOutcome = "indexed" | "superseded" | "missing";

/** Indexes one source now (the job handler; also used by tests). */
export async function indexSource(
  client: Db,
  type: MentionSourceType,
  sourceId: string,
): Promise<IndexOutcome> {
  const source = await loadSource(client, type, sourceId);
  if (!source) {
    await client.mention.deleteMany({ where: { sourceType: type, sourceId } });
    await client.mentionSource.deleteMany({ where: { sourceType: type, sourceId } });
    return "missing";
  }
  const stamp = await rulesStamp(client, source.owner);
  const rules = (await matchRules(client, source.owner, type)).filter(
    (rule) => rule.entryId !== source.selfEntryId,
  );
  const found = detectMentions(source.text, rules).slice(0, MAX_MENTIONS_PER_SOURCE);

  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.mentions:${type}:${sourceId}`}))`;
    const current = await loadSource(tx, type, sourceId);
    if (!current || current.version !== source.version) return "superseded";
    if ((await rulesStamp(tx, current.owner)) !== stamp) return "superseded";
    await tx.mention.deleteMany({ where: { sourceType: type, sourceId } });
    if (found.length > 0) {
      await tx.mention.createMany({
        data: found.map((match) => ({
          id: newId(),
          workspaceId: source.workspaceId,
          sourceType: type,
          sourceId,
          sourceVersion: source.version,
          novelId: source.owner.novelId,
          seriesId: source.owner.seriesId,
          sceneId: source.sceneId,
          entryId: match.entryIds.length === 1 ? (match.entryIds[0] ?? null) : null,
          candidateEntryIds: match.entryIds.length > 1 ? match.entryIds : [],
          alias: match.text.slice(0, 240),
          start: match.start,
          end: match.end,
          excerpt: excerptAround(source.text, match.start, match.end).slice(0, 400),
        })),
      });
    }
    await tx.mentionSource.upsert({
      where: { sourceType_sourceId: { sourceType: type, sourceId } },
      create: {
        sourceType: type,
        sourceId,
        workspaceId: source.workspaceId,
        novelId: source.owner.novelId,
        seriesId: source.owner.seriesId,
        state: "ready",
        indexedVersion: source.version,
        indexedRules: stamp,
      },
      update: { state: "ready", error: null, indexedVersion: source.version, indexedRules: stamp },
    });
    return "indexed";
  });
}

/** Records a failed indexing attempt (shown in the Mentions tab with a refresh action). */
export async function markSourceFailed(
  client: Db,
  type: MentionSourceType,
  sourceId: string,
  message: string,
): Promise<void> {
  await client.mentionSource.updateMany({
    where: { sourceType: type, sourceId },
    data: { state: "failed", error: message.slice(0, 300) },
  });
}

/** Every source in a novel (its scenes, summaries, snippets and entries). */
async function novelSources(client: Db | Tx, novelId: string) {
  const [scenes, contents, snippets, entries] = await Promise.all([
    client.scene.findMany({
      where: { novelId },
      select: { id: true, version: true, workspaceId: true, summary: true },
    }),
    client.sceneContent.findMany({ where: { novelId }, select: { sceneId: true, version: true } }),
    client.snippet.findMany({ where: { novelId }, select: { id: true, bodyVersion: true } }),
    client.codexEntry.findMany({ where: { novelId }, select: { id: true, version: true } }),
  ]);
  const owner = { novelId, seriesId: null };
  return {
    owner,
    workspaceId: scenes[0]?.workspaceId ?? null,
    items: [
      ...contents.map((c) => ({ type: "scene" as const, id: c.sceneId, version: c.version })),
      ...scenes
        .filter((s) => s.summary.trim() !== "")
        .map((s) => ({ type: "summary" as const, id: s.id, version: s.version })),
      ...snippets.map((s) => ({ type: "snippet" as const, id: s.id, version: s.bodyVersion })),
      ...entries.map((e) => ({ type: "entry" as const, id: e.id, version: e.version })),
    ],
  };
}

/** The rules counter of a novel or series (null when it is gone). */
export async function scopeRulesVersion(client: Db, owner: OwnerScope): Promise<number | null> {
  if (owner.novelId) {
    const novel = await client.novel.findUnique({
      where: { id: owner.novelId },
      select: { codexRulesVersion: true },
    });
    return novel?.codexRulesVersion ?? null;
  }
  const series = await client.series.findUnique({
    where: { id: owner.seriesId ?? "" },
    select: { codexRulesVersion: true },
  });
  return series?.codexRulesVersion ?? null;
}

/** Sources queued per transaction by a re-index (one commit each, P16-06). */
const REINDEX_BATCH = 250;

/** Queues re-indexing of everything that can see a scope's entries (rules changed). */
export async function reindexScope(
  client: Db,
  owner: OwnerScope,
  workspaceId: string,
  nonce = "",
): Promise<number> {
  const groups: {
    owner: OwnerScope;
    items: { type: MentionSourceType; id: string; version: number }[];
  }[] = [];
  if (owner.novelId) {
    groups.push(await novelSources(client, owner.novelId));
  } else if (owner.seriesId) {
    const [snippets, entries, novels] = await Promise.all([
      client.snippet.findMany({
        where: { seriesId: owner.seriesId },
        select: { id: true, bodyVersion: true },
      }),
      client.codexEntry.findMany({
        where: { seriesId: owner.seriesId },
        select: { id: true, version: true },
      }),
      client.novel.findMany({
        where: { seriesId: owner.seriesId, deletedAt: null },
        select: { id: true },
      }),
    ]);
    groups.push({
      owner,
      items: [
        ...snippets.map((s) => ({ type: "snippet" as const, id: s.id, version: s.bodyVersion })),
        ...entries.map((e) => ({ type: "entry" as const, id: e.id, version: e.version })),
      ],
    });
    for (const novel of novels) groups.push(await novelSources(client, novel.id));
  }
  let queued = 0;
  for (const group of groups) {
    for (let at = 0; at < group.items.length; at += REINDEX_BATCH) {
      const batch = group.items.slice(at, at + REINDEX_BATCH);
      await client.$transaction(
        async (tx) => {
          const stamp = await rulesStamp(tx, group.owner);
          for (const item of batch) {
            await queueSourceIndex(
              tx,
              item.type,
              item.id,
              workspaceId,
              group.owner,
              item.version,
              nonce,
              stamp,
            );
          }
        },
        { timeout: 60_000 },
      );
      queued += batch.length;
    }
  }
  return queued;
}

/**
 * Queues indexing of scene prose and summaries that have never been indexed: scenes written
 * before the Codex existed, or brought in some other way (Phase 6 follow-up to ADR-061).
 * Safe to run repeatedly; returns how many sources it queued.
 */
export async function queueUnindexed(client: Db, limit = 500): Promise<number> {
  const rows = await client.$queryRaw<
    {
      type: "scene" | "summary";
      id: string;
      workspaceId: string;
      novelId: string;
      version: number;
    }[]
  >`
    SELECT 'scene' AS type, c."sceneId" AS id, c."workspaceId", c."novelId", c."version"
    FROM "SceneContent" c
    LEFT JOIN "MentionSource" m ON m."sourceType" = 'scene' AND m."sourceId" = c."sceneId"
    WHERE m."sourceId" IS NULL
    UNION ALL
    SELECT 'summary' AS type, s."id", s."workspaceId", s."novelId", s."version"
    FROM "Scene" s
    LEFT JOIN "MentionSource" m ON m."sourceType" = 'summary' AND m."sourceId" = s."id"
    WHERE m."sourceId" IS NULL AND btrim(s."summary") <> ''
    LIMIT ${limit}`;
  for (const row of rows) {
    await client.$transaction((tx) =>
      queueSourceIndex(
        tx,
        row.type,
        row.id,
        row.workspaceId,
        { novelId: row.novelId, seriesId: null },
        row.version,
      ),
    );
  }
  return rows.length;
}
