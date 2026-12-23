import "server-only";
import { queueSourceIndex } from "@/server/services/codex/mention-index.ts";
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  assertVisible,
  loadNode,
  type NodeRow,
  type ServiceContext,
} from "@/server/services/structure/common.ts";
import { checkDoc, readDoc, SCHEMA_VERSION, type DocJson } from "@/shared/editor/schema.ts";
import type {
  ContentDto,
  RevisionReason,
  SaveContentRequest,
  SaveResultDto,
} from "@/shared/schemas/manuscript.ts";
import { docWordCount } from "@/shared/text/word-count.ts";
import { docSearchText } from "@/shared/text/search.ts";

// Scene prose (MAN-001, MAN-018, MAN-021, MAN-023; ADR-050, ADR-051).
//
// - Every write takes the scene's lock, then compares the content version the editor was
//   based on with the stored one: equal → save as version + 1; otherwise 409, unless it is
//   the same tab retrying the save the server already applied (same client, same content).
// - What is stored is always valid for the current schema. Stored data that cannot be read
//   any more (old or damaged) is never overwritten without first being kept as a revision.
// - Saves are not audited one by one (they would flood the log); restores, splits and
//   checkpoints are.

/** A revision is taken on a save when the newest one is older than this. */
export const PERIODIC_REVISION_MS = 10 * 60 * 1000;

export async function lockScene(tx: Tx, sceneId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.scene:${sceneId}`}))`;
}

export function contentHash(doc: DocJson): string {
  return createHash("sha256").update(JSON.stringify(doc)).digest("hex");
}

export async function novelLanguage(client: Db | Tx, novelId: string): Promise<string> {
  const novel = await client.novel.findUnique({
    where: { id: novelId },
    select: { language: true },
  });
  return novel?.language ?? "en";
}

interface ContentRow {
  sceneId: string;
  doc: Prisma.JsonValue;
  schemaVersion: number;
  version: number;
  wordCount: number;
  updatedAt: Date;
  lastClientId: string | null;
  lastHash: string | null;
}

export function contentDto(sceneId: string, row: ContentRow | null): ContentDto {
  if (!row) {
    return {
      sceneId,
      version: 0,
      schemaVersion: SCHEMA_VERSION,
      wordCount: 0,
      updatedAt: null,
      state: "ok",
      doc: null,
    };
  }
  const read = readDoc(row.doc, row.schemaVersion);
  const base = {
    sceneId,
    version: row.version,
    schemaVersion: SCHEMA_VERSION,
    wordCount: row.wordCount,
    updatedAt: row.updatedAt.toISOString(),
  };
  return read.ok
    ? { ...base, state: "ok", doc: read.doc }
    : {
        ...base,
        schemaVersion: row.schemaVersion,
        state: "quarantined",
        doc: null,
        raw: row.doc,
        reason: read.reason,
      };
}

/** Takes an immutable copy of the scene's current prose (no-op when there is none). */
export async function snapshot(
  tx: Tx,
  actor: Actor,
  scene: NodeRow,
  row: ContentRow | null,
  reason: RevisionReason,
  label = "",
  now: Date = new Date(),
): Promise<string | null> {
  if (!row) return null;
  const id = newId();
  await tx.sceneRevision.create({
    data: {
      id,
      workspaceId: scene.workspaceId,
      novelId: scene.novelId,
      sceneId: scene.id,
      doc: row.doc as Prisma.InputJsonValue,
      schemaVersion: row.schemaVersion,
      contentVersion: row.version,
      wordCount: row.wordCount,
      reason,
      label,
      createdById: actor.userId,
      createdAt: now,
    },
  });
  return id;
}

export async function getContent(client: Db, actor: Actor, sceneId: string): Promise<ContentDto> {
  const scene = await loadNode(client, actor, "scene", sceneId, "library.read");
  const row = await client.sceneContent.findUnique({ where: { sceneId: scene.id } });
  return contentDto(scene.id, row);
}

/** Validates an incoming document; anything the schema cannot hold is a 400. */
export function validIncoming(doc: unknown): DocJson {
  const checked = checkDoc(doc);
  if (!checked.ok) {
    throw new ApiError(
      "invalid_request",
      "The scene text could not be read. Reload and try again.",
      {
        details: { reason: "invalid_document", problem: checked.reason },
      },
    );
  }
  return checked.doc;
}

/**
 * Writes `doc` as the next version inside an open transaction (scene already locked and
 * the version already checked). Keeps an unreadable previous copy as a revision first,
 * and takes a periodic revision when the newest one is old enough.
 */
export async function writeContent(
  tx: Tx,
  actor: Actor,
  scene: NodeRow,
  row: ContentRow | null,
  doc: DocJson,
  clientId: string | null,
  language: string,
  now: Date,
): Promise<{ version: number; wordCount: number; updatedAt: Date }> {
  if (row && !readDoc(row.doc, row.schemaVersion).ok) {
    await snapshot(tx, actor, scene, row, "quarantine", "", now);
  }
  const wordCount = docWordCount(doc, language);
  const version = (row?.version ?? 0) + 1;
  const data = {
    doc: doc as unknown as Prisma.InputJsonValue,
    schemaVersion: SCHEMA_VERSION,
    version,
    wordCount,
    searchText: docSearchText(doc),
    lastClientId: clientId,
    lastHash: clientId ? contentHash(doc) : null,
    updatedAt: now,
  };
  if (row) {
    await tx.sceneContent.update({ where: { sceneId: scene.id }, data });
  } else {
    await tx.sceneContent.create({
      data: {
        ...data,
        sceneId: scene.id,
        workspaceId: scene.workspaceId,
        novelId: scene.novelId,
        createdAt: now,
      },
    });
  }
  const newest = await tx.sceneRevision.findFirst({
    where: { sceneId: scene.id },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (!newest || now.getTime() - newest.createdAt.getTime() >= PERIODIC_REVISION_MS) {
    await snapshot(
      tx,
      actor,
      scene,
      {
        sceneId: scene.id,
        doc: data.doc as Prisma.JsonValue,
        schemaVersion: SCHEMA_VERSION,
        version,
        wordCount,
        updatedAt: now,
        lastClientId: null,
        lastHash: null,
      },
      "periodic",
      "",
      now,
    );
  }
  // Prose is a mention source (ADR-061): index this version once committed.
  await queueSourceIndex(
    tx,
    "scene",
    scene.id,
    scene.workspaceId,
    { novelId: scene.novelId, seriesId: null },
    version,
  );
  return { version, wordCount, updatedAt: now };
}

export async function saveContent(
  client: Db,
  actor: Actor,
  sceneId: string,
  input: SaveContentRequest,
  context: ServiceContext = {},
): Promise<SaveResultDto> {
  const doc = validIncoming(input.doc);
  const hash = contentHash(doc);
  return client.$transaction(async (tx) => {
    const first = await loadNode(tx, actor, "scene", sceneId, "library.write");
    await lockScene(tx, first.id);
    const scene = await loadNode(tx, actor, "scene", sceneId, "library.write");
    assertVisible("scene", scene);
    const row = await tx.sceneContent.findUnique({ where: { sceneId: scene.id } });
    const current = row?.version ?? 0;
    if (current !== input.expectedVersion) {
      // The same tab retrying a save that was applied but whose answer was lost.
      if (
        row &&
        current === input.expectedVersion + 1 &&
        row.lastClientId === input.clientId &&
        row.lastHash === hash
      ) {
        return {
          sceneId: scene.id,
          version: row.version,
          wordCount: row.wordCount,
          updatedAt: row.updatedAt.toISOString(),
          replayed: true,
        };
      }
      throw versionConflict(current);
    }
    const language = await novelLanguage(tx, scene.novelId);
    const saved = await writeContent(
      tx,
      actor,
      scene,
      row,
      doc,
      input.clientId,
      language,
      context.now ?? new Date(),
    );
    return {
      sceneId: scene.id,
      version: saved.version,
      wordCount: saved.wordCount,
      updatedAt: saved.updatedAt.toISOString(),
      replayed: false,
    };
  });
}
