import "server-only";
import { appVersion } from "@/server/version.ts";
import { createHash } from "node:crypto";
import { createZip, type ZipInput } from "@/server/archive/zip.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { readSource, readVariant } from "@/server/services/assets/storage.ts";
import { exportFileName } from "@/server/services/manuscript/export.ts";
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  TABLES,
  assetFile,
  dataFile,
  type Manifest,
  type Rows,
} from "@/server/services/bundle/format.ts";
import type { RESEARCH_FORMATS } from "@/shared/schemas/research.ts";

// Project bundle export (IO-003, IO-011, ADR-070). Reads one novel (with the series
// material it can see) or one series with all its books, and writes the rows the import
// needs, nothing else: no users, sessions, preferences, audit, jobs, mention index, research
// passages (read again from the file) or other projects. Trashed material stays behind;
// archived material travels. Format 3 adds calendars, events, map layers and features, and
// family roles (ADR-131).

export type BundleTarget = { kind: "novel" | "series"; id: string };

const iso = (value: Date) => value.toISOString();
const isoOrNull = (value: Date | null) => (value ? value.toISOString() : null);

export async function latestMigration(client: Db): Promise<string> {
  const rows = await client.$queryRaw<{ migration_name: string }[]>`
    SELECT migration_name FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY migration_name DESC LIMIT 1`;
  return rows[0]?.migration_name ?? "";
}

interface Scope {
  workspaceId: string;
  title: string;
  seriesId: string | null;
  novelIds: string[];
  /** Series whose entries, fields and snippets come along (a novel's series, or the series). */
  codexSeriesId: string | null;
}

async function resolve(client: Db, actor: Actor, target: BundleTarget): Promise<Scope> {
  if (target.kind === "novel") {
    const novel = await client.novel.findUnique({
      where: { id: target.id },
      select: {
        id: true,
        workspaceId: true,
        title: true,
        deletedAt: true,
        series: { select: { id: true, deletedAt: true } },
      },
    });
    if (!novel || novel.deletedAt) throw notFound();
    assertCan(actor, "library.read", {
      type: "novel",
      id: novel.id,
      workspaceId: novel.workspaceId,
    });
    const series = novel.series && !novel.series.deletedAt ? novel.series.id : null;
    return {
      workspaceId: novel.workspaceId,
      title: novel.title,
      seriesId: null,
      novelIds: [novel.id],
      codexSeriesId: series,
    };
  }
  const series = await client.series.findUnique({
    where: { id: target.id },
    select: { id: true, workspaceId: true, title: true, deletedAt: true },
  });
  if (!series || series.deletedAt) throw notFound();
  assertCan(actor, "library.read", {
    type: "series",
    id: series.id,
    workspaceId: series.workspaceId,
  });
  const novels = await client.novel.findMany({
    where: { seriesId: series.id, deletedAt: null },
    select: { id: true },
    orderBy: { seriesRank: "asc" },
  });
  return {
    workspaceId: series.workspaceId,
    title: series.title,
    seriesId: series.id,
    novelIds: novels.map((novel) => novel.id),
    codexSeriesId: series.id,
  };
}

/** Collects every row of the bundle. Exposed for tests. */
export async function collectBundle(
  client: Db,
  actor: Actor,
  target: BundleTarget,
): Promise<{ rows: Rows; omitted: { progressions: number }; scope: Scope }> {
  const scope = await resolve(client, actor, target);
  const novelIds = scope.novelIds;
  const ownerWhere = {
    OR: [
      { novelId: { in: novelIds } },
      ...(scope.codexSeriesId ? [{ seriesId: scope.codexSeriesId }] : []),
    ],
  };

  const [series, novels, acts, chapters, scenes, labels] = await Promise.all([
    scope.seriesId ? client.series.findMany({ where: { id: scope.seriesId } }) : [],
    client.novel.findMany({ where: { id: { in: novelIds } }, orderBy: { seriesRank: "asc" } }),
    client.act.findMany({ where: { novelId: { in: novelIds } }, orderBy: { rank: "asc" } }),
    client.chapter.findMany({ where: { novelId: { in: novelIds } }, orderBy: { rank: "asc" } }),
    client.scene.findMany({ where: { novelId: { in: novelIds } }, orderBy: { rank: "asc" } }),
    client.sceneLabel.findMany({ where: { novelId: { in: novelIds } }, orderBy: { rank: "asc" } }),
  ]);
  const sceneIds = scenes.map((scene) => scene.id);
  const [labelLinks, contents, sceneRevisions, entries, fields, snippets] = await Promise.all([
    client.sceneLabelLink.findMany({ where: { novelId: { in: novelIds } } }),
    client.sceneContent.findMany({ where: { novelId: { in: novelIds } } }),
    client.sceneRevision.findMany({
      where: { novelId: { in: novelIds } },
      orderBy: [{ sceneId: "asc" }, { createdAt: "asc" }],
    }),
    client.codexEntry.findMany({
      where: { ...ownerWhere, deletedAt: null },
      orderBy: { name: "asc" },
    }),
    client.codexFieldDefinition.findMany({ where: ownerWhere, orderBy: { rank: "asc" } }),
    client.snippet.findMany({
      where: { ...ownerWhere, deletedAt: null },
      orderBy: { title: "asc" },
    }),
  ]);
  const entryIds = entries.map((entry) => entry.id);
  const entrySet = new Set(entryIds);
  const sceneSet = new Set(sceneIds);
  const fieldSet = new Set(fields.map((field) => field.id));
  const [aliases, entryTags, fieldValues, relations, references, progressions, entryRevisions] =
    await Promise.all([
      client.codexAlias.findMany({ where: { entryId: { in: entryIds } } }),
      client.codexEntryTag.findMany({ where: { entryId: { in: entryIds } } }),
      client.codexFieldValue.findMany({
        where: { entryId: { in: entryIds }, fieldId: { in: [...fieldSet] } },
      }),
      client.codexRelation.findMany({
        where: { sourceId: { in: entryIds }, targetId: { in: entryIds } },
      }),
      client.sceneReference.findMany({
        where: { sceneId: { in: sceneIds }, entryId: { in: entryIds } },
      }),
      client.codexProgression.findMany({
        where: { entryId: { in: entryIds } },
        orderBy: [{ entryId: "asc" }, { sequence: "asc" }],
      }),
      client.codexEntryRevision.findMany({
        where: { entryId: { in: entryIds } },
        orderBy: [{ entryId: "asc" }, { createdAt: "asc" }],
      }),
    ]);
  const snippetIds = snippets.map((snippet) => snippet.id);
  const snippetRevisions = await client.snippetRevision.findMany({
    where: { snippetId: { in: snippetIds } },
    orderBy: [{ snippetId: "asc" }, { createdAt: "asc" }],
  });
  const tagIds = [...new Set(entryTags.map((link) => link.tagId))];
  const tags = await client.codexTag.findMany({ where: { id: { in: tagIds } } });

  // Progressions anchored in books that are not in the bundle cannot travel (ADR-070).
  const keptProgressions = progressions.filter(
    (row) => sceneSet.has(row.anchorSceneId) && (!row.fieldId || fieldSet.has(row.fieldId)),
  );
  const assetIds = [
    ...series.map((row) => row.coverAssetId),
    ...novels.map((row) => row.coverAssetId),
    ...entries.map((row) => row.thumbnailAssetId),
  ].filter((id): id is string => id !== null);
  const assets = await client.asset.findMany({
    where: {
      id: { in: assetIds },
      status: "ready",
      workspaceId: scope.workspaceId,
      kind: { in: ["cover", "codex_thumbnail"] },
    },
    orderBy: { id: "asc" },
  });
  const assetSet = new Set(assets.map((asset) => asset.id));
  const asset = (id: string | null) => (id && assetSet.has(id) ? id : null);

  // Library images and research documents (ADR-126): those the project owns, and those of
  // the whole library that are listed with its entries or scenes. Trashed ones stay behind.
  const linkedTo = {
    OR: [{ entryId: { in: entryIds } }, { sceneId: { in: sceneIds } }],
  };
  const [libraryAssets, researchDocuments] = await Promise.all([
    client.libraryAsset.findMany({
      where: {
        workspaceId: scope.workspaceId,
        deletedAt: null,
        asset: { status: "ready", kind: "library_image" },
        OR: [...ownerWhere.OR, { links: { some: linkedTo } }],
      },
      include: { asset: true },
      orderBy: { id: "asc" },
    }),
    client.researchDocument.findMany({
      where: {
        workspaceId: scope.workspaceId,
        deletedAt: null,
        asset: { status: "ready", kind: "research_source" },
        OR: [...ownerWhere.OR, { links: { some: linkedTo } }],
      },
      include: { asset: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const [assetLinks, researchLinks] = await Promise.all([
    client.assetLink.findMany({
      where: { libraryAssetId: { in: libraryAssets.map((row) => row.id) }, ...linkedTo },
      orderBy: { id: "asc" },
    }),
    client.researchLink.findMany({
      where: { documentId: { in: researchDocuments.map((row) => row.id) }, ...linkedTo },
      orderBy: { id: "asc" },
    }),
  ]);
  // The Phase 14 world (format 3): calendars and events the project owns (trashed events stay
  // behind) with their links to entries and scenes in the bundle; the layers, markers and
  // regions of the maps above with their links to entries and scenes in the bundle.
  const [calendars, events] = await Promise.all([
    client.storyCalendar.findMany({
      where: ownerWhere,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    client.storyEvent.findMany({
      where: { ...ownerWhere, deletedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ]);
  const calendarSet = new Set(calendars.map((row) => row.id));
  const keptEvents = events.filter((row) => !row.calendarId || calendarSet.has(row.calendarId));
  const mapIds = libraryAssets.filter((row) => row.isMap).map((row) => row.id);
  const [eventLinks, mapLayers, mapFeatures] = await Promise.all([
    client.storyEventLink.findMany({
      where: { eventId: { in: keptEvents.map((row) => row.id) }, ...linkedTo },
      orderBy: { id: "asc" },
    }),
    client.mapLayer.findMany({
      where: { libraryAssetId: { in: mapIds } },
      orderBy: [{ libraryAssetId: "asc" }, { position: "asc" }, { id: "asc" }],
    }),
    client.mapFeature.findMany({
      where: { libraryAssetId: { in: mapIds } },
      orderBy: [{ libraryAssetId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    }),
  ]);
  const graphPlaces = await client.graphPlace.findMany({
    where: { novelId: { in: novelIds }, entryId: { in: entries.map((entry) => entry.id) } },
    orderBy: [{ novelId: "asc" }, { entryId: "asc" }],
  });
  const featureLinks = await client.mapFeatureLink.findMany({
    where: { featureId: { in: mapFeatures.map((row) => row.id) }, ...linkedTo },
    orderBy: { id: "asc" },
  });
  const linkRow = (row: {
    id: string;
    entryId: string | null;
    sceneId: string | null;
    createdAt: Date;
  }) => ({
    id: row.id,
    entryId: row.entryId,
    sceneId: row.sceneId,
    createdAt: iso(row.createdAt),
  });
  const color = (value: string | null) => value as Rows["storyEvents"][number]["color"];

  /** Owners outside the project (the whole library) are kept as such; the import decides. */
  const ownerOf = (row: { novelId: string | null; seriesId: string | null }) => ({
    novelId: row.novelId && novelIds.includes(row.novelId) ? row.novelId : null,
    seriesId: row.seriesId && row.seriesId === scope.codexSeriesId ? row.seriesId : null,
  });
  const fileRow = (row: {
    id: string;
    kind: "library_image" | "research_source";
    originalName: string;
    altText: string;
    sha256: string;
  }) => ({
    id: row.id,
    kind: row.kind,
    originalName: row.originalName,
    altText: row.altText,
    sha256: row.sha256,
    crop: null,
  });

  const rows: Rows = {
    series: series.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      coverAssetId: asset(row.coverAssetId),
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    novels: novels.map((row) => ({
      id: row.id,
      seriesId: scope.seriesId ? row.seriesId : null,
      seriesRank: scope.seriesId ? row.seriesRank : null,
      seriesNumber: scope.seriesId && row.seriesNumber !== null ? Number(row.seriesNumber) : null,
      title: row.title,
      subtitle: row.subtitle,
      authorName: row.authorName,
      penName: row.penName,
      description: row.description,
      coverAssetId: asset(row.coverAssetId),
      status: row.status,
      defaultPov: row.defaultPov,
      defaultTense: row.defaultTense,
      language: row.language,
      exportDefaults: row.exportDefaults ?? {},
      chatMentions: row.chatMentions,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    acts: acts.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      rank: row.rank,
      title: row.title,
      summary: row.summary,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    chapters: chapters.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      actId: row.actId,
      rank: row.rank,
      title: row.title,
      subtitle: row.subtitle,
      summary: row.summary,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    scenes: scenes.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      chapterId: row.chapterId,
      rank: row.rank,
      title: row.title,
      subtitle: row.subtitle,
      summary: row.summary,
      status: row.status,
      povCharacter: row.povCharacter,
      povEntryId: row.povEntryId && entrySet.has(row.povEntryId) ? row.povEntryId : null,
      aiExcluded: row.aiExcluded,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    sceneLabels: labels.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      name: row.name,
      color: row.color,
      rank: row.rank,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    sceneLabelLinks: labelLinks.map((row) => ({
      sceneId: row.sceneId,
      labelId: row.labelId,
      createdAt: iso(row.createdAt),
    })),
    sceneContents: contents.map((row) => ({
      sceneId: row.sceneId,
      doc: row.doc,
      schemaVersion: row.schemaVersion,
      wordCount: row.wordCount,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    sceneRevisions: sceneRevisions.map((row) => ({
      id: row.id,
      sceneId: row.sceneId,
      doc: row.doc,
      schemaVersion: row.schemaVersion,
      contentVersion: row.contentVersion,
      wordCount: row.wordCount,
      reason: row.reason,
      label: row.label,
      createdAt: iso(row.createdAt),
    })),
    codexTags: tags.map((row) => ({ id: row.id, name: row.name, color: row.color })),
    codexEntries: entries.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      seriesId: row.seriesId,
      type: row.type,
      category: row.category,
      name: row.name,
      description: row.description,
      research: row.research,
      links: row.links as { label: string; url: string }[],
      color: row.color,
      thumbnailAssetId: asset(row.thumbnailAssetId),
      aiVisibility: row.aiVisibility,
      trackingEnabled: row.trackingEnabled,
      caseSensitive: row.caseSensitive,
      pluralize: row.pluralize,
      trackIn: row.trackIn,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    codexAliases: aliases.map((row) => ({
      id: row.id,
      entryId: row.entryId,
      value: row.value,
      normalized: row.normalized,
      isExclusion: row.isExclusion,
      createdAt: iso(row.createdAt),
    })),
    codexEntryTags: entryTags.map((row) => ({ entryId: row.entryId, tagId: row.tagId })),
    codexFields: fields.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      seriesId: row.seriesId,
      label: row.label,
      kind: row.kind,
      options: row.options as { id: string; label: string; color: "slate" }[],
      appliesTo: row.appliesTo,
      aiVisible: row.aiVisible,
      rank: row.rank,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    codexFieldValues: fieldValues.map((row) => ({
      entryId: row.entryId,
      fieldId: row.fieldId,
      value: row.value,
      updatedAt: iso(row.updatedAt),
    })),
    codexRelations: relations.map((row) => ({
      id: row.id,
      sourceId: row.sourceId,
      targetId: row.targetId,
      kind: row.kind,
      directional: row.directional,
      family: row.family,
      sourceWord: row.sourceWord,
      targetWord: row.targetWord,
      notes: row.notes,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    sceneReferences: references.map((row) => ({
      sceneId: row.sceneId,
      entryId: row.entryId,
      provenance: row.provenance,
      createdAt: iso(row.createdAt),
    })),
    codexProgressions: keptProgressions.map((row) => ({
      id: row.id,
      entryId: row.entryId,
      anchorSceneId: row.anchorSceneId,
      operation: row.operation,
      fieldId: row.fieldId,
      value: row.value,
      note: row.note,
      sequence: row.sequence,
      aiVisible: row.aiVisible,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    codexEntryRevisions: entryRevisions.map((row) => ({
      id: row.id,
      entryId: row.entryId,
      snapshot: row.snapshot,
      entryVersion: row.entryVersion,
      reason: row.reason,
      label: row.label,
      createdAt: iso(row.createdAt),
    })),
    snippets: snippets.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      seriesId: row.seriesId,
      title: row.title,
      doc: row.doc,
      schemaVersion: row.schemaVersion,
      wordCount: row.wordCount,
      category: row.category,
      starred: row.starred,
      pinned: row.pinned,
      aiVisibility: row.aiVisibility,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    snippetRevisions: snippetRevisions.map((row) => ({
      id: row.id,
      snippetId: row.snippetId,
      title: row.title,
      doc: row.doc,
      schemaVersion: row.schemaVersion,
      bodyVersion: row.bodyVersion,
      wordCount: row.wordCount,
      reason: row.reason,
      label: row.label,
      createdAt: iso(row.createdAt),
    })),
    assets: assets.map((row) => ({
      id: row.id,
      kind: row.kind === "codex_thumbnail" ? ("codex_thumbnail" as const) : ("cover" as const),
      originalName: row.originalName,
      altText: row.altText,
      sha256: row.sha256,
      crop: (row.crop as { x: number; y: number; width: number; height: number } | null) ?? null,
    })),
    libraryAssets: libraryAssets.map((row) => ({
      id: row.id,
      ...ownerOf(row),
      assetId: row.assetId,
      title: row.title,
      caption: row.caption,
      altText: row.altText,
      folder: row.folder,
      tags: row.tags,
      isMap: row.isMap,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    assetLinks: assetLinks.map((row) => ({
      id: row.id,
      libraryAssetId: row.libraryAssetId,
      entryId: row.entryId,
      sceneId: row.sceneId,
      createdAt: iso(row.createdAt),
    })),
    researchDocuments: researchDocuments.map((row) => ({
      id: row.id,
      ...ownerOf(row),
      assetId: row.assetId,
      title: row.title,
      author: row.author,
      publisher: row.publisher,
      year: row.year,
      url: row.url,
      notes: row.notes,
      format: row.format as (typeof RESEARCH_FORMATS)[number],
      aiUse: row.aiUse,
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    researchLinks: researchLinks.map((row) => ({
      id: row.id,
      documentId: row.documentId,
      entryId: row.entryId,
      sceneId: row.sceneId,
      createdAt: iso(row.createdAt),
    })),
    storyCalendars: calendars.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      seriesId: row.seriesId,
      name: row.name,
      months: row.months as Rows["storyCalendars"][number]["months"],
      eras: row.eras as Rows["storyCalendars"][number]["eras"],
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    storyEvents: keptEvents.map((row) => ({
      id: row.id,
      novelId: row.novelId,
      seriesId: row.seriesId,
      calendarId: row.calendarId,
      title: row.title,
      notes: row.notes,
      kind: row.kind,
      start: { year: row.startYear, month: row.startMonth, day: row.startDay },
      end:
        row.endYear === null ? null : { year: row.endYear, month: row.endMonth, day: row.endDay },
      certainty: row.certainty,
      color: color(row.color),
      archivedAt: isoOrNull(row.archivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    storyEventLinks: eventLinks.map((row) => ({ ...linkRow(row), eventId: row.eventId })),
    mapLayers: mapLayers.map((row) => ({
      id: row.id,
      libraryAssetId: row.libraryAssetId,
      name: row.name,
      position: row.position,
      shownByDefault: row.shownByDefault,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    mapFeatures: mapFeatures.map((row) => ({
      id: row.id,
      libraryAssetId: row.libraryAssetId,
      layerId: row.layerId,
      kind: row.kind,
      label: row.label,
      notes: row.notes,
      color: color(row.color),
      points: row.xs.map((x, i) => ({ x, y: row.ys[i] ?? 0 })),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
    mapFeatureLinks: featureLinks.map((row) => ({ ...linkRow(row), featureId: row.featureId })),
    graphPlaces: graphPlaces.map((row) => ({
      novelId: row.novelId,
      entryId: row.entryId,
      x: row.x,
      y: row.y,
    })),
  };
  rows.assets.push(
    ...libraryAssets.map((row) => fileRow({ ...row.asset, kind: "library_image" })),
    ...researchDocuments.map((row) => fileRow({ ...row.asset, kind: "research_source" })),
  );
  return {
    rows,
    omitted: { progressions: progressions.length - keptProgressions.length },
    scope,
  };
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** The bundle as a ZIP file, with its download name. Audited without content. */
export async function exportBundle(
  client: Db,
  actor: Actor,
  target: BundleTarget,
  requestId?: string,
): Promise<{ fileName: string; body: Buffer }> {
  const { rows, omitted, scope } = await collectBundle(client, actor, target);
  const files: ZipInput[] = [];
  const checksums: Record<string, string> = {};
  for (const table of TABLES) {
    const data = JSON.stringify(rows[table]);
    files.push({ name: dataFile(table), data });
    checksums[dataFile(table)] = sha256(data);
  }
  const workspaceId = scope.workspaceId;
  const storage = await client.asset.findMany({
    where: { id: { in: rows.assets.map((row) => row.id) } },
    select: { id: true, storageKey: true, kind: true },
  });
  const missing: string[] = [];
  for (const row of storage) {
    const original =
      row.kind === "research_source"
        ? await readSource(workspaceId, row.storageKey)
        : await readVariant(workspaceId, row.storageKey, "original");
    if (!original) {
      missing.push(row.id);
      continue;
    }
    files.push({ name: assetFile(row.id), data: original, compress: false });
    checksums[assetFile(row.id)] = sha256(original);
  }
  if (missing.length > 0) {
    // A picture whose file is gone is left out rather than failing the whole export.
    const gone = new Set(missing);
    rows.assets = rows.assets.filter((row) => !gone.has(row.id));
    const clear = (id: string | null) => (id && gone.has(id) ? null : id);
    for (const row of rows.series) row.coverAssetId = clear(row.coverAssetId);
    for (const row of rows.novels) row.coverAssetId = clear(row.coverAssetId);
    for (const row of rows.codexEntries) row.thumbnailAssetId = clear(row.thumbnailAssetId);
    // An image or document whose file is gone is left out, with its links.
    rows.libraryAssets = rows.libraryAssets.filter((row) => !gone.has(row.assetId));
    rows.researchDocuments = rows.researchDocuments.filter((row) => !gone.has(row.assetId));
    const keptImages = new Set(rows.libraryAssets.map((row) => row.id));
    const keptDocuments = new Set(rows.researchDocuments.map((row) => row.id));
    rows.assetLinks = rows.assetLinks.filter((row) => keptImages.has(row.libraryAssetId));
    rows.researchLinks = rows.researchLinks.filter((row) => keptDocuments.has(row.documentId));
    // A map whose picture is gone takes its layers, markers and regions with it.
    rows.mapLayers = rows.mapLayers.filter((row) => keptImages.has(row.libraryAssetId));
    rows.mapFeatures = rows.mapFeatures.filter((row) => keptImages.has(row.libraryAssetId));
    const keptFeatures = new Set(rows.mapFeatures.map((row) => row.id));
    rows.mapFeatureLinks = rows.mapFeatureLinks.filter((row) => keptFeatures.has(row.featureId));
    for (const table of [
      "series",
      "novels",
      "codexEntries",
      "assets",
      "libraryAssets",
      "assetLinks",
      "researchDocuments",
      "researchLinks",
      "mapLayers",
      "mapFeatures",
      "mapFeatureLinks",
    ] as const) {
      const data = JSON.stringify(rows[table]);
      const file = files.find((entry) => entry.name === dataFile(table));
      if (file) file.data = data;
      checksums[dataFile(table)] = sha256(data);
    }
  }
  const counts = Object.fromEntries(TABLES.map((table) => [table, rows[table].length])) as Record<
    (typeof TABLES)[number],
    number
  >;
  const manifest: Manifest = {
    format: BUNDLE_FORMAT,
    formatVersion: BUNDLE_FORMAT_VERSION,
    appVersion: await appVersion(),
    schema: await latestMigration(client),
    createdAt: new Date().toISOString(),
    kind: target.kind,
    title: scope.title,
    counts,
    omitted,
    files: checksums,
  };
  const body = createZip([
    { name: "manifest.json", data: JSON.stringify(manifest, null, 2) },
    ...files,
  ]);
  await recordAudit(client, {
    actorId: actor.userId,
    action: "bundle.export",
    objectType: target.kind,
    objectId: target.id,
    requestId,
    metadata: {
      novels: counts.novels,
      scenes: counts.scenes,
      entries: counts.codexEntries,
      snippets: counts.snippets,
      pictures: counts.assets - counts.libraryAssets - counts.researchDocuments,
      images: counts.libraryAssets,
      research: counts.researchDocuments,
      calendars: counts.storyCalendars,
      events: counts.storyEvents,
      mapFeatures: counts.mapFeatures,
      omittedProgressions: omitted.progressions,
      missingPictures: missing.length,
      bytes: body.length,
    },
  });
  return { fileName: exportFileName(scope.title, "poiesis.zip"), body };
}
