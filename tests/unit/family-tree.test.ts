import { describe, expect, it } from "vitest";
import {
  FamilyIndex,
  buildTree,
  familyProblems,
  layoutTrees,
  lifeYears,
  type FamilyDto,
  type FamilyLinkDto,
  type TreeNode,
} from "@/shared/genealogy/family.ts";

// Family trees (P14-08, EXN-006): trees from family links only, each person once per
// direction, a tidy layout, and the problems in the data (MP§11 P14 gate: an invalid
// genealogy cycle is identified).

const person = (id: string, name = id) => ({
  id,
  name,
  type: "character" as const,
  color: null,
  scope: "novel" as const,
  born: null,
  died: null,
});
let n = 0;
const link = (
  sourceId: string,
  targetId: string,
  family: FamilyLinkDto["family"] = "parent_biological",
): FamilyLinkDto => ({
  id: `l${String(++n)}`,
  sourceId,
  targetId,
  family,
  sourceWord: "neutral",
  targetWord: "neutral",
});

/** Gran → Mum → Kid ← Dad; Mum ⚭ Dad; Kid → Baby; Ward adopted by Mum. */
const FAMILY: FamilyDto = {
  people: ["Gran", "Mum", "Dad", "Kid", "Baby", "Ward"].map((id) => person(id)),
  links: [
    link("Gran", "Mum"),
    link("Mum", "Kid"),
    link("Dad", "Kid"),
    link("Mum", "Dad", "partner"),
    link("Kid", "Baby"),
    link("Mum", "Ward", "parent_other"),
  ],
};

const shape = (node: TreeNode): unknown => ({
  [node.personId + (node.repeat ? " (again)" : "") + (node.more ? " …" : "")]: node.next.map(shape),
});

describe("trees", () => {
  const index = new FamilyIndex(FAMILY);

  it("go up through parents and down through children, generation by generation", () => {
    expect(shape(buildTree(index, "Kid", "up", 3))).toEqual({
      Kid: [{ Dad: [] }, { Mum: [{ Gran: [] }] }],
    });
    expect(shape(buildTree(index, "Mum", "down", 3))).toEqual({
      Mum: [{ Kid: [{ Baby: [] }] }, { Ward: [] }],
    });
    const down = buildTree(index, "Mum", "down", 3);
    expect(down.next.map((c) => c.role)).toEqual(["parent_biological", "parent_other"]);
  });

  it("stop at the generation limit and say there is more", () => {
    expect(shape(buildTree(index, "Gran", "down", 1))).toEqual({ Gran: [{ "Mum …": [] }] });
  });

  it("show a person again as a reference, never expanding a loop", () => {
    const loop = new FamilyIndex({
      people: ["A", "B", "C"].map((id) => person(id)),
      links: [link("A", "B"), link("B", "C"), link("C", "A", "parent_other")],
    });
    expect(shape(buildTree(loop, "A", "down", 6))).toEqual({
      A: [{ B: [{ C: [{ "A (again)": [] }] }] }],
    });
  });

  it("list partners both ways and ignore links to people not shown", () => {
    expect(index.partners.get("Dad")).toEqual(["Mum"]);
    const partial = new FamilyIndex({
      people: [person("Mum")],
      links: [link("Gran", "Mum")],
    });
    expect(partial.parents.get("Mum")).toBeUndefined();
  });

  it("are laid out with each parent over its children and no two people in one place", () => {
    const layout = layoutTrees(
      buildTree(index, "Kid", "up", 3),
      buildTree(index, "Kid", "down", 3),
    );
    const at = new Map(layout.nodes.map((p) => [p.node.personId, p]));
    expect(at.get("Kid")?.row).toBe(0);
    expect(at.get("Mum")?.row).toBe(-1);
    expect(at.get("Gran")?.row).toBe(-2);
    expect(at.get("Baby")?.row).toBe(1);
    // Kid is centred between its parents; Baby sits under Kid.
    expect(at.get("Kid")?.x).toBe(((at.get("Dad")?.x ?? 0) + (at.get("Mum")?.x ?? 0)) / 2);
    expect(at.get("Baby")?.x).toBe(at.get("Kid")?.x);
    const spots = layout.nodes.map((p) => `${String(p.x)}:${String(p.row)}`);
    expect(new Set(spots).size).toBe(spots.length);
    expect(Math.min(...layout.nodes.map((p) => p.x))).toBe(0);
    expect(layout).toMatchObject({ width: 2, minRow: -2, maxRow: 1 });
    // Every line joins a person to one drawn in the next row.
    const keys = new Map(layout.nodes.map((p) => [p.node.key, p]));
    for (const p of layout.nodes.filter((q) => q.from)) {
      const from = keys.get(p.from ?? "");
      expect(from).toBeDefined();
      expect(Math.abs(p.row - (from?.row ?? 0))).toBe(1);
    }
  });
});

describe("problems", () => {
  it("are none for an ordinary family", () => {
    expect(familyProblems(new FamilyIndex(FAMILY))).toEqual([]);
  });

  it("identify an impossible biological cycle and name the chain", () => {
    const problems = familyProblems(
      new FamilyIndex({
        people: [person("a", "Cal"), person("b", "Ada"), person("c", "Ben"), person("d", "Dee")],
        links: [link("b", "c"), link("c", "a"), link("a", "b"), link("d", "a")],
      }),
    );
    expect(problems).toEqual([
      {
        kind: "biological_cycle",
        severity: "danger",
        personIds: ["b", "c", "a"],
        message:
          "Impossible ancestry: Ada is their own biological ancestor (Ada → Ben → Cal → Ada, each a biological parent of the next).",
      },
    ]);
  });

  it("note a loop through adoptive links without calling it impossible", () => {
    const problems = familyProblems(
      new FamilyIndex({
        people: ["A", "B", "C"].map((id) => person(id)),
        links: [link("A", "B"), link("B", "C"), link("C", "A", "parent_other")],
      }),
    );
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "mixed_cycle",
        severity: "notice",
        message:
          "Ancestry loop through adoptive or other parents: A → B → C → A. Each person is shown once in a tree.",
      }),
    ]);
  });

  it("note more than two biological parents, but not adoptive ones", () => {
    const problems = familyProblems(
      new FamilyIndex({
        people: ["Kid", "P1", "P2", "P3", "Foster"].map((id) => person(id)),
        links: [
          link("P1", "Kid"),
          link("P2", "Kid"),
          link("P3", "Kid"),
          link("Foster", "Kid", "parent_other"),
        ],
      }),
    );
    expect(problems.map((p) => p.message)).toEqual([
      "Kid has 3 biological parents: P1, P2 and P3.",
    ]);
  });
});

it("writes life years", () => {
  expect(lifeYears({ born: "1850", died: "1910" })).toBe("1850 – 1910");
  expect(lifeYears({ born: "c. 312 TA", died: null })).toBe("b. c. 312 TA");
  expect(lifeYears({ born: null, died: "1910" })).toBe("d. 1910");
  expect(lifeYears({ born: null, died: null })).toBe("");
});
