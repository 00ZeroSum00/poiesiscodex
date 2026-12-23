import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { loadNode } from "@/server/services/structure/common.ts";
import {
  SCENE_DETAIL_FIELDS,
  SCENE_STATUS_LABEL,
  SCENE_STATUSES,
  type SceneDetailChangeDto,
  type SceneDetailField,
  type SceneDetailHistoryDto,
  type SceneDetailValue,
  type SceneDetailValues,
  type SceneStatus,
} from "@/shared/schemas/structure.ts";

// Scene details history (ADR-114, PLN-015). Each change to a scene's details is one
// immutable row holding, per changed field, the value before and after. Written in the
// same transaction as the change it records; never edited, never pruned.

export type StoredChanges = Partial<
  Record<SceneDetailField, { from: SceneDetailValue; to: SceneDetailValue }>
>;

/** The scene's detail values as they are now (inside the caller's transaction). */
export async function detailValues(tx: Tx, sceneId: string): Promise<SceneDetailValues> {
  const row = await tx.scene.findUniqueOrThrow({
    where: { id: sceneId },
    select: {
      title: true,
      subtitle: true,
      summary: true,
      status: true,
      povCharacter: true,
      povEntryId: true,
      aiExcluded: true,
      labels: { select: { labelId: true } },
    },
  });
  return {
    title: row.title,
    subtitle: row.subtitle,
    summary: row.summary,
    status: row.status,
    povCharacter: row.povCharacter,
    povEntryId: row.povEntryId,
    aiExcluded: row.aiExcluded,
    labelIds: row.labels.map((link) => link.labelId).sort(),
  };
}

function same(a: SceneDetailValue, b: SceneDetailValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
  return a === b;
}

/** Records what changed between two snapshots; nothing when nothing did. */
export async function recordDetailChange(
  tx: Tx,
  actor: Actor,
  scene: { id: string; novelId: string; workspaceId: string },
  before: SceneDetailValues,
  after: SceneDetailValues,
  sceneVersion: number,
  restoredFromId: string | null = null,
): Promise<boolean> {
  const changes: StoredChanges = {};
  for (const field of SCENE_DETAIL_FIELDS) {
    if (!same(before[field], after[field])) {
      changes[field] = { from: before[field], to: after[field] };
    }
  }
  if (Object.keys(changes).length === 0) return false;
  await tx.sceneDetailChange.create({
    data: {
      id: newId(),
      workspaceId: scene.workspaceId,
      novelId: scene.novelId,
      sceneId: scene.id,
      changes: changes,
      sceneVersion,
      reason: restoredFromId ? "restored" : "changed",
      restoredFromId,
      createdById: actor.userId,
    },
  });
  return true;
}

export function readStoredChanges(value: Prisma.JsonValue): StoredChanges {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: StoredChanges = {};
  for (const field of SCENE_DETAIL_FIELDS) {
    const item = (value as Record<string, unknown>)[field];
    if (item && typeof item === "object" && "from" in item && "to" in item) {
      out[field] = item as { from: SceneDetailValue; to: SceneDetailValue };
    }
  }
  return out;
}

interface Names {
  labels: Map<string, string>;
  entries: Map<string, string>;
}

function readable(field: SceneDetailField, value: SceneDetailValue, names: Names): string {
  if (value === null) return "";
  if (field === "labelIds" && Array.isArray(value)) {
    return value.map((id) => names.labels.get(id) ?? "(removed label)").join(", ");
  }
  if (field === "povEntryId" && typeof value === "string") {
    return names.entries.get(value) ?? "(removed entry)";
  }
  if (field === "status" && typeof value === "string") {
    return (SCENE_STATUSES as readonly string[]).includes(value)
      ? SCENE_STATUS_LABEL[value as SceneStatus]
      : value;
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return Array.isArray(value) ? value.join(", ") : value;
}

export async function listDetailChanges(
  client: Db,
  actor: Actor,
  sceneId: string,
): Promise<SceneDetailHistoryDto> {
  const scene = await loadNode(client, actor, "scene", sceneId, "library.read");
  const [row, changes] = await Promise.all([
    client.scene.findUniqueOrThrow({ where: { id: scene.id }, select: { createdAt: true } }),
    client.sceneDetailChange.findMany({
      where: { sceneId: scene.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 200,
    }),
  ]);
  const parsed = changes.map((change) => ({ change, items: readStoredChanges(change.changes) }));
  const labelIds = new Set<string>();
  const entryIds = new Set<string>();
  for (const { items } of parsed) {
    for (const side of [items.labelIds?.from, items.labelIds?.to]) {
      if (Array.isArray(side)) for (const id of side) labelIds.add(id);
    }
    for (const side of [items.povEntryId?.from, items.povEntryId?.to]) {
      if (typeof side === "string") entryIds.add(side);
    }
  }
  const [labels, entries] = await Promise.all([
    labelIds.size
      ? client.sceneLabel.findMany({
          where: { id: { in: [...labelIds] }, novelId: scene.novelId },
          select: { id: true, name: true },
        })
      : [],
    entryIds.size
      ? client.codexEntry.findMany({
          where: { id: { in: [...entryIds] }, workspaceId: scene.workspaceId },
          select: { id: true, name: true },
        })
      : [],
  ]);
  const names: Names = {
    labels: new Map(labels.map((label) => [label.id, label.name])),
    entries: new Map(entries.map((entry) => [entry.id, entry.name])),
  };
  return {
    createdAt: row.createdAt.toISOString(),
    changes: parsed.map(({ change, items }): SceneDetailChangeDto => ({
      id: change.id,
      reason: change.reason,
      restoredFromId: change.restoredFromId,
      sceneVersion: change.sceneVersion,
      createdAt: change.createdAt.toISOString(),
      changes: SCENE_DETAIL_FIELDS.flatMap((field) => {
        const item = items[field];
        return item
          ? [
              {
                field,
                from: readable(field, item.from, names),
                to: readable(field, item.to, names),
              },
            ]
          : [];
      }),
    })),
  };
}

/** The change row, with permission checked through its scene. */
export async function loadDetailChange(tx: Tx, actor: Actor, changeId: string) {
  const row = await tx.sceneDetailChange.findUnique({ where: { id: changeId } });
  if (!row) throw notFound();
  await loadNode(tx, actor, "scene", row.sceneId, "library.write");
  return row;
}

/**
 * Runs a change that touches the details of several scenes as a side effect (a Codex
 * entry leaving a novel clears point-of-view links) and records it for each of them.
 */
export async function withDetailHistory(
  tx: Tx,
  actor: Actor,
  sceneIds: string[],
  change: () => Promise<unknown>,
): Promise<void> {
  const scenes = await tx.scene.findMany({
    where: { id: { in: sceneIds } },
    select: { id: true, novelId: true, workspaceId: true },
  });
  const before = new Map<string, SceneDetailValues>();
  for (const scene of scenes) before.set(scene.id, await detailValues(tx, scene.id));
  await change();
  for (const scene of scenes) {
    const after = await detailValues(tx, scene.id);
    const { version } = await tx.scene.findUniqueOrThrow({
      where: { id: scene.id },
      select: { version: true },
    });
    const was = before.get(scene.id);
    if (was) await recordDetailChange(tx, actor, scene, was, after, version);
  }
}
