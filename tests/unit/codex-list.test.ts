import { describe, expect, it } from "vitest";
import { groupEntries } from "@/features/codex/codex-sidebar.tsx";
import type { EntrySummaryDto } from "@/shared/schemas/codex.ts";

// Grouping of the Codex list (CDX-017).

function entry(name: string, extra: Partial<EntrySummaryDto>): EntrySummaryDto {
  return {
    id: name,
    type: "character",
    name,
    category: "",
    scope: { kind: "novel", id: "n1", title: "Book" },
    color: null,
    thumbnail: null,
    aliases: [],
    tagIds: [],
    aiVisibility: "detected",
    wordCount: 0,
    version: 1,
    archivedAt: null,
    deletedAt: null,
    ...extra,
  };
}

const items = [
  entry("Mira", { tagIds: ["t1", "t2"], category: "Lead" }),
  entry("Harbour", { type: "location", tagIds: ["t2"] }),
  entry("Lamp", { type: "item" }),
];
const tags = [
  { id: "t1", name: "Family", color: "madder" as const, version: 1 },
  { id: "t2", name: "Act one", color: "moss" as const, version: 1 },
];

const names = (groups: ReturnType<typeof groupEntries>) =>
  groups.map(([group, list]) => `${group}: ${list.map((item) => item.name).join(", ")}`);

describe("groupEntries", () => {
  it("groups by type in the fixed type order", () => {
    expect(names(groupEntries(items, "type", []))).toEqual([
      "Characters: Mira",
      "Locations: Harbour",
      "Items: Lamp",
    ]);
  });
  it("groups by category, uncategorised last", () => {
    expect(names(groupEntries(items, "category", []))).toEqual([
      "Lead: Mira",
      "No category: Harbour, Lamp",
    ]);
  });
  it("lists an entry under each of its tags, untagged last", () => {
    expect(names(groupEntries(items, "tag", tags))).toEqual([
      "Act one: Mira, Harbour",
      "Family: Mira",
      "No tags: Lamp",
    ]);
  });
});
