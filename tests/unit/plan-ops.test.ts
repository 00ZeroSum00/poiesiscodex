import { describe, expect, it } from "vitest";
import {
  applyMove,
  describePosition,
  filterStructure,
  numbering,
  stepTarget,
} from "@/features/plan/structure-ops.ts";
import type { SceneDto, StructureDto } from "@/shared/schemas/structure.ts";

// Client-side structure helpers (PLN-005, PLN-012, PLN-019): keyboard move targets and the
// optimistic move must agree with the server's ordering rules.

function scene(id: string, chapterId: string, extra: Partial<SceneDto> = {}): SceneDto {
  return {
    id,
    chapterId,
    title: id,
    subtitle: "",
    summary: "",
    status: "planned",
    povCharacter: "",
    povEntryId: null,
    aiExcluded: false,
    labelIds: [],
    referenceIds: [],
    version: 1,
    archivedAt: null,
    wordCount: 0,
    ...extra,
  };
}

function fixture(): StructureDto {
  const chapter = (id: string, actId: string, scenes: string[]) => ({
    id,
    actId,
    title: "",
    subtitle: "",
    summary: "",
    version: 1,
    archivedAt: null,
    scenes: scenes.map((s) => scene(s, id)),
  });
  return {
    novelId: "n",
    labels: [],
    acts: [
      {
        id: "a1",
        title: "",
        summary: "",
        version: 1,
        archivedAt: null,
        chapters: [chapter("c1", "a1", ["s1", "s2", "s3"]), chapter("c2", "a1", [])],
      },
      {
        id: "a2",
        title: "Finale",
        summary: "",
        version: 1,
        archivedAt: null,
        chapters: [chapter("c3", "a2", ["s4"])],
      },
    ],
  };
}

const order = (s: StructureDto) =>
  s.acts.map((a) =>
    a.chapters.map((c) => `${c.id}:${c.scenes.map((x) => x.id).join(",")}`).join(" | "),
  );

describe("stepTarget + applyMove", () => {
  it("moves within a chapter by swapping neighbours", () => {
    const s = fixture();
    const down = stepTarget(s, "scene", "s1", 1);
    expect(down).toEqual({ parentId: "c1", afterId: "s2" });
    expect(order(applyMove(s, "scene", "s1", down ?? { parentId: "", afterId: null }))[0]).toBe(
      "c1:s2,s1,s3 | c2:",
    );
    expect(stepTarget(s, "scene", "s2", -1)).toEqual({ parentId: "c1", afterId: null });
    expect(stepTarget(s, "scene", "s3", -1)).toEqual({ parentId: "c1", afterId: "s1" });
  });

  it("crosses into the next chapter (start) or previous chapter (end), even empty ones and across acts", () => {
    const s = fixture();
    expect(stepTarget(s, "scene", "s3", 1)).toEqual({ parentId: "c2", afterId: null });
    expect(stepTarget(s, "scene", "s4", -1)).toEqual({ parentId: "c2", afterId: null });
    expect(stepTarget(s, "scene", "s1", -1)).toBeNull();
    expect(stepTarget(s, "scene", "s4", 1)).toBeNull();
    const moved = applyMove(s, "scene", "s4", { parentId: "c1", afterId: "s3" });
    expect(order(moved)).toEqual(["c1:s1,s2,s3,s4 | c2:", "c3:"]);
    expect(moved.acts[0]?.chapters[0]?.scenes[3]?.chapterId).toBe("c1");
  });

  it("moves chapters across acts and acts within the novel", () => {
    const s = fixture();
    expect(stepTarget(s, "chapter", "c2", 1)).toEqual({ parentId: "a2", afterId: null });
    expect(stepTarget(s, "act", "a1", -1)).toBeNull();
    expect(stepTarget(s, "act", "a2", -1)).toEqual({ parentId: "n", afterId: null });
    const acts = applyMove(s, "act", "a2", { parentId: "n", afterId: null });
    expect(acts.acts.map((a) => a.id)).toEqual(["a2", "a1"]);
  });
});

describe("numbering, positions and filters", () => {
  it("numbers acts and chapters in story order and describes positions", () => {
    const s = fixture();
    const numbers = numbering(s);
    expect(numbers.chapters.get("c3")).toBe(3);
    expect(describePosition(s, "scene", "s2")).toBe("Chapter 1, position 2 of 3");
    expect(describePosition(s, "chapter", "c3")).toBe("Finale, position 1 of 1");
  });

  it("filters scenes by text, label and status, keeping their containers", () => {
    const s = fixture();
    const first = s.acts[0]?.chapters[0];
    if (!first) throw new Error("fixture");
    first.scenes[1] = scene("s2", "c1", {
      summary: "The lighthouse goes dark",
      status: "drafted",
      labelIds: ["L"],
    });
    expect(order(filterStructure(s, { query: "LIGHTHOUSE", labelId: null, status: null }))).toEqual(
      ["c1:s2"],
    );
    expect(order(filterStructure(s, { query: "", labelId: "L", status: null }))).toEqual(["c1:s2"]);
    expect(order(filterStructure(s, { query: "", labelId: null, status: "final" }))).toEqual([]);
    // An act whose title matches keeps all its contents.
    expect(order(filterStructure(s, { query: "finale", labelId: null, status: null }))).toEqual([
      "c3:s4",
    ]);
  });
});

describe("drag and drop targets", () => {
  it("drops before or after a sibling, or at the end of a container", async () => {
    const { dropOnNode, dropIntoParent } = await import("@/features/plan/structure-ops.ts");
    const s = fixture();
    expect(dropOnNode(s, "scene", "s3", "s1", "before")).toEqual({ parentId: "c1", afterId: null });
    expect(dropOnNode(s, "scene", "s1", "s3", "before")).toEqual({ parentId: "c1", afterId: "s2" });
    expect(dropOnNode(s, "scene", "s1", "s4", "after")).toEqual({ parentId: "c3", afterId: "s4" });
    expect(dropOnNode(s, "scene", "s1", "s1", "after")).toBeNull();
    expect(dropIntoParent(s, "scene", "s4", "c2")).toEqual({ parentId: "c2", afterId: null });
    expect(dropIntoParent(s, "scene", "s1", "c1")).toEqual({ parentId: "c1", afterId: "s3" });
  });
});
