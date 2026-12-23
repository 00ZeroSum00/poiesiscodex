import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES } from "@/server/services/structure/builtin-templates.ts";
import {
  moveSchema,
  sceneUpdateSchema,
  splitSchema,
  templateBodySchema,
  templateIdSchema,
  TEMPLATE_LIMITS,
} from "@/shared/schemas/structure.ts";

// Contracts and built-in data for story structure (PLN-005, PLN-018, PLN-020).

describe("built-in outline templates", () => {
  it("are valid template bodies with unique ids and original, non-empty descriptions", () => {
    const ids = BUILTIN_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const template of BUILTIN_TEMPLATES) {
      expect(templateBodySchema.safeParse(template.body).success, template.id).toBe(true);
      expect(templateIdSchema.safeParse(template.id).success).toBe(true);
      expect(template.description.length).toBeGreaterThan(10);
    }
  });
});

describe("template limits", () => {
  it("refuse a template with too many scenes in total", () => {
    const chapter = { title: "", scenes: Array.from({ length: 200 }, () => ({ title: "s" })) };
    const act = { title: "", chapters: Array.from({ length: 11 }, () => chapter) };
    expect(TEMPLATE_LIMITS.scenes).toBeLessThan(11 * 200);
    expect(templateBodySchema.safeParse({ acts: [act] }).success).toBe(false);
  });
});

describe("structure request contracts", () => {
  const id = "0190a000-0000-7000-8000-000000000001";

  it("a move needs a version and an explicit position (null means first)", () => {
    expect(moveSchema.safeParse({ expectedVersion: 1, afterId: null }).success).toBe(true);
    expect(moveSchema.safeParse({ expectedVersion: 1, parentId: id, afterId: id }).success).toBe(
      true,
    );
    expect(moveSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(moveSchema.safeParse({ afterId: null }).success).toBe(false);
    expect(moveSchema.safeParse({ expectedVersion: 0, afterId: null }).success).toBe(false);
  });

  it("a scene update must change something and cannot repeat a label", () => {
    expect(sceneUpdateSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(sceneUpdateSchema.safeParse({ expectedVersion: 1, labelIds: [id, id] }).success).toBe(
      false,
    );
    expect(sceneUpdateSchema.safeParse({ expectedVersion: 1, aiExcluded: true }).success).toBe(
      true,
    );
  });

  it("a split names the child to split before", () => {
    expect(splitSchema.safeParse({ expectedVersion: 1, atId: id }).success).toBe(true);
    expect(splitSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
  });
});
