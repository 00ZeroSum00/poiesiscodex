import "server-only";
import type { Db } from "@/server/db/client.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { lifeYearsFor } from "@/server/services/chronology/events.ts";
import { novelContext, visibleFrom } from "@/server/services/codex/common.ts";
import type { FamilyDto, FamilyLinkDto } from "@/shared/genealogy/family.ts";

// Family trees (P14-08, ADR-130, EXN-006): the family links between the Codex entries a novel
// can see (its own and its series'), with birth and death years from Chronology events. As in
// the graph, archived and trashed entries are left out, and so is a link whose other end this
// novel cannot see. Trees and problems are worked out from this in `shared/genealogy`.

export async function novelFamily(client: Db, actor: Actor, novelId: string): Promise<FamilyDto> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const entries = await client.codexEntry.findMany({
    where: { ...visibleFrom(novel), deletedAt: null, archivedAt: null },
    select: { id: true, name: true, type: true, color: true, novelId: true },
  });
  const ids = entries.map((entry) => entry.id);
  const rows =
    ids.length === 0
      ? []
      : await client.codexRelation.findMany({
          where: { family: { not: "none" }, sourceId: { in: ids }, targetId: { in: ids } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            sourceId: true,
            targetId: true,
            family: true,
            sourceWord: true,
            targetWord: true,
          },
        });
  const links = rows.filter((row): row is FamilyLinkDto => row.family !== "none");
  const inFamily = new Set(links.flatMap((link) => [link.sourceId, link.targetId]));
  const people = entries.filter((entry) => inFamily.has(entry.id));
  const life = await lifeYearsFor(
    client,
    novel,
    people.map((p) => p.id),
  );
  return {
    people: people
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        type: entry.type,
        color: entry.color,
        scope: entry.novelId ? ("novel" as const) : ("series" as const),
        born: life.get(entry.id)?.born ?? null,
        died: life.get(entry.id)?.died ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)),
    links,
  };
}
