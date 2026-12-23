import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { conflict } from "@/server/services/library/common.ts";
import { rankBetween } from "@/server/services/library/ranks.ts";
import {
  lockStructure,
  novelScope,
  sentFields,
  type ServiceContext,
} from "@/server/services/structure/common.ts";
import type { LabelCreate, LabelDto, LabelUpdate } from "@/shared/schemas/structure.ts";

// Scene labels (PLN-009, ADR-045): per novel, named, one of eight palette colours.

function labelExists(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

const duplicateName = () =>
  conflict("This novel already has a label with that name.", "label_exists");

export async function createLabel(
  client: Db,
  actor: Actor,
  novelId: string,
  input: LabelCreate,
  context: ServiceContext = {},
): Promise<LabelDto> {
  const id = newId();
  try {
    return await client.$transaction(async (tx) => {
      const novel = await novelScope(tx, actor, novelId, "library.write");
      await lockStructure(tx, novel.id);
      const last = await tx.sceneLabel.findFirst({
        where: { novelId: novel.id },
        orderBy: { rank: "desc" },
        select: { rank: true },
      });
      const label = await tx.sceneLabel.create({
        data: {
          id,
          workspaceId: novel.workspaceId,
          novelId: novel.id,
          name: input.name,
          color: input.color ?? "slate",
          rank: rankBetween(last?.rank ?? null, null),
        },
      });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "label.create",
        objectType: "label",
        objectId: id,
        requestId: context.requestId,
        metadata: { novelId: novel.id, color: label.color },
      });
      return { id, name: label.name, color: label.color, version: label.version };
    });
  } catch (error) {
    if (labelExists(error)) throw duplicateName();
    throw error;
  }
}

async function loadLabel(client: Db, actor: Actor, id: string) {
  const label = await client.sceneLabel.findUnique({ where: { id } });
  if (!label) throw notFound();
  await novelScope(client, actor, label.novelId, "library.write");
  return label;
}

export async function updateLabel(
  client: Db,
  actor: Actor,
  id: string,
  input: LabelUpdate,
  context: ServiceContext = {},
): Promise<LabelDto> {
  await loadLabel(client, actor, id);
  const { expectedVersion, ...fields } = input;
  try {
    return await client.$transaction(async (tx) => {
      const { count } = await tx.sceneLabel.updateMany({
        where: { id, version: expectedVersion },
        data: { ...sentFields(fields), version: { increment: 1 } },
      });
      const label = await tx.sceneLabel.findUnique({ where: { id } });
      if (!label) throw notFound();
      if (count !== 1) throw versionConflict(label.version);
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "label.update",
        objectType: "label",
        objectId: id,
        requestId: context.requestId,
        metadata: { novelId: label.novelId, color: label.color },
      });
      return { id, name: label.name, color: label.color, version: label.version };
    });
  } catch (error) {
    if (labelExists(error)) throw duplicateName();
    throw error;
  }
}

/** Deletes a label and removes it from every scene (the UI confirms first). */
export async function deleteLabel(
  client: Db,
  actor: Actor,
  id: string,
  expectedVersion: number,
  context: ServiceContext = {},
): Promise<void> {
  const label = await loadLabel(client, actor, id);
  await client.$transaction(async (tx) => {
    await lockStructure(tx, label.novelId);
    const links = await tx.sceneLabelLink.count({ where: { labelId: id } });
    const { count } = await tx.sceneLabel.deleteMany({ where: { id, version: expectedVersion } });
    if (count !== 1) {
      const current = await tx.sceneLabel.findUnique({ where: { id }, select: { version: true } });
      if (!current) throw notFound();
      throw versionConflict(current.version);
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "label.delete",
      objectType: "label",
      objectId: id,
      requestId: context.requestId,
      metadata: { novelId: label.novelId, scenes: links },
    });
  });
}
