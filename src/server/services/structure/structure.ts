import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit, type AuditAction } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { queueSourceIndex } from "@/server/services/codex/mention-index.ts";
import { assertSceneEntries } from "@/server/services/codex/scene-links.ts";
import {
  detailValues,
  loadDetailChange,
  readStoredChanges,
  recordDetailChange,
} from "@/server/services/structure/detail-history.ts";
import { conflict, iso } from "@/server/services/library/common.ts";
import {
  activeParent,
  assertVisible,
  copyTitle,
  KIND_NAME,
  lockedNode,
  lockStructure,
  novelScope,
  placeRank,
  sentFields,
  siblings,
  type NodeRow,
  type ServiceContext,
} from "@/server/services/structure/common.ts";
import type {
  ActCreate,
  ActDto,
  ActUpdate,
  ArchivedItemDto,
  ChapterCreate,
  ChapterDto,
  ChapterUpdate,
  DuplicateRequest,
  LabelDto,
  MoveRequest,
  MoveResultDto,
  NodeKind,
  SceneCreate,
  SceneDetailField,
  SceneDetailRestore,
  SceneDetailRestoreDto,
  SceneDto,
  SceneStatus,
  SceneUpdate,
  SplitRequest,
  StructureDto,
  StructureLifecycle,
} from "@/shared/schemas/structure.ts";
import { SCENE_DETAIL_FIELDS, SCENE_STATUSES } from "@/shared/schemas/structure.ts";

// Acts, chapters and scenes (PLN-001…004, PLN-010, PLN-013, PLN-016, PLN-020).
// Every change runs in one transaction under the novel's structure lock, checks the
// expected version of the node it changes, and is audited without any of its text.

const SCENE_INCLUDE = {
  labels: { select: { labelId: true, label: { select: { rank: true } } } },
  content: { select: { wordCount: true } },
  references: { select: { entryId: true }, orderBy: { createdAt: "asc" } },
} as const satisfies Prisma.SceneInclude;
type SceneRow = Prisma.SceneGetPayload<{ include: typeof SCENE_INCLUDE }>;
type ChapterRow = Prisma.ChapterGetPayload<object>;
type ActRow = Prisma.ActGetPayload<object>;

function sceneDto(row: SceneRow): SceneDto {
  return {
    id: row.id,
    chapterId: row.chapterId,
    title: row.title,
    subtitle: row.subtitle,
    summary: row.summary,
    status: row.status,
    povCharacter: row.povCharacter,
    povEntryId: row.povEntryId,
    aiExcluded: row.aiExcluded,
    referenceIds: row.references.map((reference) => reference.entryId),
    labelIds: [...row.labels]
      .sort((a, b) => (a.label.rank < b.label.rank ? -1 : a.label.rank > b.label.rank ? 1 : 0))
      .map((link) => link.labelId),
    version: row.version,
    archivedAt: iso(row.archivedAt),
    wordCount: row.content?.wordCount ?? 0,
  };
}

function chapterDto(row: ChapterRow, scenes: SceneDto[]): ChapterDto {
  return {
    id: row.id,
    actId: row.actId,
    title: row.title,
    subtitle: row.subtitle,
    summary: row.summary,
    version: row.version,
    archivedAt: iso(row.archivedAt),
    scenes,
  };
}

function actDto(row: ActRow, chapters: ChapterDto[]): ActDto {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    version: row.version,
    archivedAt: iso(row.archivedAt),
    chapters,
  };
}

async function audit(
  tx: Tx,
  actor: Actor,
  action: AuditAction,
  kind: NodeKind | "novel",
  id: string,
  context: ServiceContext,
  metadata: Record<string, string | number | boolean | null> = {},
): Promise<void> {
  await recordAudit(tx, {
    actorId: actor.userId,
    action,
    objectType: kind,
    objectId: id,
    requestId: context.requestId,
    metadata,
  });
}

// ----- Read -----------------------------------------------------------------------------

async function readStructure(client: Db | Tx, novelId: string): Promise<StructureDto> {
  const [acts, chapters, scenes, labels] = await Promise.all([
    client.act.findMany({ where: { novelId, archivedAt: null }, orderBy: { rank: "asc" } }),
    client.chapter.findMany({
      where: { novelId, archivedAt: null, act: { archivedAt: null } },
      orderBy: { rank: "asc" },
    }),
    client.scene.findMany({
      where: {
        novelId,
        archivedAt: null,
        chapter: { archivedAt: null, act: { archivedAt: null } },
      },
      include: SCENE_INCLUDE,
      orderBy: { rank: "asc" },
    }),
    client.sceneLabel.findMany({ where: { novelId }, orderBy: { rank: "asc" } }),
  ]);
  const scenesByChapter = new Map<string, SceneDto[]>();
  for (const scene of scenes) {
    const list = scenesByChapter.get(scene.chapterId) ?? [];
    list.push(sceneDto(scene));
    scenesByChapter.set(scene.chapterId, list);
  }
  const chaptersByAct = new Map<string, ChapterDto[]>();
  for (const chapter of chapters) {
    const list = chaptersByAct.get(chapter.actId) ?? [];
    list.push(chapterDto(chapter, scenesByChapter.get(chapter.id) ?? []));
    chaptersByAct.set(chapter.actId, list);
  }
  return {
    novelId,
    acts: acts.map((act) => actDto(act, chaptersByAct.get(act.id) ?? [])),
    labels: labels.map((label): LabelDto => ({
      id: label.id,
      name: label.name,
      color: label.color,
      version: label.version,
    })),
  };
}

/** The novel's active structure in story order (PLN-019: one source for every view). */
export async function getStructure(
  client: Db | Tx,
  actor: Actor,
  novelId: string,
): Promise<StructureDto> {
  await novelScope(client, actor, novelId, "library.read");
  return readStructure(client, novelId);
}

/**
 * Every archived node, newest first. `parent.archived` marks nodes inside something that
 * is itself archived: restoring those needs a destination (ADR-043).
 */
export async function listArchived(
  client: Db | Tx,
  actor: Actor,
  novelId: string,
): Promise<ArchivedItemDto[]> {
  await novelScope(client, actor, novelId, "library.read");
  const [acts, chapters, scenes] = await Promise.all([
    client.act.findMany({
      where: { novelId, archivedAt: { not: null } },
      include: {
        _count: { select: { chapters: true } },
        chapters: { select: { _count: { select: { scenes: true } } } },
      },
    }),
    client.chapter.findMany({
      where: { novelId, archivedAt: { not: null } },
      include: {
        act: { select: { id: true, title: true, archivedAt: true } },
        _count: { select: { scenes: true } },
      },
    }),
    client.scene.findMany({
      where: { novelId, archivedAt: { not: null } },
      include: {
        chapter: {
          select: {
            id: true,
            title: true,
            archivedAt: true,
            act: { select: { archivedAt: true } },
          },
        },
      },
    }),
  ]);
  const items: ArchivedItemDto[] = [
    ...acts.map((act): ArchivedItemDto => ({
      kind: "act",
      id: act.id,
      title: act.title,
      summary: act.summary,
      archivedAt: (act.archivedAt ?? new Date(0)).toISOString(),
      version: act.version,
      parent: null,
      contains: {
        chapters: act._count.chapters,
        scenes: act.chapters.reduce((sum, chapter) => sum + chapter._count.scenes, 0),
      },
    })),
    ...chapters.map((chapter): ArchivedItemDto => ({
      kind: "chapter",
      id: chapter.id,
      title: chapter.title,
      summary: chapter.summary,
      archivedAt: (chapter.archivedAt ?? new Date(0)).toISOString(),
      version: chapter.version,
      parent: {
        kind: "act",
        id: chapter.act.id,
        title: chapter.act.title,
        archived: chapter.act.archivedAt !== null,
      },
      contains: { chapters: 0, scenes: chapter._count.scenes },
    })),
    ...scenes.map((scene): ArchivedItemDto => ({
      kind: "scene",
      id: scene.id,
      title: scene.title,
      summary: scene.summary,
      archivedAt: (scene.archivedAt ?? new Date(0)).toISOString(),
      version: scene.version,
      parent: {
        kind: "chapter",
        id: scene.chapter.id,
        title: scene.chapter.title,
        archived: scene.chapter.archivedAt !== null || scene.chapter.act.archivedAt !== null,
      },
      contains: { chapters: 0, scenes: 0 },
    })),
  ];
  return items.sort((a, b) =>
    a.archivedAt < b.archivedAt ? 1 : a.archivedAt > b.archivedAt ? -1 : 0,
  );
}

async function loadScene(client: Db | Tx, id: string): Promise<SceneDto> {
  const row = await client.scene.findUniqueOrThrow({ where: { id }, include: SCENE_INCLUDE });
  return sceneDto(row);
}

// ----- Create ---------------------------------------------------------------------------

export async function createAct(
  client: Db,
  actor: Actor,
  novelId: string,
  input: ActCreate,
  context: ServiceContext = {},
): Promise<ActDto> {
  const id = newId();
  const row = await client.$transaction(async (tx) => {
    const novel = await novelScope(tx, actor, novelId, "library.write");
    await lockStructure(tx, novel.id);
    const created = await tx.act.create({
      data: {
        id,
        workspaceId: novel.workspaceId,
        novelId: novel.id,
        rank: await placeRank(tx, "act", novel.id, null, input.afterId),
        title: input.title ?? "",
        summary: input.summary ?? "",
      },
    });
    await audit(tx, actor, "structure.create", "act", id, context, { novelId: novel.id });
    return created;
  });
  return actDto(row, []);
}

export async function createChapter(
  client: Db,
  actor: Actor,
  actId: string,
  input: ChapterCreate,
  context: ServiceContext = {},
): Promise<ChapterDto> {
  const id = newId();
  const row = await client.$transaction(async (tx) => {
    const act = await lockedNode(tx, actor, "act", actId, null);
    assertVisible("act", act);
    const created = await tx.chapter.create({
      data: {
        id,
        workspaceId: act.workspaceId,
        novelId: act.novelId,
        actId: act.id,
        rank: await placeRank(tx, "chapter", act.id, null, input.afterId),
        title: input.title ?? "",
        subtitle: input.subtitle ?? "",
        summary: input.summary ?? "",
      },
    });
    await audit(tx, actor, "structure.create", "chapter", id, context, { novelId: act.novelId });
    return created;
  });
  return chapterDto(row, []);
}

async function assertLabelsInNovel(tx: Tx, novelId: string, labelIds: string[]): Promise<void> {
  if (labelIds.length === 0) return;
  const count = await tx.sceneLabel.count({ where: { novelId, id: { in: labelIds } } });
  if (count !== labelIds.length) {
    throw conflict("A label was removed. Reload and choose again.", "label_missing");
  }
}

export async function createScene(
  client: Db,
  actor: Actor,
  chapterId: string,
  input: SceneCreate,
  context: ServiceContext = {},
): Promise<SceneDto> {
  const id = newId();
  await client.$transaction(async (tx) => {
    const chapter = await lockedNode(tx, actor, "chapter", chapterId, null);
    assertVisible("chapter", chapter);
    const labelIds = input.labelIds ?? [];
    await assertLabelsInNovel(tx, chapter.novelId, labelIds);
    await tx.scene.create({
      data: {
        id,
        workspaceId: chapter.workspaceId,
        novelId: chapter.novelId,
        chapterId: chapter.id,
        rank: await placeRank(tx, "scene", chapter.id, null, input.afterId),
        title: input.title ?? "",
        subtitle: input.subtitle ?? "",
        summary: input.summary ?? "",
        status: input.status ?? "planned",
        povCharacter: input.povCharacter ?? "",
        aiExcluded: input.aiExcluded ?? false,
        labels: { create: labelIds.map((labelId) => ({ labelId })) },
      },
    });
    if (input.summary?.trim()) {
      await queueSourceIndex(
        tx,
        "summary",
        id,
        chapter.workspaceId,
        { novelId: chapter.novelId, seriesId: null },
        1,
      );
    }
    await audit(tx, actor, "structure.create", "scene", id, context, { novelId: chapter.novelId });
  });
  return loadScene(client, id);
}

// ----- Update ---------------------------------------------------------------------------

function changedFields(input: object): string {
  return Object.keys(input)
    .filter((key) => key !== "expectedVersion")
    .sort()
    .join(",");
}

export async function updateAct(
  client: Db,
  actor: Actor,
  id: string,
  input: ActUpdate,
  context: ServiceContext = {},
): Promise<ActDto> {
  const { expectedVersion, ...fields } = input;
  const row = await client.$transaction(async (tx) => {
    await lockedNode(tx, actor, "act", id, expectedVersion);
    const updated = await tx.act.update({
      where: { id },
      data: { ...sentFields(fields), version: { increment: 1 } },
    });
    await audit(tx, actor, "structure.update", "act", id, context, {
      fields: changedFields(input),
    });
    return updated;
  });
  const structure = await readStructure(client, row.novelId);
  return structure.acts.find((act) => act.id === id) ?? actDto(row, []);
}

export async function updateChapter(
  client: Db,
  actor: Actor,
  id: string,
  input: ChapterUpdate,
  context: ServiceContext = {},
): Promise<ChapterDto> {
  const { expectedVersion, ...fields } = input;
  const row = await client.$transaction(async (tx) => {
    await lockedNode(tx, actor, "chapter", id, expectedVersion);
    const updated = await tx.chapter.update({
      where: { id },
      data: { ...sentFields(fields), version: { increment: 1 } },
    });
    await audit(tx, actor, "structure.update", "chapter", id, context, {
      fields: changedFields(input),
    });
    return updated;
  });
  const scenes = await client.scene.findMany({
    where: { chapterId: id, archivedAt: null },
    include: SCENE_INCLUDE,
    orderBy: { rank: "asc" },
  });
  return chapterDto(row, scenes.map(sceneDto));
}

export async function updateScene(
  client: Db,
  actor: Actor,
  id: string,
  input: SceneUpdate,
  context: ServiceContext = {},
): Promise<SceneDto> {
  await client.$transaction(async (tx) => {
    await applySceneUpdate(tx, actor, id, input, context, null);
  });
  return loadScene(client, id);
}

/** The scene update itself, recorded in the details history (ADR-114). */
async function applySceneUpdate(
  tx: Tx,
  actor: Actor,
  id: string,
  input: SceneUpdate,
  context: ServiceContext,
  restoredFromId: string | null,
): Promise<void> {
  const { expectedVersion, labelIds, referenceIds, povEntryId, ...fields } = input;
  const scene = await lockedNode(tx, actor, "scene", id, expectedVersion);
  const before = await detailValues(tx, id);
  if (referenceIds !== undefined || povEntryId !== undefined) {
    await assertSceneEntries(tx, scene.novelId, referenceIds ?? [], povEntryId ?? null);
  }
  if (referenceIds !== undefined) {
    await tx.sceneReference.deleteMany({ where: { sceneId: id } });
    if (referenceIds.length > 0) {
      await tx.sceneReference.createMany({
        data: referenceIds.map((entryId) => ({
          sceneId: id,
          entryId,
          novelId: scene.novelId,
          workspaceId: scene.workspaceId,
          provenance: "manual" as const,
          createdById: actor.userId,
        })),
      });
    }
  }
  if (labelIds) {
    await assertLabelsInNovel(tx, scene.novelId, labelIds);
    await tx.sceneLabelLink.deleteMany({ where: { sceneId: id } });
    if (labelIds.length > 0) {
      await tx.sceneLabelLink.createMany({
        data: labelIds.map((labelId) => ({ sceneId: id, labelId, novelId: scene.novelId })),
      });
    }
  }
  const updated = await tx.scene.update({
    where: { id },
    data: {
      ...sentFields(fields),
      ...(povEntryId !== undefined ? { povEntryId } : {}),
      version: { increment: 1 },
    },
    select: { version: true },
  });
  await recordDetailChange(
    tx,
    actor,
    { id, novelId: scene.novelId, workspaceId: scene.workspaceId },
    before,
    await detailValues(tx, id),
    updated.version,
    restoredFromId,
  );
  // The summary is a mention source; its version is the scene's (ADR-061).
  await queueSourceIndex(
    tx,
    "summary",
    id,
    scene.workspaceId,
    { novelId: scene.novelId, seriesId: null },
    updated.version,
  );
  await audit(
    tx,
    actor,
    restoredFromId ? "scene.details_restore" : "structure.update",
    "scene",
    id,
    context,
    { fields: changedFields(input) },
  );
}

/**
 * Undo one recorded change: its fields go back to their values before it, as a new,
 * recorded, version-checked change (ADR-114). A label or entry that no longer exists is
 * left as it is and reported.
 */
export async function restoreDetailChange(
  client: Db,
  actor: Actor,
  changeId: string,
  input: SceneDetailRestore,
  context: ServiceContext = {},
): Promise<SceneDetailRestoreDto> {
  const result = await client.$transaction(async (tx) => {
    const change = await loadDetailChange(tx, actor, changeId);
    const items = readStoredChanges(change.changes);
    const patch: SceneUpdate = { expectedVersion: input.expectedVersion };
    const skipped: SceneDetailField[] = [];
    for (const field of SCENE_DETAIL_FIELDS) {
      const item = items[field];
      if (!item) continue;
      const value = item.from;
      if (field === "labelIds") {
        const wanted = Array.isArray(value) ? value : [];
        const found = await tx.sceneLabel.findMany({
          where: { novelId: change.novelId, id: { in: wanted } },
          select: { id: true },
        });
        if (found.length !== wanted.length) skipped.push(field);
        else patch.labelIds = wanted;
      } else if (field === "povEntryId") {
        if (value === null) patch.povEntryId = null;
        else if (typeof value === "string") {
          try {
            await assertSceneEntries(tx, change.novelId, [], value);
            patch.povEntryId = value;
          } catch {
            skipped.push(field);
          }
        }
      } else if (field === "aiExcluded") {
        if (typeof value === "boolean") patch.aiExcluded = value;
      } else if (field === "status") {
        if (typeof value === "string" && (SCENE_STATUSES as readonly string[]).includes(value)) {
          patch.status = value as SceneStatus;
        }
      } else if (typeof value === "string") {
        patch[field] = value;
      }
    }
    await applySceneUpdate(tx, actor, change.sceneId, patch, context, change.id);
    return { sceneId: change.sceneId, skipped };
  });
  return { scene: await loadScene(client, result.sceneId), skipped: result.skipped };
}

// ----- Move -----------------------------------------------------------------------------

export async function moveNode(
  client: Db,
  actor: Actor,
  kind: NodeKind,
  id: string,
  input: MoveRequest,
  context: ServiceContext = {},
): Promise<MoveResultDto> {
  return client.$transaction(async (tx) => {
    const node = await lockedNode(tx, actor, kind, id, input.expectedVersion);
    assertVisible(kind, node);
    let parentId = node.parentId;
    if (kind !== "act") {
      parentId = input.parentId ?? node.parentId;
      if (parentId !== node.parentId) await activeParent(tx, kind, node.novelId, parentId);
    } else if (input.parentId && input.parentId !== node.novelId) {
      throw new ApiError("invalid_request", "Acts stay in their novel.");
    }
    const rank = await placeRank(tx, kind, parentId, id, input.afterId);
    const data = { rank, version: { increment: 1 } };
    let version: number;
    if (kind === "act") {
      version = (await tx.act.update({ where: { id }, data, select: { version: true } })).version;
    } else if (kind === "chapter") {
      version = (
        await tx.chapter.update({
          where: { id },
          data: { ...data, actId: parentId },
          select: { version: true },
        })
      ).version;
    } else {
      version = (
        await tx.scene.update({
          where: { id },
          data: { ...data, chapterId: parentId },
          select: { version: true },
        })
      ).version;
    }
    await audit(tx, actor, "structure.move", kind, id, context, {
      novelId: node.novelId,
      parentChanged: parentId !== node.parentId,
    });
    return { id, parentId, version };
  });
}

// ----- Archive and restore (ADR-043) ----------------------------------------------------

export async function changeLifecycle(
  client: Db,
  actor: Actor,
  kind: NodeKind,
  id: string,
  input: StructureLifecycle,
  context: ServiceContext = {},
): Promise<StructureDto> {
  const now = context.now ?? new Date();
  const novelId = await client.$transaction(async (tx) => {
    const node = await lockedNode(tx, actor, kind, id, input.expectedVersion);
    if (input.action === "archive") {
      if (input.destinationId) {
        throw new ApiError("invalid_request", "A destination is only used when restoring.");
      }
      assertVisible(kind, node);
      await setArchived(tx, kind, id, now, null);
      await audit(tx, actor, "structure.archive", kind, id, context, { novelId: node.novelId });
      return node.novelId;
    }
    if (!node.archivedAt) {
      throw conflict(`This ${KIND_NAME[kind]} is not archived.`, "not_archived");
    }
    let destination: string | null = null;
    if (kind !== "act" && node.archivedAncestor) {
      if (!input.destinationId) {
        throw conflict(
          `The ${node.archivedAncestor.kind} this ${KIND_NAME[kind]} belongs to is archived. Restore that, or choose where to put it.`,
          "parent_archived",
          { parentKind: node.archivedAncestor.kind, parentId: node.archivedAncestor.id },
        );
      }
      destination = input.destinationId;
    } else if (input.destinationId && input.destinationId !== node.parentId) {
      destination = input.destinationId;
    }
    if (destination) {
      if (kind === "act") throw new ApiError("invalid_request", "Acts are restored in place.");
      await activeParent(tx, kind, node.novelId, destination);
    }
    const rank = destination ? await placeRank(tx, kind, destination, id, undefined) : null;
    await setArchived(
      tx,
      kind,
      id,
      null,
      destination && rank ? { parentId: destination, rank } : null,
    );
    await audit(tx, actor, "structure.unarchive", kind, id, context, {
      novelId: node.novelId,
      relocated: destination !== null,
    });
    return node.novelId;
  });
  return readStructure(client, novelId);
}

async function setArchived(
  tx: Tx,
  kind: NodeKind,
  id: string,
  archivedAt: Date | null,
  relocate: { parentId: string; rank: string } | null,
): Promise<void> {
  const data = { archivedAt, version: { increment: 1 } };
  if (kind === "act") await tx.act.update({ where: { id }, data });
  else if (kind === "chapter") {
    await tx.chapter.update({
      where: { id },
      data: relocate ? { ...data, actId: relocate.parentId, rank: relocate.rank } : data,
    });
  } else {
    await tx.scene.update({
      where: { id },
      data: relocate ? { ...data, chapterId: relocate.parentId, rank: relocate.rank } : data,
    });
  }
}

// ----- Duplicate ------------------------------------------------------------------------

interface SceneCopy {
  id: string;
  chapterId: string;
  rank: string;
  source: SceneRow;
}

async function copyScenes(tx: Tx, node: NodeRow, copies: SceneCopy[]): Promise<void> {
  if (copies.length === 0) return;
  await tx.scene.createMany({
    data: copies.map(({ id, chapterId, rank, source }) => ({
      id,
      workspaceId: node.workspaceId,
      novelId: node.novelId,
      chapterId,
      rank,
      title: source.title,
      subtitle: source.subtitle,
      summary: source.summary,
      status: source.status,
      povCharacter: source.povCharacter,
      povEntryId: source.povEntryId,
      aiExcluded: source.aiExcluded,
    })),
  });
  const references = copies.flatMap(({ id, source }) =>
    source.references.map((reference) => ({
      sceneId: id,
      entryId: reference.entryId,
      novelId: node.novelId,
      workspaceId: node.workspaceId,
    })),
  );
  if (references.length > 0) await tx.sceneReference.createMany({ data: references });
  const links = copies.flatMap(({ id, source }) =>
    source.labels.map((link) => ({ sceneId: id, labelId: link.labelId, novelId: node.novelId })),
  );
  if (links.length > 0) await tx.sceneLabelLink.createMany({ data: links });
  // Prose comes along as a fresh first version (revisions stay with the original).
  const contents = await tx.sceneContent.findMany({
    where: { sceneId: { in: copies.map((copy) => copy.source.id) } },
  });
  const bySource = new Map(contents.map((content) => [content.sceneId, content]));
  const contentCopies = copies.flatMap(({ id, source }) => {
    const content = bySource.get(source.id);
    return content
      ? [
          {
            sceneId: id,
            workspaceId: node.workspaceId,
            novelId: node.novelId,
            doc: content.doc as Prisma.InputJsonValue,
            schemaVersion: content.schemaVersion,
            wordCount: content.wordCount,
            searchText: content.searchText,
          },
        ]
      : [];
  });
  if (contentCopies.length > 0) await tx.sceneContent.createMany({ data: contentCopies });
  const owner = { novelId: node.novelId, seriesId: null };
  for (const { id, source } of copies) {
    if (source.summary.trim())
      await queueSourceIndex(tx, "summary", id, node.workspaceId, owner, 1);
    if (bySource.has(source.id))
      await queueSourceIndex(tx, "scene", id, node.workspaceId, owner, 1);
  }
}

/** Copies a node and its active contents right after the original, with new IDs. */
export async function duplicateNode(
  client: Db,
  actor: Actor,
  kind: NodeKind,
  id: string,
  input: DuplicateRequest,
  context: ServiceContext = {},
): Promise<StructureDto> {
  const copyId = newId();
  const novelId = await client.$transaction(async (tx) => {
    const node = await lockedNode(tx, actor, kind, id, input.expectedVersion);
    assertVisible(kind, node);
    const rank = await placeRank(tx, kind, node.parentId, null, id);
    let scenes: number;
    if (kind === "scene") {
      const source = await tx.scene.findUniqueOrThrow({ where: { id }, include: SCENE_INCLUDE });
      await copyScenes(tx, node, [
        {
          id: copyId,
          chapterId: node.parentId,
          rank,
          source: { ...source, title: copyTitle(source.title) },
        },
      ]);
      scenes = 1;
    } else if (kind === "chapter") {
      const source = await tx.chapter.findUniqueOrThrow({ where: { id } });
      await tx.chapter.create({
        data: {
          id: copyId,
          workspaceId: node.workspaceId,
          novelId: node.novelId,
          actId: node.parentId,
          rank,
          title: copyTitle(source.title),
          subtitle: source.subtitle,
          summary: source.summary,
        },
      });
      const sourceScenes = await tx.scene.findMany({
        where: { chapterId: id, archivedAt: null },
        include: SCENE_INCLUDE,
      });
      await copyScenes(
        tx,
        node,
        sourceScenes.map((scene) => ({
          id: newId(),
          chapterId: copyId,
          rank: scene.rank,
          source: scene,
        })),
      );
      scenes = sourceScenes.length;
    } else {
      const source = await tx.act.findUniqueOrThrow({ where: { id } });
      await tx.act.create({
        data: {
          id: copyId,
          workspaceId: node.workspaceId,
          novelId: node.novelId,
          rank,
          title: copyTitle(source.title),
          summary: source.summary,
        },
      });
      const sourceChapters = await tx.chapter.findMany({ where: { actId: id, archivedAt: null } });
      const chapterCopies = new Map(sourceChapters.map((chapter) => [chapter.id, newId()]));
      if (sourceChapters.length > 0) {
        await tx.chapter.createMany({
          data: sourceChapters.map((chapter) => ({
            id: chapterCopies.get(chapter.id) ?? newId(),
            workspaceId: node.workspaceId,
            novelId: node.novelId,
            actId: copyId,
            rank: chapter.rank,
            title: chapter.title,
            subtitle: chapter.subtitle,
            summary: chapter.summary,
          })),
        });
      }
      const sourceScenes = await tx.scene.findMany({
        where: { chapterId: { in: sourceChapters.map((chapter) => chapter.id) }, archivedAt: null },
        include: SCENE_INCLUDE,
      });
      await copyScenes(
        tx,
        node,
        sourceScenes.map((scene) => ({
          id: newId(),
          chapterId: chapterCopies.get(scene.chapterId) ?? "",
          rank: scene.rank,
          source: scene,
        })),
      );
      scenes = sourceScenes.length;
    }
    await audit(tx, actor, "structure.duplicate", kind, copyId, context, {
      novelId: node.novelId,
      sourceId: id,
      scenes,
    });
    return node.novelId;
  });
  return readStructure(client, novelId);
}

// ----- Split ----------------------------------------------------------------------------

/**
 * Splits a chapter before one of its scenes (or an act before one of its chapters): a new
 * sibling is inserted right after it and receives that child and everything after it,
 * archived children included, so nothing changes order or goes missing.
 */
export async function splitNode(
  client: Db,
  actor: Actor,
  kind: "act" | "chapter",
  id: string,
  input: SplitRequest,
  context: ServiceContext = {},
): Promise<StructureDto> {
  const childKind = kind === "act" ? "chapter" : "scene";
  const newParentId = newId();
  const novelId = await client.$transaction(async (tx) => {
    const node = await lockedNode(tx, actor, kind, id, input.expectedVersion);
    assertVisible(kind, node);
    const children = await siblings(tx, childKind, id);
    const at = children.findIndex((child) => child.id === input.atId);
    if (at === -1) {
      throw conflict(
        "The structure changed. Reload and choose where to split again.",
        "stale_position",
      );
    }
    const visibleBefore =
      childKind === "scene"
        ? await tx.scene.count({
            where: { chapterId: id, archivedAt: null, rank: { lt: children[at]?.rank ?? "" } },
          })
        : await tx.chapter.count({
            where: { actId: id, archivedAt: null, rank: { lt: children[at]?.rank ?? "" } },
          });
    if (visibleBefore === 0) {
      throw new ApiError(
        "invalid_request",
        `Choose a ${childKind} after the first one; splitting there would leave this ${KIND_NAME[kind]} empty.`,
      );
    }
    const atRank = children[at]?.rank ?? "";
    const rank = await placeRank(tx, kind, node.parentId, null, id);
    const title = input.title ?? "";
    if (kind === "chapter") {
      const source = await tx.chapter.findUniqueOrThrow({ where: { id } });
      await tx.chapter.create({
        data: {
          id: newParentId,
          workspaceId: node.workspaceId,
          novelId: node.novelId,
          actId: source.actId,
          rank,
          title,
        },
      });
      await tx.scene.updateMany({
        where: { chapterId: id, rank: { gte: atRank } },
        data: { chapterId: newParentId, version: { increment: 1 } },
      });
      await tx.chapter.update({ where: { id }, data: { version: { increment: 1 } } });
    } else {
      await tx.act.create({
        data: {
          id: newParentId,
          workspaceId: node.workspaceId,
          novelId: node.novelId,
          rank,
          title,
        },
      });
      await tx.chapter.updateMany({
        where: { actId: id, rank: { gte: atRank } },
        data: { actId: newParentId, version: { increment: 1 } },
      });
      await tx.act.update({ where: { id }, data: { version: { increment: 1 } } });
    }
    await audit(tx, actor, "structure.split", kind, id, context, {
      novelId: node.novelId,
      newId: newParentId,
      moved: children.length - at,
    });
    return node.novelId;
  });
  return readStructure(client, novelId);
}
