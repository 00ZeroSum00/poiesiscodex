import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { conflict } from "@/server/services/library/common.ts";
import {
  contentDto,
  lockScene,
  novelLanguage,
  snapshot,
  writeContent,
} from "@/server/services/manuscript/content.ts";
import {
  assertVisible,
  lockedNode,
  placeRank,
  type ServiceContext,
} from "@/server/services/structure/common.ts";
import { readDoc, topLevelBlocks, type DocJson } from "@/shared/editor/schema.ts";
import type { SplitContentRequest, SplitContentResultDto } from "@/shared/schemas/manuscript.ts";

// Splitting a scene's prose at a block boundary (MAN-022): the blocks from `atBlock` on
// move to a new scene placed right after it, in one transaction, after the whole original
// text has been kept as a revision. Formatting is untouched because whole blocks move.
// Nothing is anchored to positions in the prose yet (Codex references arrive in Phase 5),
// so there is nothing else to move.

export async function splitSceneContent(
  client: Db,
  actor: Actor,
  sceneId: string,
  input: SplitContentRequest,
  context: ServiceContext = {},
): Promise<SplitContentResultDto> {
  const now = context.now ?? new Date();
  const newSceneId = newId();
  const original = await client.$transaction(async (tx) => {
    const scene = await lockedNode(tx, actor, "scene", sceneId, input.expectedVersion);
    assertVisible("scene", scene);
    await lockScene(tx, scene.id);
    const row = await tx.sceneContent.findUnique({ where: { sceneId: scene.id } });
    if (!row || row.version !== input.expectedContentVersion)
      throw versionConflict(row?.version ?? 0);
    const read = readDoc(row.doc, row.schemaVersion);
    if (!read.ok) {
      throw conflict(
        "This scene's text cannot be read, so it cannot be split. Recover it from its history first.",
        "quarantined",
      );
    }
    const blocks = topLevelBlocks(read.doc);
    if (input.atBlock >= blocks.length) {
      throw new ApiError(
        "invalid_request",
        "Choose a place between two paragraphs to split the scene.",
      );
    }
    await snapshot(tx, actor, scene, row, "before_split", "", now);

    const source = await tx.scene.findUniqueOrThrow({
      where: { id: scene.id },
      include: { labels: { select: { labelId: true } } },
    });
    await tx.scene.create({
      data: {
        id: newSceneId,
        workspaceId: scene.workspaceId,
        novelId: scene.novelId,
        chapterId: scene.parentId,
        rank: await placeRank(tx, "scene", scene.parentId, null, scene.id),
        title: input.title ?? "",
        status: source.status,
        povCharacter: source.povCharacter,
        aiExcluded: source.aiExcluded,
        labels: { create: source.labels.map((link) => ({ labelId: link.labelId })) },
      },
    });

    const language = await novelLanguage(tx, scene.novelId);
    const head: DocJson = { type: "doc", content: blocks.slice(0, input.atBlock) };
    const tail: DocJson = { type: "doc", content: blocks.slice(input.atBlock) };
    await writeContent(tx, actor, scene, row, head, null, language, now);
    await writeContent(
      tx,
      actor,
      {
        ...scene,
        id: newSceneId,
        version: 1,
        archivedAt: null,
        hidden: false,
        archivedAncestor: null,
      },
      null,
      tail,
      null,
      language,
      now,
    );
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "manuscript.split",
      objectType: "scene",
      objectId: scene.id,
      requestId: context.requestId,
      metadata: { novelId: scene.novelId, newSceneId, atBlock: input.atBlock },
    });
    return tx.sceneContent.findUniqueOrThrow({ where: { sceneId: scene.id } });
  });
  return { original: contentDto(sceneId, original), newSceneId };
}
