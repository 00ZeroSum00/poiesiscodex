import { describe, expect, it } from "vitest";
import { diffParagraphs } from "@/shared/text/diff.ts";

describe("paragraph diff", () => {
  it("marks unchanged, removed and added paragraphs in order", () => {
    expect(diffParagraphs(["a", "b", "c"], ["a", "x", "c", "d"])).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "x" },
      { kind: "same", text: "c" },
      { kind: "added", text: "d" },
    ]);
  });

  it("handles empty sides and identical versions", () => {
    expect(diffParagraphs([], ["a"])).toEqual([{ kind: "added", text: "a" }]);
    expect(diffParagraphs(["a"], [])).toEqual([{ kind: "removed", text: "a" }]);
    expect(diffParagraphs(["a", "b"], ["a", "b"]).every((part) => part.kind === "same")).toBe(true);
  });

  it("keeps the longest common run when paragraphs move", () => {
    const parts = diffParagraphs(["1", "2", "3", "4"], ["2", "3", "4", "1"]);
    expect(parts.filter((part) => part.kind === "same").map((part) => part.text)).toEqual([
      "2",
      "3",
      "4",
    ]);
    expect(parts.filter((part) => part.kind !== "same")).toHaveLength(2);
  });

  it("stays usable on large scenes", () => {
    const before = Array.from({ length: 1500 }, (_, i) => `p${String(i)}`);
    const after = [...before.slice(0, 700), "new", ...before.slice(700)];
    const parts = diffParagraphs(before, after);
    expect(parts.filter((part) => part.kind === "added")).toEqual([{ kind: "added", text: "new" }]);
  });
});
