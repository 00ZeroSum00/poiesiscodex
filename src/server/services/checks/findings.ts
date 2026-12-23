import "server-only";
import type { StoryFinding } from "@/generated/prisma/client.ts";
import { entryTexts } from "@/server/ai/checks/evidence.ts";
import { findQuote, plain } from "@/server/ai/checks/quotes.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  entriesAt,
  hashText,
  loadWorld,
  sceneTexts,
  textOf,
} from "@/server/services/checks/world.ts";
import { novelContext } from "@/server/services/codex/common.ts";
import { assertUpdated } from "@/server/services/library/common.ts";
import {
  findingUpdateSchema,
  type FindingFreshness,
  type FindingStatus,
  type StoryFindingDto,
} from "@/shared/schemas/story-checks.ts";
import type { z } from "zod";

// The possible contradictions of a novel and what the author decided about each (ADR-148).

/** Findings in story order, with whether the texts they quote have changed since. */
async function describe(
  client: Db,
  actor: Actor,
  novelId: string,
  rows: StoryFinding[],
): Promise<StoryFindingDto[]> {
  if (rows.length === 0) return [];
  const world = await loadWorld(client, actor, novelId);
  const texts = new Map<string, string>();
  const ids = [...new Set(rows.flatMap((r) => [r.sceneId, r.sourceSceneId ?? r.sceneId]))];
  for await (const s of sceneTexts(client, world, ids)) texts.set(s.sceneId, textOf(s.paragraphs));
  const names = new Map(world.codex.rows.map((e) => [e.id, e.name]));
  const missing = rows.flatMap((r) =>
    r.sourceEntryId && !names.has(r.sourceEntryId) ? [r.sourceEntryId] : [],
  );
  if (missing.length > 0) {
    // Archived, or in the trash: still named, so the author knows what it was about.
    const gone = await client.codexEntry.findMany({
      where: { id: { in: missing }, workspaceId: world.novel.workspaceId },
      select: { id: true, name: true },
    });
    for (const entry of gone) names.set(entry.id, entry.name);
  }
  const codex = new Map<string, Map<string, string>>();
  const codexFor = (sceneId: string) => {
    let found = codex.get(sceneId);
    if (!found) {
      found = world.story.byId.has(sceneId) ? entryTexts(entriesAt(world, sceneId)) : new Map();
      codex.set(sceneId, found);
    }
    return found;
  };
  const freshness = (row: StoryFinding): FindingFreshness => {
    const scene = texts.get(row.sceneId) ?? "";
    const source =
      (row.sourceEntryId
        ? codexFor(row.sceneId).get(row.sourceEntryId)
        : texts.get(row.sourceSceneId ?? "")) ?? "";
    if (hashText(scene) === row.sceneHash && hashText(source) === row.sourceHash) return "current";
    return findQuote(plain(scene), row.sceneQuote) && findQuote(plain(source), row.sourceQuote)
      ? "changed"
      : "gone";
  };
  const order = new Map(world.story.scenes.map((s, i) => [s.sceneId, i]));
  const label = (id: string) => world.story.byId.get(id)?.label.label ?? "";
  return [...rows]
    .sort(
      (a, b) =>
        (order.get(a.sceneId) ?? 0) - (order.get(b.sceneId) ?? 0) ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    )
    .map((row) => ({
      id: row.id,
      checkId: row.checkId,
      sceneId: row.sceneId,
      sceneLabel: label(row.sceneId),
      sceneQuote: row.sceneQuote,
      source: row.sourceEntryId
        ? {
            kind: "entry" as const,
            id: row.sourceEntryId,
            label: names.get(row.sourceEntryId) ?? "",
          }
        : {
            kind: "scene" as const,
            id: row.sourceSceneId ?? "",
            label: label(row.sourceSceneId ?? ""),
          },
      sourceQuote: row.sourceQuote,
      explanation: row.explanation,
      certainty: row.certainty as StoryFindingDto["certainty"],
      status: row.status as FindingStatus,
      freshness: freshness(row),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
    }));
}

export async function listFindings(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<StoryFindingDto[]> {
  await novelContext(client, actor, novelId, "library.read");
  return describe(
    client,
    actor,
    novelId,
    await client.storyFinding.findMany({ where: { novelId } }),
  );
}

/** Records the author's decision. The story itself is never touched. */
export async function markFinding(
  client: Db,
  actor: Actor,
  novelId: string,
  id: string,
  raw: z.input<typeof findingUpdateSchema>,
  requestId?: string,
): Promise<StoryFindingDto> {
  const { expectedVersion, status } = findingUpdateSchema.parse(raw);
  await novelContext(client, actor, novelId, "library.write");
  const row = await client.$transaction(async (tx) => {
    const found = await tx.storyFinding.findFirst({ where: { id, novelId } });
    if (!found) throw notFound();
    const { count } = await tx.storyFinding.updateMany({
      where: { id, version: expectedVersion },
      data: { status, version: { increment: 1 } },
    });
    assertUpdated(count, found);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "check.finding_mark",
      objectType: "story_finding",
      objectId: id,
      requestId,
      metadata: { status },
    });
    return tx.storyFinding.findUniqueOrThrow({ where: { id } });
  });
  const [dto] = await describe(client, actor, novelId, [row]);
  if (!dto) throw notFound();
  return dto;
}
