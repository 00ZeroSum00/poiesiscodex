import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { conflict } from "@/server/services/library/common.ts";
import { notFound, versionConflict } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  contentDto,
  lockScene,
  novelLanguage,
  snapshot,
  writeContent,
} from "@/server/services/manuscript/content.ts";
import {
  assertVisible,
  loadNode,
  type ServiceContext,
} from "@/server/services/structure/common.ts";
import { readDoc } from "@/shared/editor/schema.ts";
import type {
  CheckpointRequest,
  ContentDto,
  RestoreRequest,
  RevisionDetailDto,
  RevisionDto,
} from "@/shared/schemas/manuscript.ts";

// Revision history (RVN-001…003, RVN-005; ADR-051). Revisions are immutable; restoring
// one writes it as a new current version after keeping the current text as a revision.

const SUMMARY = {
  id: true,
  sceneId: true,
  reason: true,
  label: true,
  contentVersion: true,
  wordCount: true,
  createdAt: true,
} as const;

function revisionDto(row: {
  id: string;
  sceneId: string;
  reason: RevisionDto["reason"];
  label: string;
  contentVersion: number;
  wordCount: number;
  createdAt: Date;
}): RevisionDto {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

export async function listRevisions(
  client: Db,
  actor: Actor,
  sceneId: string,
  query: { before?: string | undefined; limit: number },
): Promise<RevisionDto[]> {
  const scene = await loadNode(client, actor, "scene", sceneId, "library.read");
  const rows = await client.sceneRevision.findMany({
    where: {
      sceneId: scene.id,
      ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit,
    select: SUMMARY,
  });
  return rows.map(revisionDto);
}

async function loadRevision(
  client: Db,
  actor: Actor,
  revisionId: string,
  action: "library.read" | "library.write",
) {
  const row = await client.sceneRevision.findUnique({ where: { id: revisionId } });
  if (!row) throw notFound();
  // Permission and visibility come from the scene the revision belongs to.
  const scene = await loadNode(client, actor, "scene", row.sceneId, action);
  return { row, scene };
}

export async function getRevision(
  client: Db,
  actor: Actor,
  revisionId: string,
): Promise<RevisionDetailDto> {
  const { row } = await loadRevision(client, actor, revisionId, "library.read");
  const read = readDoc(row.doc, row.schemaVersion);
  return {
    ...revisionDto(row),
    readable: read.ok,
    doc: read.ok ? read.doc : null,
    ...(read.ok ? {} : { raw: row.doc }),
  };
}

/** A manual checkpoint, or a snapshot before a destructive edit made in the editor. */
export async function createCheckpoint(
  client: Db,
  actor: Actor,
  sceneId: string,
  input: CheckpointRequest,
  context: ServiceContext = {},
): Promise<RevisionDto> {
  return client.$transaction(async (tx) => {
    const first = await loadNode(tx, actor, "scene", sceneId, "library.write");
    await lockScene(tx, first.id);
    const scene = await loadNode(tx, actor, "scene", sceneId, "library.write");
    const row = await tx.sceneContent.findUnique({ where: { sceneId: scene.id } });
    if (!row || row.version !== input.expectedVersion) throw versionConflict(row?.version ?? 0);
    const reason = input.reason ?? "checkpoint";
    const id = await snapshot(
      tx,
      actor,
      scene,
      row,
      reason,
      input.label ?? "",
      context.now ?? new Date(),
    );
    const created = await tx.sceneRevision.findUniqueOrThrow({
      where: { id: id ?? "" },
      select: SUMMARY,
    });
    if (reason === "checkpoint") {
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "manuscript.checkpoint",
        objectType: "scene",
        objectId: scene.id,
        requestId: context.requestId,
        metadata: { novelId: scene.novelId, version: row.version },
      });
    }
    return revisionDto(created);
  });
}

export async function restoreRevision(
  client: Db,
  actor: Actor,
  revisionId: string,
  input: RestoreRequest,
  context: ServiceContext = {},
): Promise<ContentDto> {
  const now = context.now ?? new Date();
  const { row: revision } = await loadRevision(client, actor, revisionId, "library.write");
  const read = readDoc(revision.doc, revision.schemaVersion);
  if (!read.ok) {
    throw conflict(
      "This revision cannot be read by this version of PoiesisCodex, so it cannot be restored. You can still download it.",
      "revision_unreadable",
    );
  }
  const saved = await client.$transaction(async (tx) => {
    await lockScene(tx, revision.sceneId);
    const scene = await loadNode(tx, actor, "scene", revision.sceneId, "library.write");
    assertVisible("scene", scene);
    const row = await tx.sceneContent.findUnique({ where: { sceneId: scene.id } });
    if ((row?.version ?? 0) !== input.expectedVersion) throw versionConflict(row?.version ?? 0);
    await snapshot(tx, actor, scene, row, "before_restore", "", now);
    const language = await novelLanguage(tx, scene.novelId);
    await writeContent(tx, actor, scene, row, read.doc, input.clientId ?? null, language, now);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "manuscript.restore",
      objectType: "scene",
      objectId: scene.id,
      requestId: context.requestId,
      metadata: { novelId: scene.novelId, revisionId: revision.id },
    });
    return tx.sceneContent.findUniqueOrThrow({ where: { sceneId: scene.id } });
  });
  return contentDto(revision.sceneId, saved);
}
