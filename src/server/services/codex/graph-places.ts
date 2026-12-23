import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import type { Db } from "@/server/db/client.ts";
import { notFound, versionConflict } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { isVisibleFrom, novelContext } from "@/server/services/codex/common.ts";
import type { GraphPlaceInput } from "@/shared/schemas/graph.ts";

// Places in a novel's graph (P18-03, ADR-143): kept when the author drops an entry somewhere,
// gone when they let it go. A series entry has its own place in each book's graph. This is how
// the picture is arranged, not story data: never read by AI context, mentions or reviews.

/** Keeps, moves or removes one entry's place. Returns its new version (0: no place kept). */
export async function setGraphPlace(
  client: Db,
  actor: Actor,
  novelId: string,
  input: GraphPlaceInput,
): Promise<{ entryId: string; version: number }> {
  const novel = await novelContext(client, actor, novelId, "library.write");
  const entry = await client.codexEntry.findUnique({
    where: { id: input.entryId },
    select: { novelId: true, seriesId: true, workspaceId: true, deletedAt: true },
  });
  if (
    !entry ||
    entry.deletedAt ||
    entry.workspaceId !== novel.workspaceId ||
    !isVisibleFrom(novel, entry)
  )
    throw notFound();

  const { entryId, at, expectedVersion } = input;
  const stale = async () => {
    const row = await client.graphPlace.findUnique({
      where: { novelId_entryId: { novelId: novel.id, entryId } },
      select: { version: true },
    });
    return versionConflict(row?.version ?? 0);
  };
  const where = { novelId: novel.id, entryId, version: expectedVersion };
  if (at === null) {
    const removed = await client.graphPlace.deleteMany({ where });
    // Already gone is what was asked for; a place somebody moved meanwhile is not.
    if (
      removed.count === 0 &&
      (await client.graphPlace.count({ where: { novelId: novel.id, entryId } })) > 0
    )
      throw await stale();
    return { entryId, version: 0 };
  }
  if (expectedVersion === 0) {
    try {
      await client.graphPlace.create({
        data: { novelId: novel.id, entryId, workspaceId: novel.workspaceId, x: at.x, y: at.y },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
        throw await stale();
      throw error;
    }
    return { entryId, version: 1 };
  }
  const moved = await client.graphPlace.updateMany({
    where,
    data: { x: at.x, y: at.y, version: { increment: 1 } },
  });
  if (moved.count === 0) throw await stale();
  return { entryId, version: expectedVersion + 1 };
}

/** Lets every entry of a novel's graph go (Reset layout). */
export async function clearGraphPlaces(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<{ removed: number }> {
  const novel = await novelContext(client, actor, novelId, "library.write");
  const { count } = await client.graphPlace.deleteMany({ where: { novelId: novel.id } });
  return { removed: count };
}
