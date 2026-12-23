import { describe, expect, it } from "vitest";
import { can, type Actor } from "@/server/permissions/index.ts";
import { defaultCrop, validateCrop } from "@/server/services/assets/images.ts";
import {
  evenRanks,
  needsRebalance,
  placeholderRank,
  rankBetween,
} from "@/server/services/library/ranks.ts";
import { assetDir } from "@/server/services/assets/storage.ts";
import { libraryQuerySchema, novelCreateSchema } from "@/shared/schemas/library.ts";

const W1 = "0190a0a0-0000-7000-8000-000000000001";
const W2 = "0190a0a0-0000-7000-8000-000000000002";
const actor = (role: "owner" | "editor" | "viewer", workspaceId = W1): Actor => ({
  userId: "u",
  role: role === "owner" ? "owner" : "member",
  sessionId: "s",
  workspace: { id: workspaceId, role },
});
const novel = (workspaceId: string) => ({ type: "novel" as const, id: "n", workspaceId });

describe("library permissions (FND-009)", () => {
  it("members read, owners and editors write, only owners purge", () => {
    expect(can(actor("viewer"), "library.read", novel(W1))).toBe(true);
    expect(can(actor("viewer"), "library.write", novel(W1))).toBe(false);
    expect(can(actor("editor"), "library.write", novel(W1))).toBe(true);
    expect(can(actor("editor"), "library.purge", novel(W1))).toBe(false);
    expect(can(actor("owner"), "library.purge", novel(W1))).toBe(true);
  });

  it("nothing in another workspace, whatever the role", () => {
    for (const action of ["library.read", "library.write", "library.purge"] as const) {
      expect(can(actor("owner", W2), action, novel(W1))).toBe(false);
    }
    expect(can(actor("owner", W2), "asset.read", { type: "asset", id: "a", workspaceId: W1 })).toBe(
      false,
    );
    expect(
      can({ ...actor("owner"), workspace: null }, "library.read", { type: "workspace", id: W1 }),
    ).toBe(false);
  });

  it("asset actions only apply to assets", () => {
    expect(can(actor("owner"), "asset.read", novel(W1))).toBe(false);
    expect(can(actor("owner"), "library.read", { type: "asset", id: "a", workspaceId: W1 })).toBe(
      false,
    );
  });
});

describe("ranks (ADR-009)", () => {
  it("generates keys that sort byte-wise in order", () => {
    const a = rankBetween(null, null);
    const b = rankBetween(a, null);
    const between = rankBetween(a, b);
    const sorted = [b, between, a].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    expect(sorted).toEqual([a, between, b]);
  });

  it("repeated inserts at the front grow keys slowly; rebalancing restores short keys", () => {
    let first = rankBetween(null, null);
    for (let index = 0; index < 200; index += 1) first = rankBetween(null, first);
    expect(first.length).toBeLessThan(8);
    let squeezed = rankBetween(null, null);
    const top = rankBetween(squeezed, null);
    for (let index = 0; index < 200; index += 1) squeezed = rankBetween(squeezed, top);
    expect(needsRebalance(squeezed)).toBe(true);
    expect(evenRanks(500).every((rank) => !needsRebalance(rank))).toBe(true);
  });

  it("placeholders pass the database rank format", () => {
    expect(placeholderRank("0190a0a0-0000-7000-8000-000000000001")).toMatch(/^[0-9A-Za-z]{1,64}$/);
  });
});

describe("cover crop (LIB-002)", () => {
  it("defaults to the largest centred 2:3 rectangle", () => {
    expect(defaultCrop(1200, 1200)).toEqual({ x: 200, y: 0, width: 800, height: 1200 });
    expect(defaultCrop(600, 1200)).toEqual({ x: 0, y: 150, width: 600, height: 900 });
    expect(defaultCrop(600, 900)).toEqual({ x: 0, y: 0, width: 600, height: 900 });
  });

  it("rejects crops outside the image or not 2:3", () => {
    expect(() => {
      validateCrop({ x: 0, y: 0, width: 400, height: 600 }, 400, 600);
    }).not.toThrow();
    expect(() => {
      validateCrop({ x: 1, y: 0, width: 400, height: 600 }, 400, 600);
    }).toThrow(/outside/);
    expect(() => {
      validateCrop({ x: 0, y: 0, width: 400, height: 400 }, 400, 600);
    }).toThrow(/2:3/);
  });
});

describe("asset paths (FND-021)", () => {
  it("are built from UUIDs only and stay inside the root", () => {
    const root = process.platform === "win32" ? "C:\\assets" : "/assets";
    expect(assetDir(W1, W2, root)).toContain(W2);
    expect(() => assetDir("../../etc", W2, root)).toThrow();
    expect(() => assetDir(W1, "..", root)).toThrow();
  });
});

describe("library contracts", () => {
  it("query defaults and bounds", () => {
    expect(libraryQuerySchema.parse({})).toMatchObject({
      show: "active",
      sort: "manual",
      limit: 100,
    });
    expect(libraryQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(libraryQuerySchema.safeParse({ extra: "x" }).success).toBe(false);
  });

  it("trims titles and refuses blank ones", () => {
    expect(novelCreateSchema.parse({ title: "  Spaced  " }).title).toBe("Spaced");
    expect(novelCreateSchema.safeParse({ title: "   " }).success).toBe(false);
  });
});
