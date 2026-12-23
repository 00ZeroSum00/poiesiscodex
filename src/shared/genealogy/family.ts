import {
  familyLabelFrom,
  isParentRole,
  isPartnerRole,
  isSiblingRole,
  type CodexType,
  type FamilyRole,
  type FamilyWord,
} from "@/shared/schemas/codex.ts";
import type { LabelColor } from "@/shared/schemas/structure.ts";

// Family trees (P14-08, ADR-130, EXN-006): built only from the family roles on Codex
// relations (P14-06). Pure code shared by the server and the browser: the people and links
// a novel can see go in; a tree of ancestors and descendants around one person, its layout,
// and the problems in the data (ancestry loops, more than two biological parents) come out.
// Each person appears once per direction: a repeat (cousins who marry, a loop) is shown as a
// reference and not expanded again, so a loop can never make the tree endless.

/** Roles that place a person in a tree (ADR-138): only parent links do. */
export type ParentRole = "parent_biological" | "parent_other" | "parent_step";

export interface FamilyPersonDto {
  id: string;
  name: string;
  type: CodexType;
  color: LabelColor | null;
  scope: "novel" | "series";
  /** Birth and death years from Chronology events linked to the entry ("1850", "c. 312 TA"). */
  born: string | null;
  died: string | null;
}

export interface FamilyLinkDto {
  id: string;
  /** For a one-way link (parent, grandparent, aunt/uncle), the elder. */
  sourceId: string;
  /** For a one-way link, the younger. */
  targetId: string;
  family: Exclude<FamilyRole, "none">;
  /** The words chosen for each side (ADR-138). */
  sourceWord: FamilyWord;
  targetWord: FamilyWord;
}

export interface FamilyDto {
  /** Entries with at least one family link shown. */
  people: FamilyPersonDto[];
  links: FamilyLinkDto[];
}

export const MAX_GENERATIONS = 6;

/** Another person joined to one person by a link that doesn't place them (ADR-138). */
export interface KinDto {
  id: string;
  role: Exclude<FamilyRole, "none">;
  /** The link worded from the first person's side, with the words chosen: “Wife of”. */
  label: string;
}

/** Order of siblings beside a person: full, half, step. */
const SIBLING_ORDER: Partial<Record<FamilyRole, number>> = {
  sibling: 0,
  half_sibling: 1,
  step_sibling: 2,
};

const byText = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);

export class FamilyIndex {
  readonly people: Map<string, FamilyPersonDto>;
  /** child → [{ parent, role }] */
  readonly parents = new Map<string, { id: string; role: ParentRole }[]>();
  /** parent → [{ child, role }] */
  readonly children = new Map<string, { id: string; role: ParentRole }[]>();
  readonly partners = new Map<string, string[]>();
  /** Siblings, cousins, grandparents, aunts/uncles: listed, never used to place people. */
  readonly relatives: FamilyLinkDto[] = [];
  /** person → partners (partner, engaged, married, divorced), worded from that person. */
  readonly partnerLinks = new Map<string, KinDto[]>();
  /** person → entered siblings (full, half, step), worded from that person. */
  readonly siblingLinks = new Map<string, KinDto[]>();
  /** person → cousins, grandparents, grandchildren, aunts/uncles, nieces/nephews entered. */
  readonly otherLinks = new Map<string, KinDto[]>();

  constructor(data: FamilyDto) {
    this.people = new Map(data.people.map((p) => [p.id, p]));
    const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
      const list = map.get(key);
      if (list) list.push(value);
      else map.set(key, [value]);
    };
    for (const link of data.links) {
      if (!this.people.has(link.sourceId) || !this.people.has(link.targetId)) continue;
      const role = link.family;
      if (!isParentRole(role)) {
        const map = isPartnerRole(role)
          ? this.partnerLinks
          : isSiblingRole(role)
            ? this.siblingLinks
            : this.otherLinks;
        push(map, link.sourceId, { id: link.targetId, role, label: familyLabelFrom(link, true) });
        push(map, link.targetId, { id: link.sourceId, role, label: familyLabelFrom(link, false) });
      }
      if (isPartnerRole(role)) {
        push(this.partners, link.sourceId, link.targetId);
        push(this.partners, link.targetId, link.sourceId);
      } else if (isParentRole(role)) {
        push(this.parents, link.targetId, { id: link.sourceId, role });
        push(this.children, link.sourceId, { id: link.targetId, role });
      } else {
        this.relatives.push(link);
      }
    }
    const roleOrder = (r: ParentRole) => (r === "parent_biological" ? 0 : 1);
    for (const list of this.parents.values())
      list.sort((a, b) => roleOrder(a.role) - roleOrder(b.role) || this.compare(a.id, b.id));
    for (const list of this.children.values()) list.sort((a, b) => this.compare(a.id, b.id));
    for (const list of this.partners.values()) list.sort((a, b) => this.compare(a, b));
    for (const list of this.partnerLinks.values()) list.sort((a, b) => this.compare(a.id, b.id));
    for (const list of this.siblingLinks.values())
      list.sort(
        (a, b) =>
          (SIBLING_ORDER[a.role] ?? 3) - (SIBLING_ORDER[b.role] ?? 3) || this.compare(a.id, b.id),
      );
    for (const list of this.otherLinks.values())
      list.sort((a, b) => byText(a.label, b.label) || this.compare(a.id, b.id));
  }

  name(id: string): string {
    return this.people.get(id)?.name ?? "";
  }

  compare(a: string, b: string): number {
    return byText(this.name(a), this.name(b)) || (a < b ? -1 : a > b ? 1 : 0);
  }

  /** People by name, for the person picker. */
  sorted(): FamilyPersonDto[] {
    return [...this.people.values()].sort((a, b) => this.compare(a.id, b.id));
  }
}

// ----- Trees -------------------------------------------------------------------------------

export interface TreeNode {
  /** Unique within one tree (a person can appear more than once). */
  key: string;
  personId: string;
  /** How this node joins the node it hangs from (null for the chosen person). */
  role: ParentRole | null;
  /** Already shown higher in this tree: not expanded again. */
  repeat: boolean;
  /** Ancestors: this person's parents. Descendants: this person's children. */
  next: TreeNode[];
  /** More generations exist beyond the limit. */
  more: boolean;
}

/** Ancestors ("up") or descendants ("down") of `rootId`, `generations` deep. */
export function buildTree(
  index: FamilyIndex,
  rootId: string,
  direction: "up" | "down",
  generations: number,
): TreeNode {
  const seen = new Set<string>();
  const links = direction === "up" ? index.parents : index.children;
  const visit = (
    personId: string,
    role: ParentRole | null,
    depth: number,
    path: string,
  ): TreeNode => {
    const key = `${path}/${personId}`;
    if (seen.has(personId)) return { key, personId, role, repeat: true, next: [], more: false };
    seen.add(personId);
    const out = links.get(personId) ?? [];
    if (depth >= generations)
      return { key, personId, role, repeat: false, next: [], more: out.length > 0 };
    return {
      key,
      personId,
      role,
      repeat: false,
      next: out.map((l) => visit(l.id, l.role, depth + 1, key)),
      more: false,
    };
  };
  return visit(rootId, null, 0, direction);
}

export interface PlacedNode {
  node: TreeNode;
  /** A sibling drawn beside the chosen person (row 0), with how they are related. */
  sibling?: KinDto;
  /** Column, in card widths (may be fractional); generation row: up is negative. */
  x: number;
  row: number;
  /** The node it hangs from (null for the chosen person). */
  from: string | null;
}

/** Tidy layout of one tree: leaves side by side, each person centred over its next generation. */
function placeTree(root: TreeNode, sign: 1 | -1): PlacedNode[] {
  const out: PlacedNode[] = [];
  let slot = 0;
  const place = (node: TreeNode, depth: number, from: string | null): number => {
    const index = out.length;
    out.push({ node, x: 0, row: depth === 0 ? 0 : depth * sign, from });
    let x: number;
    if (node.next.length === 0) x = slot++;
    else {
      const xs = node.next.map((child) => place(child, depth + 1, node.key));
      x = ((xs[0] ?? 0) + (xs[xs.length - 1] ?? 0)) / 2;
    }
    (out[index] as PlacedNode).x = x;
    return x;
  };
  place(root, 0, null);
  return out;
}

export interface TreeLayout {
  /** Ancestors (rows < 0), the chosen person (row 0) and descendants (rows > 0). */
  nodes: PlacedNode[];
  /** Columns from 0 to width − 1; rows from top to bottom. */
  width: number;
  minRow: number;
  maxRow: number;
}

/**
 * Both trees around the chosen person, aligned on them, shifted to start at column 0; the
 * person's entered siblings (ADR-138) beside them on their row, to the right.
 */
export function layoutTrees(up: TreeNode, down: TreeNode, siblings: KinDto[] = []): TreeLayout {
  const ancestors = placeTree(up, -1);
  const descendants = placeTree(down, 1);
  const rootUp = ancestors[0]?.x ?? 0;
  const rootDown = descendants[0]?.x ?? 0;
  const shiftUp = Math.max(0, rootDown - rootUp);
  const shiftDown = Math.max(0, rootUp - rootDown);
  const nodes = [
    ...ancestors.map((p) => ({ ...p, x: p.x + shiftUp })),
    // The chosen person is drawn once, from the ancestor tree.
    ...descendants.slice(1).map((p) => ({
      ...p,
      x: p.x + shiftDown,
      from: p.from === down.key ? up.key : p.from,
    })),
  ];
  const rootX = nodes[0]?.x ?? 0;
  siblings.forEach((sibling, i) => {
    nodes.push({
      node: {
        key: `sibling/${sibling.id}`,
        personId: sibling.id,
        role: null,
        repeat: false,
        next: [],
        more: false,
      },
      sibling,
      x: rootX + 1 + i,
      row: 0,
      from: i === 0 ? up.key : `sibling/${siblings[i - 1]?.id ?? ""}`,
    });
  });
  const xs = nodes.map((n) => n.x);
  const rows = nodes.map((n) => n.row);
  return {
    nodes,
    width: Math.max(...xs) + 1,
    minRow: Math.min(...rows),
    maxRow: Math.max(...rows),
  };
}

// ----- Problems ----------------------------------------------------------------------------

export interface FamilyProblem {
  kind: "biological_cycle" | "mixed_cycle" | "too_many_parents";
  /** Danger: impossible as recorded. Notice: allowed, worth knowing. */
  severity: "danger" | "notice";
  /** The people involved, in chain order for a loop. */
  personIds: string[];
  message: string;
}

/** Strongly connected groups of more than one person (Tarjan), each sorted. */
function loops(ids: string[], next: (id: string) => string[]): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];
  let counter = 0;
  const strong = (v: string) => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of next(v)) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, index.get(w) ?? 0));
      }
    }
    if (low.get(v) === index.get(v)) {
      const group: string[] = [];
      let w: string | undefined;
      do {
        w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        group.push(w);
      } while (w !== v);
      if (group.length > 1) groups.push(group);
    }
  };
  for (const id of ids) if (!index.has(id)) strong(id);
  return groups;
}

/** The shortest loop from `start` back to itself inside `group`, as a chain of ids. */
function chainIn(group: Set<string>, start: string, next: (id: string) => string[]): string[] {
  const previous = new Map<string, string>();
  const queue = [start];
  while (queue.length > 0) {
    const v = queue.shift() as string;
    for (const w of next(v)) {
      if (!group.has(w)) continue;
      if (w === start) {
        const path = [v];
        let at = v;
        while (at !== start) {
          at = previous.get(at) ?? start;
          path.push(at);
        }
        return [...path.reverse(), start];
      }
      if (!previous.has(w)) {
        previous.set(w, v);
        queue.push(w);
      }
    }
  }
  return [start, start];
}

const listNames = (names: string[]) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;

/** What is wrong or unusual in the family links, most serious first. */
export function familyProblems(index: FamilyIndex): FamilyProblem[] {
  const ids = index.sorted().map((p) => p.id);
  const bio = (id: string) =>
    (index.children.get(id) ?? []).filter((c) => c.role === "parent_biological").map((c) => c.id);
  const any = (id: string) => (index.children.get(id) ?? []).map((c) => c.id);
  const problems: FamilyProblem[] = [];
  const bioGroups = loops(ids, bio).map((g) => new Set(g));
  const chain = (group: Set<string>, next: (id: string) => string[]) => {
    const start = [...group].sort((a, b) => index.compare(a, b))[0] ?? "";
    return chainIn(group, start, next);
  };
  for (const group of bioGroups) {
    const ids = chain(group, bio);
    problems.push({
      kind: "biological_cycle",
      severity: "danger",
      personIds: ids.slice(0, -1),
      message: `Impossible ancestry: ${index.name(ids[0] ?? "")} is their own biological ancestor (${ids.map((id) => index.name(id)).join(" → ")}, each a biological parent of the next).`,
    });
  }
  for (const members of loops(ids, any)) {
    const group = new Set(members);
    const same = bioGroups.some((b) => b.size === group.size && members.every((m) => b.has(m)));
    if (same) continue;
    const ids = chain(group, any);
    problems.push({
      kind: "mixed_cycle",
      severity: "notice",
      personIds: ids.slice(0, -1),
      message: `Ancestry loop through adoptive or other parents: ${ids.map((id) => index.name(id)).join(" → ")}. Each person is shown once in a tree.`,
    });
  }
  for (const id of ids) {
    const parents = (index.parents.get(id) ?? []).filter((p) => p.role === "parent_biological");
    if (parents.length > 2)
      problems.push({
        kind: "too_many_parents",
        severity: "notice",
        personIds: [id, ...parents.map((p) => p.id)],
        message: `${index.name(id)} has ${String(parents.length)} biological parents: ${listNames(parents.map((p) => index.name(p.id)))}.`,
      });
  }
  return problems;
}

export const PARENT_ROLE_LABEL: Record<ParentRole, string> = {
  parent_biological: "biological",
  parent_other: "adoptive or other",
  parent_step: "step",
};

/** "1850 – 1910", "b. 1850", "d. 1910", or "". */
export function lifeYears(person: Pick<FamilyPersonDto, "born" | "died">): string {
  if (person.born && person.died) return `${person.born} – ${person.died}`;
  if (person.born) return `b. ${person.born}`;
  if (person.died) return `d. ${person.died}`;
  return "";
}
