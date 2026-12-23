import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { versionConflict } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { libraryAssetForPurge } from "@/server/services/assets/library.ts";
import { researchForPurge } from "@/server/services/research/library.ts";
import { eventForPurge } from "@/server/services/chronology/events.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import { formatBytes } from "@/shared/text/bytes.ts";
import { ownerAccess } from "@/server/services/codex/common.ts";
import { ownerOf, snapshotEntry } from "@/server/services/codex/entries.ts";
import { conflict } from "@/server/services/library/common.ts";
import {
  loadNode,
  lockStructure,
  type ServiceContext,
} from "@/server/services/structure/common.ts";
import { withDetailHistory } from "@/server/services/structure/detail-history.ts";
import type {
  PurgeKind,
  PurgeLine,
  PurgePreviewDto,
  PurgeRequest,
  PurgeResultDto,
  PurgeTarget,
} from "@/shared/schemas/purge.ts";

// Permanent deletion of parts (ADR-115, FND-020). Only from the archive (acts, chapters,
// scenes) or the trash (entries, snippets), owner only, after a preview, with the version
// the preview showed. One transaction; audited with counts only.

type NodeKind = "act" | "chapter" | "scene";
const isNode = (kind: PurgeKind): kind is NodeKind =>
  kind === "act" || kind === "chapter" || kind === "scene";

interface Plan {
  name: string;
  version: number;
  novelId: string | null;
  goes: PurgeLine[];
  clears: PurgeLine[];
  blocked: { entry: string; scene: string }[];
  apply: () => Promise<void>;
}

const line = (key: string, label: string, count: number): PurgeLine[] =>
  count > 0 ? [{ key, label, count }] : [];

// ----- Acts, chapters and scenes --------------------------------------------------------

async function nodePlan(tx: Tx, actor: Actor, kind: NodeKind, id: string): Promise<Plan> {
  const node = await loadNode(tx, actor, kind, id, "library.purge");
  if (!node.archivedAt) {
    throw conflict(`Archive the ${kind} before deleting it permanently.`, "not_archived");
  }
  const novelId = node.novelId;
  const chapterIds =
    kind === "act"
      ? (await tx.chapter.findMany({ where: { actId: id }, select: { id: true } })).map((c) => c.id)
      : kind === "chapter"
        ? [id]
        : [];
  const sceneIds =
    kind === "scene"
      ? [id]
      : (
          await tx.scene.findMany({
            where: { chapterId: { in: chapterIds } },
            select: { id: true },
          })
        ).map((s) => s.id);
  const scenes = { id: { in: sceneIds } };
  const sources = {
    sourceType: { in: ["scene" as const, "summary" as const] },
    sourceId: { in: sceneIds },
  };
  const eventLinks = await tx.storyEventLink.count({ where: { sceneId: { in: sceneIds } } });
  const mapLinks = await tx.mapFeatureLink.count({ where: { sceneId: { in: sceneIds } } });
  const findings = await tx.storyFinding.count({
    where: { OR: [{ sceneId: { in: sceneIds } }, { sourceSceneId: { in: sceneIds } }] },
  });
  const [words, revisions, detailChanges, mentions, references, anchored] = await Promise.all([
    tx.sceneContent.aggregate({ where: { sceneId: { in: sceneIds } }, _sum: { wordCount: true } }),
    tx.sceneRevision.count({ where: { sceneId: { in: sceneIds } } }),
    tx.sceneDetailChange.count({ where: { sceneId: { in: sceneIds } } }),
    tx.mention.count({ where: sources }),
    tx.sceneReference.count({ where: { sceneId: { in: sceneIds } } }),
    tx.codexProgression.findMany({
      where: { anchorSceneId: { in: sceneIds } },
      select: {
        id: true,
        archivedAt: true,
        entry: { select: { name: true } },
        anchor: { select: { title: true } },
      },
    }),
  ]);
  const active = anchored.filter((p) => !p.archivedAt);
  const archivedProgressions = anchored.filter((p) => p.archivedAt).map((p) => p.id);
  return {
    name: node.title || `Untitled ${kind}`,
    version: node.version,
    novelId,
    goes: [
      ...(kind === "act" ? line("chapters", "Chapters", chapterIds.length) : []),
      ...line("scenes", "Scenes", kind === "scene" ? 0 : sceneIds.length),
      ...line("words", "Words of prose", words._sum.wordCount ?? 0),
      ...line("revisions", "Text revisions", revisions),
      ...line("detailChanges", "Details history entries", detailChanges),
      ...line(
        "archivedProgressions",
        "Archived Codex changes placed here",
        archivedProgressions.length,
      ),
      ...line("findings", "Story check findings about it", findings),
    ],
    clears: [
      ...line("references", "Codex references", references),
      ...line("mentions", "Found mentions", mentions),
      ...line("events", "Links from story events", eventLinks),
      ...line("mapFeatures", "Links from map markers and regions", mapLinks),
    ],
    blocked: active.map((p) => ({
      entry: p.entry.name,
      scene: p.anchor.title || "Untitled scene",
    })),
    apply: async () => {
      await tx.codexProgression.deleteMany({ where: { id: { in: archivedProgressions } } });
      await tx.mention.deleteMany({ where: sources });
      await tx.mentionSource.deleteMany({ where: sources });
      await tx.sceneReference.deleteMany({ where: { sceneId: { in: sceneIds } } });
      await tx.sceneDetailChange.deleteMany({ where: { sceneId: { in: sceneIds } } });
      await tx.sceneRevision.deleteMany({ where: { sceneId: { in: sceneIds } } });
      await tx.sceneContent.deleteMany({ where: { sceneId: { in: sceneIds } } });
      await tx.scene.deleteMany({ where: scenes });
      if (kind !== "scene") await tx.chapter.deleteMany({ where: { id: { in: chapterIds } } });
      if (kind === "act") await tx.act.delete({ where: { id } });
    },
  };
}

// ----- Codex entries --------------------------------------------------------------------

async function entryPlan(tx: Tx, actor: Actor, id: string): Promise<Plan> {
  const row = await tx.codexEntry.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      version: true,
      workspaceId: true,
      novelId: true,
      seriesId: true,
      deletedAt: true,
      thumbnailAssetId: true,
    },
  });
  if (!row) throw conflict("This entry is gone.", "gone");
  await ownerAccess(tx, actor, row.workspaceId, ownerOf(row), "library.purge");
  if (!row.deletedAt) {
    throw conflict("Move the entry to the trash before deleting it permanently.", "not_in_trash");
  }
  const refFields = {
    field: { kind: "entry_ref" as const },
    value: { equals: id },
    entryId: { not: id },
  };
  const [revisions, progressions, references, pov, relations, refValues, mentions, candidates] =
    await Promise.all([
      tx.codexEntryRevision.count({ where: { entryId: id } }),
      tx.codexProgression.count({ where: { entryId: id } }),
      tx.sceneReference.count({ where: { entryId: id } }),
      tx.scene.findMany({ where: { povEntryId: id }, select: { id: true } }),
      tx.codexRelation.count({ where: { OR: [{ sourceId: id }, { targetId: id }] } }),
      tx.codexFieldValue.findMany({ where: refFields, select: { entryId: true } }),
      tx.mention.count({ where: { entryId: id } }),
      tx.mention.count({ where: { candidateEntryIds: { has: id } } }),
    ]);
  const own = { sourceType: "entry" as const, sourceId: id };
  const eventLinks = await tx.storyEventLink.count({ where: { entryId: id } });
  const mapLinks = await tx.mapFeatureLink.count({ where: { entryId: id } });
  const findings = await tx.storyFinding.count({ where: { sourceEntryId: id } });
  return {
    name: row.name,
    version: row.version,
    novelId: row.novelId,
    goes: [
      ...line("revisions", "Revisions", revisions),
      ...line("progressions", "Progressions (changes over the story)", progressions),
      ...line("findings", "Story check findings that quote it", findings),
    ],
    clears: [
      ...line("references", "Scene references", references),
      ...line("povScenes", "Scenes with it as point of view (the typed name stays)", pov.length),
      ...line("relations", "Relations", relations),
      ...line("events", "Links from story events", eventLinks),
      ...line("mapFeatures", "Links from map markers and regions", mapLinks),
      ...line("fieldValues", "Fields of other entries that point at it", refValues.length),
      ...line("mentions", "Found mentions", mentions + candidates),
    ],
    blocked: [],
    apply: async () => {
      // Entries whose fields pointed at it keep a revision of how they were.
      for (const entryId of new Set(refValues.map((v) => v.entryId))) {
        await snapshotEntry(
          tx,
          actor,
          entryId,
          "before_destructive",
          "Before an entry was deleted",
        );
      }
      await tx.codexFieldValue.deleteMany({ where: refFields });
      const povIds = pov.map((s) => s.id);
      await withDetailHistory(tx, actor, povIds, () =>
        tx.scene.updateMany({
          where: { id: { in: povIds } },
          data: { povEntryId: null, version: { increment: 1 } },
        }),
      );
      await tx.$executeRaw`
        UPDATE "Mention" SET "candidateEntryIds" = array_remove("candidateEntryIds", ${id}::uuid)
        WHERE ${id}::uuid = ANY("candidateEntryIds")`;
      await tx.mention.deleteMany({ where: own });
      await tx.mentionSource.deleteMany({ where: own });
      // Aliases, tags, fields, relations, references, progressions, revisions and its
      // mentions cascade with the entry.
      await tx.codexEntry.delete({ where: { id } });
      if (row.thumbnailAssetId) await orphanAsset(tx, row.thumbnailAssetId);
    },
  };
}

// ----- Snippets -------------------------------------------------------------------------

async function snippetPlan(tx: Tx, actor: Actor, id: string): Promise<Plan> {
  const row = await tx.snippet.findUnique({
    where: { id },
    select: {
      title: true,
      version: true,
      workspaceId: true,
      novelId: true,
      seriesId: true,
      deletedAt: true,
    },
  });
  if (!row) throw conflict("This musing is gone.", "gone");
  await ownerAccess(tx, actor, row.workspaceId, ownerOf(row), "library.purge");
  if (!row.deletedAt) {
    throw conflict("Move the musing to the trash before deleting it permanently.", "not_in_trash");
  }
  const own = { sourceType: "snippet" as const, sourceId: id };
  const [revisions, mentions] = await Promise.all([
    tx.snippetRevision.count({ where: { snippetId: id } }),
    tx.mention.count({ where: own }),
  ]);
  return {
    name: row.title || "Untitled musing",
    version: row.version,
    novelId: row.novelId,
    goes: line("revisions", "Revisions", revisions),
    clears: line("mentions", "Found mentions", mentions),
    blocked: [],
    apply: async () => {
      await tx.mention.deleteMany({ where: own });
      await tx.mentionSource.deleteMany({ where: own });
      await tx.snippet.delete({ where: { id } });
    },
  };
}

// ----- Library images (ADR-124) ---------------------------------------------------------

async function libraryAssetPlan(tx: Tx, actor: Actor, id: string): Promise<Plan> {
  const row = await libraryAssetForPurge(tx, actor, id).catch(() => {
    throw conflict("This image is gone.", "gone");
  });
  if (!row.deletedAt) {
    throw conflict("Move the image to the trash before deleting it permanently.", "not_in_trash");
  }
  const entries = row.links.filter((link) => link.entryId !== null).length;
  const scenes = row.links.filter((link) => link.sceneId !== null).length;
  // A map's layers and features go with it (ADR-129); their links cascade.
  const [layers, features] = await Promise.all([
    tx.mapLayer.count({ where: { libraryAssetId: id } }),
    tx.mapFeature.count({ where: { libraryAssetId: id } }),
  ]);
  return {
    name: row.title,
    version: row.version,
    novelId: row.novelId,
    goes: [
      ...line("files", `Stored image files (${formatBytes(row.asset.storedBytes)})`, 1),
      ...line("mapLayers", "Map layers", layers),
      ...line("mapFeatures", "Map markers and regions", features),
    ],
    clears: [
      ...line("entry_links", "Shown with Codex entries", entries),
      ...line("scene_links", "Shown with scenes", scenes),
    ],
    blocked: [],
    apply: async () => {
      // Links cascade; the files are removed by the orphan sweep after the commit.
      await tx.libraryAsset.delete({ where: { id } });
      await orphanAsset(tx, row.assetId);
    },
  };
}

// ----- Research documents (ADR-123, ADR-124) ---------------------------------------------

async function researchPlan(tx: Tx, actor: Actor, id: string): Promise<Plan> {
  const row = await researchForPurge(tx, actor, id).catch(() => {
    throw conflict("This document is gone.", "gone");
  });
  if (!row.deletedAt) {
    throw conflict(
      "Move the document to the trash before deleting it permanently.",
      "not_in_trash",
    );
  }
  const entries = row.links.filter((link) => link.entryId !== null).length;
  const scenes = row.links.filter((link) => link.sceneId !== null).length;
  return {
    name: row.title,
    version: row.version,
    novelId: row.novelId,
    goes: [
      ...line("files", `The stored file (${formatBytes(row.asset.storedBytes)})`, 1),
      ...line("extracts", "Searchable text passages", row.passageCount),
    ],
    clears: [
      ...line("entry_links", "Listed with Codex entries", entries),
      ...line("scene_links", "Listed with scenes", scenes),
    ],
    blocked: [],
    apply: async () => {
      // Passages and links cascade; the file is removed by the orphan sweep after the commit.
      await tx.researchDocument.delete({ where: { id } });
      await orphanAsset(tx, row.assetId);
    },
  };
}

// ----- Story events (ADR-128) -----------------------------------------------------------------

async function eventPlan(tx: Tx, actor: Actor, id: string): Promise<Plan> {
  const row = await eventForPurge(tx, actor, id).catch(() => {
    throw conflict("This event is gone.", "gone");
  });
  if (!row.deletedAt) {
    throw conflict("Move the event to the trash before deleting it permanently.", "not_in_trash");
  }
  return {
    name: row.title,
    version: row.version,
    novelId: row.novelId,
    goes: [],
    clears: [
      ...line("entry_links", "Linked Codex entries", row.links.filter((l) => l.entryId).length),
      ...line("scene_links", "Linked scenes", row.links.filter((l) => l.sceneId).length),
    ],
    blocked: [],
    apply: async () => {
      // Links cascade with the event.
      await tx.storyEvent.delete({ where: { id } });
    },
  };
}

async function plan(tx: Tx, actor: Actor, target: PurgeTarget): Promise<Plan> {
  if (isNode(target.kind)) {
    // Structure changes are serialised per novel (ADR-042).
    const first = await loadNode(tx, actor, target.kind, target.id, "library.purge");
    await lockStructure(tx, first.novelId);
    return nodePlan(tx, actor, target.kind, target.id);
  }
  if (target.kind === "library_asset") {
    await tx.$queryRaw`SELECT 1 FROM "LibraryAsset" WHERE id = ${target.id}::uuid FOR UPDATE`;
    return libraryAssetPlan(tx, actor, target.id);
  }
  if (target.kind === "story_event") {
    await tx.$queryRaw`SELECT 1 FROM "StoryEvent" WHERE id = ${target.id}::uuid FOR UPDATE`;
    return eventPlan(tx, actor, target.id);
  }
  if (target.kind === "research_document") {
    await tx.$queryRaw`SELECT 1 FROM "ResearchDocument" WHERE id = ${target.id}::uuid FOR UPDATE`;
    return researchPlan(tx, actor, target.id);
  }
  const table = target.kind === "entry" ? Prisma.raw('"CodexEntry"') : Prisma.raw('"Snippet"');
  await tx.$queryRaw`SELECT 1 FROM ${table} WHERE id = ${target.id}::uuid FOR UPDATE`;
  return target.kind === "entry"
    ? entryPlan(tx, actor, target.id)
    : snippetPlan(tx, actor, target.id);
}

export async function previewPurge(
  client: Db,
  actor: Actor,
  target: PurgeTarget,
): Promise<PurgePreviewDto> {
  return client.$transaction(async (tx) => {
    const found = await plan(tx, actor, target);
    return {
      kind: target.kind,
      id: target.id,
      name: found.name,
      version: found.version,
      goes: found.goes,
      clears: found.clears,
      blocked: found.blocked,
    };
  });
}

export async function purgePart(
  client: Db,
  actor: Actor,
  request: PurgeRequest,
  context: ServiceContext = {},
): Promise<PurgeResultDto> {
  return client.$transaction(async (tx) => {
    const found = await plan(tx, actor, request);
    if (found.version !== request.expectedVersion) throw versionConflict(found.version);
    if (found.blocked.length > 0) {
      throw conflict(
        "Codex changes are placed at a scene being deleted. Move or remove them first.",
        "progressions_anchored",
      );
    }
    await found.apply();
    const metadata: Record<string, number | string | null> = { novelId: found.novelId };
    for (const item of [...found.goes, ...found.clears]) {
      metadata[item.key] = item.count;
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "part.purge",
      objectType: request.kind,
      objectId: request.id,
      requestId: context.requestId,
      metadata,
    });
    return { kind: request.kind, id: request.id, goes: found.goes, clears: found.clears };
  });
}
