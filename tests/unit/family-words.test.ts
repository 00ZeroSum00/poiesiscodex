import { describe, expect, it } from "vitest";
import { buildTree, FamilyIndex, layoutTrees } from "@/shared/genealogy/family.ts";
import {
  FAMILY_CHOICE_GROUPS,
  FAMILY_CHOICES,
  familyChoiceFrom,
  familyCounterpart,
  familyDirectional,
  familyHasWords,
  familyLabel,
  familyLabelFrom,
  relationCreateSchema,
  relationUpdateSchema,
  storedFamilyRole,
  type FamilyRole,
} from "@/shared/schemas/codex.ts";

// Extended family roles and kept words (P17-03, ADR-138): how each choice is stored and read
// from either end, and that only parent links place people in a tree.

describe("family roles and words", () => {
  it("stores younger-side choices as the elder's role and reads them back", () => {
    expect(storedFamilyRole("child_step")).toEqual({ role: "parent_step", younger: true });
    expect(storedFamilyRole("grandchild")).toEqual({ role: "grandparent", younger: true });
    expect(storedFamilyRole("niece_nephew")).toEqual({ role: "aunt_uncle", younger: true });
    expect(storedFamilyRole("married")).toEqual({ role: "married", younger: false });
    for (const choice of FAMILY_CHOICES) {
      const { role, younger } = storedFamilyRole(choice);
      // Seen from the end that chose it, a stored role reads as the choice again.
      expect(familyChoiceFrom(role, !younger)).toBe(choice);
    }
  });

  it("forces one way for elder roles and mutual for the rest", () => {
    const oneWay: FamilyRole[] = [
      "parent_biological",
      "parent_other",
      "parent_step",
      "grandparent",
      "aunt_uncle",
    ];
    const mutual: FamilyRole[] = [
      "partner",
      "engaged",
      "married",
      "divorced",
      "sibling",
      "half_sibling",
      "step_sibling",
      "cousin",
    ];
    for (const role of oneWay) expect(familyDirectional(role), role).toBe(true);
    for (const role of mutual) expect(familyDirectional(role), role).toBe(false);
    expect(familyDirectional("none")).toBeNull();
  });

  it("words each side with its own word", () => {
    expect(familyLabel("child_biological", "masculine")).toBe("Son of");
    expect(familyLabel("child_biological", "feminine")).toBe("Daughter of");
    expect(familyLabel("child_biological")).toBe("Child of");
    expect(familyLabel("sibling", "feminine")).toBe("Sister of");
    expect(familyLabel("step_sibling", "masculine")).toBe("Stepbrother of");
    expect(familyLabel("married", "feminine")).toBe("Wife of");
    expect(familyLabel("divorced", "masculine")).toBe("Ex-husband of");
    expect(familyLabel("aunt_uncle")).toBe("Aunt or uncle of");
    const link = {
      family: "parent_biological",
      sourceWord: "feminine",
      targetWord: "masculine",
    } as const;
    expect(familyLabelFrom(link, true)).toBe("Mother of");
    expect(familyLabelFrom(link, false)).toBe("Son of");
    expect(familyHasWords("cousin")).toBe(false);
    expect(familyHasWords("engaged")).toBe(false);
    expect(familyHasWords("sibling")).toBe(true);
  });

  it("accepts the words in requests, neutral by default, and refuses others", () => {
    const id = "01a29a7d-1a54-7e5a-a209-43db20281f38";
    expect(relationCreateSchema.parse({ targetId: id, family: "sibling" })).toMatchObject({
      word: "neutral",
      otherWord: "neutral",
    });
    expect(relationCreateSchema.safeParse({ targetId: id, word: "bold" }).success).toBe(false);
    expect(
      relationUpdateSchema.safeParse({ expectedVersion: 1, targetWord: "feminine" }).success,
    ).toBe(true);
  });

  it("places only parent links in a tree; siblings, cousins and elders are listed", () => {
    const person = (id: string) => ({
      id,
      name: id,
      type: "character" as const,
      color: null,
      scope: "novel" as const,
      born: null,
      died: null,
    });
    const link = (
      id: string,
      sourceId: string,
      targetId: string,
      family: Exclude<FamilyRole, "none">,
    ) => ({
      id,
      sourceId,
      targetId,
      family,
      sourceWord: "neutral" as const,
      targetWord: "neutral" as const,
    });
    const index = new FamilyIndex({
      people: ["Mum", "Kid", "Sis", "Gran", "Coz", "Step"].map(person),
      links: [
        link("1", "Mum", "Kid", "parent_biological"),
        link("2", "Kid", "Sis", "half_sibling"),
        link("3", "Gran", "Kid", "grandparent"),
        link("4", "Coz", "Kid", "cousin"),
        link("5", "Step", "Kid", "parent_step"),
        link("6", "Mum", "Step", "married"),
      ],
    });
    expect(index.parents.get("Kid")?.map((p) => [p.id, p.role])).toEqual([
      ["Mum", "parent_biological"],
      ["Step", "parent_step"],
    ]);
    expect(index.parents.has("Sis")).toBe(false);
    expect(index.partners.get("Mum")).toEqual(["Step"]);
    expect(index.relatives.map((l) => l.id)).toEqual(["2", "3", "4"]);
  });

  it("groups every choice once in the picker, and pairs each with the other side's view", () => {
    const grouped = FAMILY_CHOICE_GROUPS.flatMap((group) => group.choices);
    expect([...grouped].sort()).toEqual(FAMILY_CHOICES.filter((c) => c !== "none").sort());
    expect(familyCounterpart("child_step")).toBe("parent_step");
    expect(familyCounterpart("aunt_uncle")).toBe("niece_nephew");
    expect(familyCounterpart("half_sibling")).toBe("half_sibling");
    expect(familyCounterpart("none")).toBe("none");
  });

  it("words siblings, partners and other relatives from each person, and lays siblings beside them", () => {
    const person = (id: string) => ({
      id,
      name: id,
      type: "character" as const,
      color: null,
      scope: "novel" as const,
      born: null,
      died: null,
    });
    const link = (
      id: string,
      sourceId: string,
      targetId: string,
      family: Exclude<FamilyRole, "none">,
      sourceWord: "neutral" | "masculine" | "feminine" = "neutral",
      targetWord: "neutral" | "masculine" | "feminine" = "neutral",
    ) => ({ id, sourceId, targetId, family, sourceWord, targetWord });
    const index = new FamilyIndex({
      people: ["Ada", "Ben", "Cal", "Dee", "Eli", "Fen", "Mum"].map(person),
      links: [
        link("1", "Mum", "Ada", "parent_biological", "feminine", "feminine"),
        link("2", "Ada", "Ben", "step_sibling", "feminine", "masculine"),
        link("3", "Cal", "Ada", "sibling", "masculine", "feminine"),
        link("4", "Ada", "Dee", "half_sibling", "feminine", "feminine"),
        link("5", "Ada", "Eli", "married", "feminine", "masculine"),
        link("6", "Fen", "Ada", "divorced", "masculine", "feminine"),
        link("7", "Fen", "Dee", "aunt_uncle", "masculine", "feminine"),
        link("8", "Cal", "Eli", "cousin"),
      ],
    });
    // Full, then half, then step siblings, each worded from Ada.
    expect(index.siblingLinks.get("Ada")?.map((k) => `${k.label} ${k.id}`)).toEqual([
      "Sister of Cal",
      "Half-sister of Dee",
      "Stepsister of Ben",
    ]);
    expect(index.siblingLinks.get("Ben")?.map((k) => `${k.label} ${k.id}`)).toEqual([
      "Stepbrother of Ada",
    ]);
    expect(index.partnerLinks.get("Ada")?.map((k) => `${k.label} ${k.id}`)).toEqual([
      "Wife of Eli",
      "Ex-wife of Fen",
    ]);
    expect(index.otherLinks.get("Dee")?.map((k) => `${k.label} ${k.id}`)).toEqual(["Niece of Fen"]);
    expect(index.otherLinks.get("Eli")?.map((k) => `${k.label} ${k.id}`)).toEqual([
      "Cousin of Cal",
    ]);
    // Siblings don't place anyone: Ada's tree has Mum above, and the siblings beside her.
    expect(index.parents.get("Cal")).toBeUndefined();
    const up = buildTree(index, "Ada", "up", 3);
    const down = buildTree(index, "Ada", "down", 3);
    const layout = layoutTrees(up, down, index.siblingLinks.get("Ada") ?? []);
    const at = (id: string) => layout.nodes.find((n) => n.node.personId === id);
    expect(at("Mum")?.row).toBe(-1);
    const ada = at("Ada");
    expect(ada?.row).toBe(0);
    expect(
      ["Cal", "Dee", "Ben"].map((id) => [at(id)?.row, (at(id)?.x ?? 0) - (ada?.x ?? 0)]),
    ).toEqual([
      [0, 1],
      [0, 2],
      [0, 3],
    ]);
    expect(at("Dee")?.sibling?.role).toBe("half_sibling");
    expect(layout.width).toBe((ada?.x ?? 0) + 4);
  });
});
