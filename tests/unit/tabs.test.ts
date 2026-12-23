import { describe, expect, it } from "vitest";
import {
  addTab,
  closedMessage,
  moveTab,
  neighbour,
  placeTab,
  readTabs,
  removeTab,
  TABS_MAX,
  tabsQuerySchema,
  type WorkingTab,
} from "@/shared/tabs.ts";

// The rules of working tabs (UI-016, ADR-151).

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scene = (n: number): WorkingTab => ({ kind: "scene", id: id(n) });
const order = (tabs: WorkingTab[]) => tabs.map((tab) => Number(tab.id.slice(-12)));

describe("working tabs", () => {
  const three = [scene(1), scene(2), scene(3)];

  it("adds after the tab in front, once, and not beyond the limit", () => {
    expect(order(addTab(three, scene(4), scene(1)))).toEqual([1, 4, 2, 3]);
    expect(order(addTab(three, scene(4)))).toEqual([1, 2, 3, 4]);
    expect(addTab(three, scene(2))).toBe(three);
    // The same id of another kind is another item.
    expect(addTab(three, { kind: "entry", id: id(2) })).toHaveLength(4);
    const full = Array.from({ length: TABS_MAX }, (_, i) => scene(i + 1));
    expect(addTab(full, scene(99))).toBe(full);
  });

  it("shows the next tab when one closes, else the one before", () => {
    expect(neighbour(three, scene(2))).toEqual(scene(3));
    expect(neighbour(three, scene(3))).toEqual(scene(2));
    expect(neighbour([scene(1)], scene(1))).toBeNull();
    expect(order(removeTab(three, scene(2)))).toEqual([1, 3]);
  });

  it("moves a tab and keeps its place in the text", () => {
    const placed = placeTab(three, scene(3), { top: 120, pos: 7 });
    const moved = moveTab(placed, scene(3), 0);
    expect(order(moved)).toEqual([3, 1, 2]);
    expect(moved[0]?.place).toEqual({ top: 120, pos: 7 });
    expect(moveTab(three, scene(1), 0)).toBe(three);
    expect(order(moveTab(three, scene(1), 99))).toEqual([2, 3, 1]);
  });

  it("reads back what it stored, and nothing that isn't a tab", () => {
    const stored = JSON.stringify([
      { ...scene(1), place: { top: 5 } },
      scene(1),
      { kind: "scene", id: "../../settings" },
      { kind: "page", id: id(2) },
      { ...scene(3), title: "Not kept" },
      null,
    ]);
    expect(readTabs(stored)).toEqual([{ ...scene(1), place: { top: 5 } }, scene(3)]);
    for (const bad of [null, "", "{", "{}", '"text"']) expect(readTabs(bad)).toEqual([]);
  });

  it("asks the server for a limited list of ids", () => {
    expect(tabsQuerySchema.parse({ items: `scene:${id(1)},chat:${id(2)}` }).items).toEqual([
      scene(1),
      { kind: "chat", id: id(2) },
    ]);
    expect(tabsQuerySchema.safeParse({ items: "scene:x" }).success).toBe(false);
    expect(tabsQuerySchema.safeParse({ items: `novel:${id(1)}` }).success).toBe(false);
    const many = Array.from({ length: TABS_MAX + 1 }, (_, i) => `scene:${id(i)}`).join(",");
    expect(tabsQuerySchema.safeParse({ items: many }).success).toBe(false);
  });

  it("says why a tab closed", () => {
    expect(closedMessage("entry", "Mira", "trash")).toBe(
      "“Mira” is in the trash, so its tab is closed",
    );
    expect(closedMessage("musing", "", "gone")).toMatch(/^A musing isn’t in this novel/);
  });
});
