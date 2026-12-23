import "server-only";
import type { Tx } from "@/server/db/client.ts";
import { conflict } from "@/server/services/library/common.ts";
import { isParentRole, PARENT_ROLES, type FamilyRole } from "@/shared/schemas/codex.ts";

export { familyDirectional } from "@/shared/schemas/codex.ts";

// Family links on Codex relations (P14-06, ADR-130, ADR-138, EXN-006). Parent, grandparent and
// aunt/uncle links point from the elder (source) to the younger (target); partner, sibling and
// cousin links are mutual. Checks, made with the workspace's family lock held so two changes
// can't together make what neither would alone:
// - at most one family link between two entries (also a unique index);
// - a biological ancestry cycle is refused, naming the chain;
// - more than two biological parents is only a warning (shown with the relations);
// - a grandparent or aunt/uncle link whose younger entry is entered as an ancestor of the
//   elder is only a warning (shown with the relations, `elderWarnings`);
// - other roles are not checked (fiction is allowed).
// Self-links are refused for every relation (relations.ts).

/** Serialises family changes in a workspace. */
export async function lockFamily(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.family:${workspaceId}`}))`;
}

/**
 * The chain of biological parent links from `from` down to `to` (both included), or null when
 * `to` is not a biological descendant of `from`. Breadth first, so the chain is a shortest one.
 */
function descentChain(
  edges: { sourceId: string; targetId: string }[],
  from: string,
  to: string,
): string[] | null {
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    const list = children.get(edge.sourceId) ?? [];
    list.push(edge.targetId);
    children.set(edge.sourceId, list);
  }
  const previous = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length > 0) {
    const current = queue.shift() ?? "";
    if (current === to) {
      const chain: string[] = [];
      for (let at: string | null = to; at !== null; at = previous.get(at) ?? null)
        chain.unshift(at);
      return chain;
    }
    for (const child of children.get(current) ?? []) {
      if (previous.has(child)) continue;
      previous.set(child, current);
      queue.push(child);
    }
  }
  return null;
}

/**
 * Checks a family link `parentId → childId` (or a partner link between them) may be made.
 * `excludeId`: the relation being changed, left out of the checks. Call with the lock held.
 */
export async function assertFamilyLink(
  tx: Tx,
  link: {
    workspaceId: string;
    sourceId: string;
    targetId: string;
    role: FamilyRole;
    excludeId?: string;
  },
): Promise<void> {
  if (link.role === "none") return;
  const exclude = link.excludeId ? { id: { not: link.excludeId } } : {};
  const existing = await tx.codexRelation.findFirst({
    where: {
      ...exclude,
      family: { not: "none" },
      OR: [
        { sourceId: link.sourceId, targetId: link.targetId },
        { sourceId: link.targetId, targetId: link.sourceId },
      ],
    },
    select: { id: true },
  });
  if (existing)
    throw conflict(
      "These entries already have a family link. Change that one instead.",
      "family_exists",
      { relationId: existing.id },
    );
  if (link.role !== "parent_biological") return;
  const edges = await tx.codexRelation.findMany({
    where: { ...exclude, workspaceId: link.workspaceId, family: "parent_biological" },
    select: { sourceId: true, targetId: true },
  });
  // The new parent must not already descend from the child.
  const chain = descentChain(edges, link.targetId, link.sourceId);
  if (!chain) return;
  const loop = [link.sourceId, ...chain];
  const names = new Map(
    (
      await tx.codexEntry.findMany({
        where: { id: { in: loop } },
        select: { id: true, name: true },
      })
    ).map((entry) => [entry.id, entry.name]),
  );
  const named = loop.map((id) => ({ id, name: names.get(id) ?? "An entry" }));
  throw conflict(
    `That would make ${named[0]?.name ?? "an entry"} their own biological ancestor: ${named
      .map((entry) => entry.name)
      .join(" → ")} (each a biological parent of the next).`,
    "ancestry_cycle",
    { chain: named },
  );
}

/**
 * Warnings for grandparent and aunt/uncle links (ADR-138) that contradict the entered parent
 * links: the younger entry is already an ancestor of the elder (through parents of any kind).
 * Keyed by relation id; a warning, never a refusal.
 */
export async function elderWarnings(
  client: Pick<Tx, "codexRelation" | "codexEntry">,
  workspaceId: string,
  links: { id: string; sourceId: string; targetId: string; family: FamilyRole }[],
): Promise<Map<string, string>> {
  const warnings = new Map<string, string>();
  const checked = links.filter((l) => l.family === "grandparent" || l.family === "aunt_uncle");
  if (checked.length === 0) return warnings;
  const edges = await client.codexRelation.findMany({
    where: {
      workspaceId,
      family: { in: [...PARENT_ROLES] },
      source: { deletedAt: null },
      target: { deletedAt: null },
    },
    select: { sourceId: true, targetId: true, family: true },
  });
  const parentEdges = edges.filter((edge) => isParentRole(edge.family));
  const found = checked
    .map((link) => ({ link, chain: descentChain(parentEdges, link.targetId, link.sourceId) }))
    .filter((item): item is { link: (typeof checked)[number]; chain: string[] } => !!item.chain);
  if (found.length === 0) return warnings;
  const names = new Map(
    (
      await client.codexEntry.findMany({
        where: { id: { in: [...new Set(found.flatMap((item) => item.chain))] } },
        select: { id: true, name: true },
      })
    ).map((entry) => [entry.id, entry.name]),
  );
  for (const { link, chain } of found) {
    const named = chain.map((id) => names.get(id) ?? "An entry");
    const role = link.family === "grandparent" ? "grandparent" : "aunt or uncle";
    warnings.set(
      link.id,
      `Entered as ${role}, but the parent links make ${named[0] ?? "the younger"} an ancestor of ${named[named.length - 1] ?? "the elder"} (${named.join(" → ")}).`,
    );
  }
  return warnings;
}
