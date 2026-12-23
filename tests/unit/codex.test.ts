import { describe, expect, it } from "vitest";
import { checkNote } from "@/shared/editor/schema.ts";
import {
  detectMentions,
  excerptAround,
  normalizeTerm,
  pluralForms,
  splitExcerpt,
  type MatchRule,
} from "@/shared/codex/mentions.ts";
import {
  compareStory,
  resolveStoryState,
  type AnchorState,
  type ProgressionInput,
  type StoryPosition,
} from "@/shared/codex/story-state.ts";

const rule = (entryId: string, terms: string[], extra: Partial<MatchRule> = {}): MatchRule => ({
  entryId,
  terms,
  exclusions: [],
  caseSensitive: false,
  pluralize: false,
  ...extra,
});

const found = (text: string, rules: MatchRule[]) =>
  detectMentions(text, rules).map((m) => [m.text, m.entryIds.join("+")]);

describe("mention detection (CDX-009)", () => {
  it("matches names and aliases case-insensitively on word boundaries", () => {
    expect(
      found("Mira met the captain. MIRA laughed; Admiral smiled.", [
        rule("mira", ["Mira", "the captain"]),
        rule("ad", ["Admira"]),
      ]),
    ).toEqual([
      ["Mira", "mira"],
      ["the captain", "mira"],
      ["MIRA", "mira"],
    ]);
  });

  it("keeps original offsets through accents, NFD text and collapsed spaces", () => {
    const text = "Céline and  Lady \t Mira walked.";
    const result = detectMentions(text, [rule("c", ["Céline"]), rule("m", ["Lady Mira"])]);
    expect(result.map((m) => text.slice(m.start, m.end))).toEqual(["Céline", "Lady \t Mira"]);
  });

  it("never matches across a line break", () => {
    expect(found("Lady\nMira", [rule("m", ["Lady Mira"])])).toEqual([]);
  });

  it("respects case sensitivity per entry", () => {
    const rules = [rule("rose", ["Rose"], { caseSensitive: true })];
    expect(found("Rose picked a rose.", rules)).toEqual([["Rose", "rose"]]);
  });

  it("finds English plurals and possessives when enabled", () => {
    expect(pluralForms("guard")).toEqual(["guards", "guardes"]);
    expect(pluralForms("ally")).toEqual(["allys", "allyes", "allies"]);
    const rules = [
      rule("g", ["Guard"], { pluralize: true }),
      rule("a", ["ally"], { pluralize: true }),
    ];
    expect(found("The guards and her allies; the guard's spear.", rules)).toEqual([
      ["guards", "g"],
      ["allies", "a"],
      ["guard", "g"],
    ]);
    expect(found("The guards.", [rule("g", ["Guard"])])).toEqual([]);
  });

  it("drops an entry's matches inside its exclusion phrases", () => {
    const rules = [rule("rose", ["Rose"], { exclusions: ["rose garden"] })];
    expect(found("Rose walked in the rose garden.", rules)).toEqual([["Rose", "rose"]]);
  });

  it("prefers the longest overlapping match", () => {
    const rules = [rule("mira", ["Mira"]), rule("stone", ["Mira Stone"])];
    expect(found("Mira Stone and Mira.", rules)).toEqual([
      ["Mira Stone", "stone"],
      ["Mira", "mira"],
    ]);
  });

  it("reports a shared alias as a candidate for every entry, never a guess", () => {
    const rules = [rule("mira", ["Mira", "the Guard"]), rule("tomas", ["Tomas", "the guard"])];
    expect(found("The guard spoke to Tomas.", rules)).toEqual([
      ["The guard", "mira+tomas"],
      ["Tomas", "tomas"],
    ]);
  });

  it("normalises terms for storage and duplicate checks", () => {
    expect(normalizeTerm("  Lady   MIRA ")).toBe("lady mira");
    expect(normalizeTerm("Céline")).toBe("céline");
    expect(normalizeTerm("Mira", false)).toBe("Mira");
  });

  it("builds one-line excerpts around a match", () => {
    const text = `${"word ".repeat(40)}Mira\nsmiled ${"end ".repeat(40)}`;
    const at = text.indexOf("Mira");
    const parts = splitExcerpt(excerptAround(text, at, at + 4));
    expect(parts.match).toBe("Mira");
    expect(parts.before.startsWith("…")).toBe(true);
    expect(parts.after).toContain(" smiled");
    expect(parts.after.endsWith("…")).toBe(true);
  });
});

describe("note schema (ADR-057)", () => {
  it("accepts formatting and refuses manuscript-only nodes and unsafe links", () => {
    const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    expect(checkNote({ type: "doc", content: [p("Hello")] }).ok).toBe(true);
    expect(
      checkNote({ type: "doc", content: [{ type: "sceneBeat", attrs: { id: "x" } }] }).ok,
    ).toBe(false);
    const link = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "x",
              marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
            },
          ],
        },
      ],
    };
    expect(checkNote(link).ok).toBe(false);
  });
});

// ---- The Mira fixture (MP§8, CDX-021) ----------------------------------------------------

const text = (value: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
});
const words = (doc: { content?: unknown[] }) =>
  JSON.stringify(doc.content ?? [])
    .match(/"text":"([^"]*)"/g)
    ?.map((s) => s.slice(8, -1)) ?? [];

/** Book 1 has 15 scenes in one chapter; book 2 follows it in the series. */
function pos(book: string, scene: number): StoryPosition {
  return { book, act: "a0", chapter: "c0", scene: `s${String(scene).padStart(2, "0")}` };
}

describe("story state: the Mira fixture (CDX-014, CDX-021)", () => {
  const base = { description: text("Mira is a palace guard."), fields: { rank: "Guard" } };
  const progressions: ProgressionInput[] = [
    {
      id: "exile",
      sequence: 1,
      operation: "replace",
      fieldId: null,
      value: text("Mira is an exile."),
      anchorSceneId: "b1s05",
      archived: false,
    },
    {
      id: "rank-none",
      sequence: 2,
      operation: "field",
      fieldId: "rank",
      value: "None",
      anchorSceneId: "b1s05",
      archived: false,
    },
    {
      id: "captain",
      sequence: 3,
      operation: "replace",
      fieldId: null,
      value: text("Mira is a captain."),
      anchorSceneId: "b1s12",
      archived: false,
    },
    {
      id: "rank-captain",
      sequence: 4,
      operation: "field",
      fieldId: "rank",
      value: "Captain",
      anchorSceneId: "b1s12",
      archived: false,
    },
    {
      id: "book2-scar",
      sequence: 5,
      operation: "append",
      fieldId: null,
      value: text("She has a scar."),
      anchorSceneId: "b2s03",
      archived: false,
    },
  ];
  const anchors = (overrides: Record<string, AnchorState> = {}) =>
    new Map<string, AnchorState>([
      ["b1s05", { ok: true, position: pos("b1", 5) }],
      ["b1s12", { ok: true, position: pos("b1", 12) }],
      ["b2s03", { ok: true, position: pos("b2", 3) }],
      ...Object.entries(overrides),
    ]);
  const liveFields = new Set(["rank"]);
  const at = (target: StoryPosition, map = anchors(), options: { inclusive?: boolean } = {}) =>
    resolveStoryState(base, progressions, map, target, { liveFields, ...options });

  it("scene 4: guard only", () => {
    const result = at(pos("b1", 4));
    expect(words(result.state.description)).toEqual(["Mira is a palace guard."]);
    expect(result.state.fields).toEqual({ rank: "Guard" });
    expect(result.later).toEqual(["exile", "rank-none", "captain", "rank-captain", "book2-scar"]);
  });

  it("scene 5: exile (inclusive by default), and still guard when exclusive", () => {
    expect(words(at(pos("b1", 5)).state.description)).toEqual(["Mira is an exile."]);
    expect(at(pos("b1", 5)).state.fields).toEqual({ rank: "None" });
    expect(words(at(pos("b1", 5), anchors(), { inclusive: false }).state.description)).toEqual([
      "Mira is a palace guard.",
    ]);
  });

  it("scene 12: captain; book 2 events stay out of book 1", () => {
    const result = at(pos("b1", 12));
    expect(words(result.state.description)).toEqual(["Mira is a captain."]);
    expect(result.state.fields).toEqual({ rank: "Captain" });
    expect(result.applied).not.toContain("book2-scar");
    expect(words(at(pos("b1", 15)).state.description)).toEqual(["Mira is a captain."]);
  });

  it("book 2: earlier books' changes apply, then book 2's own", () => {
    expect(words(at(pos("b2", 2)).state.description)).toEqual(["Mira is a captain."]);
    expect(words(at(pos("b2", 3)).state.description)).toEqual([
      "Mira is a captain.",
      "She has a scar.",
    ]);
  });

  it("state follows the story when scenes are reordered", () => {
    // Scene "b1s12" moved before scene 5: now captain first, exile later.
    const moved = anchors({ b1s12: { ok: true, position: pos("b1", 3) } });
    expect(words(at(pos("b1", 4), moved).state.description)).toEqual(["Mira is a captain."]);
    expect(at(pos("b1", 4), moved).state.fields).toEqual({ rank: "Captain" });
    expect(words(at(pos("b1", 6), moved).state.description)).toEqual(["Mira is an exile."]);
  });

  it("archived and out-of-scope anchors are excluded with a warning", () => {
    const map = anchors({
      b1s05: { ok: false, reason: "anchor_archived" },
      b2s03: { ok: false, reason: "anchor_out_of_scope" },
    });
    const result = at(pos("b2", 9), map);
    expect(words(result.state.description)).toEqual(["Mira is a captain."]);
    expect(result.warnings).toEqual([
      { progressionId: "exile", reason: "anchor_archived" },
      { progressionId: "rank-none", reason: "anchor_archived" },
      { progressionId: "book2-scar", reason: "anchor_out_of_scope" },
    ]);
  });

  it("updates to a deleted field are excluded, same-scene updates are flagged", () => {
    const extra: ProgressionInput = {
      id: "rank-again",
      sequence: 6,
      operation: "field",
      fieldId: "rank",
      value: "Major",
      anchorSceneId: "b1s12",
      archived: false,
    };
    const result = resolveStoryState(base, [...progressions, extra], anchors(), pos("b1", 12), {
      liveFields,
    });
    expect(result.state.fields).toEqual({ rank: "Major" });
    expect(result.warnings).toEqual([
      { progressionId: "rank-again", reason: "same_field_same_scene" },
    ]);
    const noField = resolveStoryState(base, progressions, anchors(), pos("b1", 12), {
      liveFields: new Set(),
    });
    expect(noField.state.fields).toEqual({ rank: "Guard" });
    expect(noField.warnings.map((w) => w.reason)).toEqual(["field_missing", "field_missing"]);
  });

  it("never changes its inputs", () => {
    const copy = structuredClone({ base, progressions });
    at(pos("b2", 9));
    expect({ base, progressions }).toEqual(copy);
  });

  it("orders by book, act, chapter, scene", () => {
    expect(compareStory(pos("b1", 12), pos("b2", 1))).toBeLessThan(0);
    expect(compareStory({ ...pos("b1", 1), act: "a1" }, pos("b1", 9))).toBeGreaterThan(0);
    expect(compareStory(pos("", 1), pos("", 1))).toBe(0);
  });
});
