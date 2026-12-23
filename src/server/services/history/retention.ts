import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import { can, assertCan, type Actor } from "@/server/permissions/index.ts";
import { conflict } from "@/server/services/library/common.ts";
import {
  RETENTION_KEEP_NEWEST,
  type PruneRequest,
  type RetentionDays,
  type RetentionDto,
  type RetentionPreviewDto,
  type RetentionUpdate,
  type RevisionCounts,
} from "@/shared/schemas/history.ts";

// Revision retention (RVN-004, ADR-111). By default every revision is kept. When the owner
// opts in, automatic ("periodic") revisions older than 30, 90 or 365 days are removed, except
// the newest 20 revisions of each scene, Codex entry and snippet. Checkpoints, revisions with
// a label and every safety revision (before a restore, split, deletion or AI text; imported;
// unreadable copies) are never removed. The same query serves the preview and the removal.

const DAY_MS = 24 * 60 * 60 * 1000;
/** Removal works in batches so a large backlog never holds a long transaction. */
const BATCH = 2000;

const TABLES = [
  { kind: "scenes", table: "SceneRevision", item: "sceneId" },
  { kind: "entries", table: "CodexEntryRevision", item: "entryId" },
  { kind: "snippets", table: "SnippetRevision", item: "snippetId" },
] as const;

/** Ids of removable revisions in one table (the whole rule lives here). */
function candidates(
  table: (typeof TABLES)[number],
  workspaceId: string,
  cutoff: Date,
  limit: number,
): Prisma.Sql {
  return Prisma.sql`
    SELECT id FROM (
      SELECT id, reason, label, "createdAt",
        row_number() OVER (
          PARTITION BY ${Prisma.raw(`"${table.item}"`)} ORDER BY "createdAt" DESC, id DESC
        ) AS newest
      FROM ${Prisma.raw(`"${table.table}"`)}
      WHERE "workspaceId" = ${workspaceId}::uuid
    ) ranked
    WHERE newest > ${RETENTION_KEEP_NEWEST}
      AND reason = 'periodic'
      AND label = ''
      AND "createdAt" < ${cutoff}
    LIMIT ${limit}`;
}

async function countRemovable(
  client: Db | Tx,
  workspaceId: string,
  days: RetentionDays,
  now: Date,
): Promise<RevisionCounts> {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const counts: RevisionCounts = { scenes: 0, entries: 0, snippets: 0, total: 0 };
  for (const table of TABLES) {
    const rows = await client.$queryRaw<{ count: bigint }[]>`
      SELECT count(*)::bigint AS count FROM (${candidates(table, workspaceId, cutoff, 1_000_000_000)}) c`;
    const count = Number(rows[0]?.count ?? 0);
    counts[table.kind] = count;
    counts.total += count;
  }
  return counts;
}

/** Removes what the rule allows, in batches. Returns what was removed. */
async function removeRevisions(
  client: Db,
  workspaceId: string,
  days: RetentionDays,
  now: Date,
): Promise<RevisionCounts> {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const removed: RevisionCounts = { scenes: 0, entries: 0, snippets: 0, total: 0 };
  for (const table of TABLES) {
    for (;;) {
      const deleted = await client.$executeRaw`
        DELETE FROM ${Prisma.raw(`"${table.table}"`)}
        WHERE id IN (${candidates(table, workspaceId, cutoff, BATCH)})`;
      removed[table.kind] += deleted;
      removed.total += deleted;
      if (deleted < BATCH) break;
    }
  }
  return removed;
}

async function workspaceOf(client: Db, actor: Actor) {
  const workspaceId = actor.workspace?.id;
  if (!workspaceId) throw notFound();
  const workspace = await client.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, version: true, revisionRetentionDays: true },
  });
  if (!workspace) throw notFound();
  assertCan(actor, "workspace.read", { type: "workspace", id: workspace.id });
  return workspace;
}

/** Only the workspace owner changes retention: it removes data across every novel. */
function canChange(actor: Actor): boolean {
  return actor.workspace?.role === "owner";
}

function assertOwner(actor: Actor, workspaceId: string) {
  assertCan(actor, "workspace.update", { type: "workspace", id: workspaceId });
  if (!canChange(actor)) throw notFound();
}

export async function getRetention(client: Db, actor: Actor): Promise<RetentionDto> {
  const workspace = await workspaceOf(client, actor);
  return {
    days: (workspace.revisionRetentionDays as RetentionDays | null) ?? null,
    workspaceVersion: workspace.version,
    canChange:
      canChange(actor) && can(actor, "workspace.update", { type: "workspace", id: workspace.id }),
  };
}

export async function previewRetention(
  client: Db,
  actor: Actor,
  days: RetentionDays,
  now = new Date(),
): Promise<RetentionPreviewDto> {
  const workspace = await workspaceOf(client, actor);
  return { days, removable: await countRemovable(client, workspace.id, days, now) };
}

export async function setRetention(
  client: Db,
  actor: Actor,
  input: RetentionUpdate,
  context: { requestId?: string | undefined } = {},
): Promise<RetentionDto> {
  const workspace = await workspaceOf(client, actor);
  assertOwner(actor, workspace.id);
  const updated = await client.workspace.updateMany({
    where: { id: workspace.id, version: input.expectedVersion },
    data: { revisionRetentionDays: input.days, version: { increment: 1 } },
  });
  if (updated.count === 0) {
    throw conflict(
      "These settings were changed somewhere else. Reload and try again.",
      "stale_version",
    );
  }
  await recordAudit(client, {
    actorId: actor.userId,
    action: "workspace.retention_change",
    objectType: "workspace",
    objectId: workspace.id,
    requestId: context.requestId,
    metadata: { from: workspace.revisionRetentionDays, to: input.days },
  });
  return getRetention(client, actor);
}

/** "Remove now": the owner confirmed a preview; the same rule runs at once. */
export async function pruneNow(
  client: Db,
  actor: Actor,
  input: PruneRequest,
  context: { requestId?: string | undefined; now?: Date } = {},
): Promise<RevisionCounts> {
  const workspace = await workspaceOf(client, actor);
  assertOwner(actor, workspace.id);
  const removed = await removeRevisions(
    client,
    workspace.id,
    input.days,
    context.now ?? new Date(),
  );
  await recordAudit(client, {
    actorId: actor.userId,
    action: "revisions.prune",
    objectType: "workspace",
    objectId: workspace.id,
    requestId: context.requestId,
    metadata: { days: input.days, trigger: "manual", ...removed },
  });
  return removed;
}

/** The daily job: applies each opted-in workspace's own setting; others are untouched. */
export async function applyRetentionPolicies(
  client: Db,
  now = new Date(),
): Promise<RevisionCounts & { workspaces: number }> {
  const workspaces = await client.workspace.findMany({
    where: { revisionRetentionDays: { not: null } },
    select: { id: true, revisionRetentionDays: true },
  });
  const total = { scenes: 0, entries: 0, snippets: 0, total: 0, workspaces: 0 };
  for (const workspace of workspaces) {
    const days = workspace.revisionRetentionDays as RetentionDays;
    const removed = await removeRevisions(client, workspace.id, days, now);
    total.workspaces += 1;
    total.scenes += removed.scenes;
    total.entries += removed.entries;
    total.snippets += removed.snippets;
    total.total += removed.total;
    if (removed.total > 0) {
      await recordAudit(client, {
        actorId: null,
        action: "revisions.prune",
        objectType: "workspace",
        objectId: workspace.id,
        metadata: { days, trigger: "schedule", ...removed },
      });
    }
  }
  return total;
}
