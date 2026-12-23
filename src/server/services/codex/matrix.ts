import "server-only";
import type { Db } from "@/server/db/client.ts";
import { novelContext, visibleFrom } from "@/server/services/codex/common.ts";
import type { Actor } from "@/server/permissions/index.ts";
import type {
  ChoiceOption,
  MatrixCellDto,
  MatrixDto,
  MatrixEntryDto,
} from "@/shared/schemas/codex.ts";

// Matrix (PLN-008, ADR-074): which Codex entries appear in which active scenes of a novel —
// as point of view, as a manual reference, or detected in the prose. One read for the whole
// novel; the client picks columns and orientation. Entries in the trash or archived, and
// archived scenes, are left out.

export async function novelMatrix(client: Db, actor: Actor, novelId: string): Promise<MatrixDto> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const visible = visibleFrom(novel);
  const [entryRows, fieldRows, scenes] = await Promise.all([
    client.codexEntry.findMany({
      where: { ...visible, deletedAt: null, archivedAt: null },
      orderBy: [{ type: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        type: true,
        category: true,
        seriesId: true,
        tags: { select: { tag: { select: { name: true } } } },
        fieldValues: {
          where: { field: { kind: "choice" } },
          select: { fieldId: true, value: true },
        },
      },
    }),
    client.codexFieldDefinition.findMany({
      where: { ...visible, kind: "choice", archivedAt: null },
      orderBy: [{ rank: "asc" }],
      select: { id: true, label: true, options: true },
    }),
    client.scene.findMany({
      where: {
        novelId: novel.id,
        archivedAt: null,
        chapter: { archivedAt: null, act: { archivedAt: null } },
      },
      select: { id: true, povEntryId: true, references: { select: { entryId: true } } },
    }),
  ]);
  const entryIds = new Set(entryRows.map((row) => row.id));
  const sceneIds = scenes.map((scene) => scene.id);
  const mentionCounts = await client.mention.groupBy({
    by: ["sceneId", "entryId"],
    where: {
      sourceType: "scene",
      sceneId: { in: sceneIds },
      entryId: { in: [...entryIds] },
    },
    _count: { _all: true },
  });

  const cells = new Map<string, MatrixCellDto>();
  const cell = (sceneId: string, entryId: string) => {
    const key = `${sceneId}:${entryId}`;
    let found = cells.get(key);
    if (!found) {
      found = { sceneId, entryId, pov: false, reference: false, mentions: 0 };
      cells.set(key, found);
    }
    return found;
  };
  for (const scene of scenes) {
    if (scene.povEntryId && entryIds.has(scene.povEntryId))
      cell(scene.id, scene.povEntryId).pov = true;
    for (const reference of scene.references) {
      if (entryIds.has(reference.entryId)) cell(scene.id, reference.entryId).reference = true;
    }
  }
  for (const row of mentionCounts) {
    if (row.sceneId && row.entryId) cell(row.sceneId, row.entryId).mentions = row._count._all;
  }

  const entries: MatrixEntryDto[] = entryRows.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    category: row.category,
    tags: row.tags.map((link) => link.tag.name).sort((a, b) => a.localeCompare(b)),
    scope: row.seriesId ? "series" : "novel",
    choices: Object.fromEntries(
      row.fieldValues.flatMap((value) =>
        typeof value.value === "string" ? [[value.fieldId, value.value]] : [],
      ),
    ),
  }));
  return {
    entries,
    fields: fieldRows.map((row) => ({
      id: row.id,
      label: row.label,
      options: Array.isArray(row.options) ? (row.options as unknown as ChoiceOption[]) : [],
    })),
    cells: [...cells.values()],
  };
}
