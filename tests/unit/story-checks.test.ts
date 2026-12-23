import { describe, expect, it } from "vitest";
import {
  readAnswer,
  sameFinding,
  verifyClaims,
  type QuotableSource,
} from "@/server/ai/checks/answer.ts";
import { EvidenceIndex } from "@/server/ai/checks/evidence.ts";
import { findQuote, plain } from "@/server/ai/checks/quotes.ts";
import {
  CHECK_SYSTEM,
  MAX_REQUESTS_PER_PART,
  planScene,
  roomFor,
  splitText,
  tokensFor,
  type Passage,
  type SourceText,
} from "@/server/ai/checks/requests.ts";
import type { CandidateEntry } from "@/server/ai/context/assemble.ts";
import { CHECK_STORIES } from "../fixtures/story-checks.ts";

// Story checks, the pure parts (P19-02, ADR-148): whatever a model answers, only quotes that are
// in the author's text get through, and an answer that can't be read is never "nothing found".

const cut = (text: string, quote: string) => {
  const range = findQuote(plain(text), quote);
  return range && text.slice(range.start, range.end);
};

describe("finding a quote", () => {
  const text = "“I can’t swim,” Ines said — not   once…\n\nShe had never tried.";

  it("sees through changed quotes, dashes, spaces and capitals, and cuts the author's own text", () => {
    expect(cut(text, `"I can't swim," ines said - not once...`)).toBe(
      "“I can’t swim,” Ines said — not   once…",
    );
    expect(cut(text, "'I can't swim'")).toBe("I can’t swim");
    expect(cut(text, "not once... She had never")).toBe("not   once…\n\nShe had never");
    expect(cut("He [[waited]] there", "he [\u200b[waited]\u200b] there")).toBe(
      "He [[waited]] there",
    );
  });

  it("does not accept changed words, gaps or fragments too short to mean anything", () => {
    expect(cut(text, "Ines cannot swim")).toBeNull();
    expect(cut(text, "I can’t swim … She had never tried")).toBeNull();
    expect(cut(text, "said")).toBeNull();
    expect(cut(text, "")).toBeNull();
    expect(cut(text, "...")).toBeNull();
  });

  it("works for scripts without spaces and letters that change length", () => {
    expect(cut("彼女の目は緑色だった。", "目は緑色")).toBe("目は緑色");
    expect(cut("İstanbul was far, ﬁne sand", "istanbul was far, fine")).toBeNull();
    expect(cut("İstanbul was far, ﬁne sand", "was far, fine sand")).toBe("was far, ﬁne sand");
  });
});

const item = (over: object = {}) => ({
  scene_quote: "her green eyes",
  source: "C1",
  source_quote: "Grey eyes",
  explanation: "Eye colour.",
  conflict: true,
  certainty: "likely",
  ...over,
});

describe("reading an answer", () => {
  it("reads the form asked for, alone or wrapped in other text", () => {
    const good = JSON.stringify({ findings: [item()] });
    for (const answer of [
      good,
      `Sure!\n\`\`\`json\n${good}\n\`\`\`\nAnything else?`,
      `<think>Maybe {"findings": []}?</think>${good}`,
      JSON.stringify([item()]),
      JSON.stringify(item()),
      `{"findings": []}\n\nWait, there is one: ${good}`,
    ]) {
      expect(readAnswer(answer)?.claims, answer).toHaveLength(1);
    }
    expect(readAnswer('{"findings": []}')).toEqual({ claims: [], malformed: 0 });
  });

  it("never takes a missing, cut or strange answer for an empty one", () => {
    const good = JSON.stringify({ findings: [item(), item()] });
    for (const answer of [
      "",
      "I found no contradictions.",
      "{}",
      '{"findings": "none"}',
      '{"result": []}',
      '["C1", "S2"]',
      good.slice(0, -5),
      good.slice(0, 200),
      '{"findings": [{"quote": "x"}]}',
      '<think>{"findings": []}',
      "{".repeat(100_000),
      '[{"a":'.repeat(20_000),
      CHECK_SYSTEM,
    ]) {
      expect(readAnswer(answer), answer.slice(0, 60)).toBeNull();
    }
  });

  it("keeps what is usable and counts the rest; text stays text", () => {
    const read = readAnswer(
      JSON.stringify({
        findings: [
          item({ conflict: "false", certainty: "very" }),
          item({ explanation: `Line\none\u0007 ${"x".repeat(2000)}`, conflict: undefined }),
          { scene_quote: 4 },
          "C1",
        ],
      }),
    );
    expect(read?.malformed).toBe(2);
    expect(read?.claims.map((c) => [c.conflict, c.certainty])).toEqual([
      [false, "unsure"],
      [true, "likely"],
    ]);
    expect(read?.claims[1]?.explanation).toMatch(/^Line one x+$/);
    expect(read?.claims[1]?.explanation.length).toBeLessThanOrEqual(600);
    const many = readAnswer(
      JSON.stringify({ findings: Array.from({ length: 500 }, () => item()) }),
    );
    expect([many?.claims.length, many?.malformed]).toEqual([40, 460]);
  });
});

describe("verifying claims", () => {
  const scene = "She looked up with her green eyes. Rain fell.";
  const sources: QuotableSource[] = [
    { mark: "C1", kind: "entry", id: "ines", text: "Grey eyes, black hair." },
    { mark: "S1", kind: "scene", id: "one", text: "Rain fell on her grey eyes all night." },
  ];
  const verify = (over: object) =>
    verifyClaims(readAnswer(JSON.stringify([item(over)]))?.claims ?? [], scene, sources);

  it("finds the source by the quote when the mark is wrong", () => {
    expect(verify({ source: "[S1]" }).findings[0]).toMatchObject({
      sourceId: "one",
      sourceQuote: "grey eyes",
    });
    expect(verify({ source: "S7", source_quote: "black hair" }).findings[0]?.sourceId).toBe("ines");
  });

  it("leaves out invented quotes, quotes from the wrong side, and what is no contradiction", () => {
    expect(verify({ scene_quote: "her blue eyes" })).toEqual({
      findings: [],
      quote: 1,
      withdrawn: 0,
    });
    expect(verify({ scene_quote: "black hair" }).quote).toBe(1);
    expect(verify({ source_quote: "her green eyes" }).quote).toBe(1);
    expect(verify({ conflict: false })).toEqual({ findings: [], quote: 0, withdrawn: 1 });
    expect(verify({ scene_quote: "Rain fell", source_quote: "rain fell" }).withdrawn).toBe(1);
  });

  it("knows the same finding by where its quotes stand, and a changed text as something new", () => {
    const one = {
      sourceKind: "entry" as const,
      sourceId: "ines",
      sceneQuote: "green eyes",
      sourceQuote: "Grey eyes",
    };
    const wider = { ...one, sceneQuote: "with her green eyes", sourceQuote: "Grey eyes, black" };
    const source = sources[0]?.text ?? "";
    expect(sameFinding(one, wider, scene, source)).toBe(true);
    expect(sameFinding(one, { ...one, sourceId: "other" }, scene, source)).toBe(false);
    expect(sameFinding(one, { ...one, sourceQuote: "black hair" }, scene, source)).toBe(false);
    expect(sameFinding(one, wider, scene.replace("green", "emerald"), source)).toBe(false);
  });
});

const entry = (id: string, over: Partial<CandidateEntry> = {}): CandidateEntry => ({
  id,
  name: id,
  version: 1,
  visibility: "detected",
  text: `${id} (character)`,
  related: [],
  ...over,
});
const rule = (id: string) => ({
  entryId: id,
  terms: [id],
  exclusions: [],
  caseSensitive: false,
  pluralize: false,
});
const scene = (sceneId: string, ...paragraphs: string[]) => ({
  sceneId,
  label: sceneId,
  paragraphs,
  linked: [] as string[],
});

describe("choosing evidence", () => {
  it("offers named entries and earlier passages naming them, the most alike first", () => {
    const index = new EvidenceIndex([rule("Ines"), rule("Tomas")]);
    index.add(
      scene(
        "one",
        "Ines crossed the square.",
        "The harbour lantern burned, Ines saw.",
        "Tomas slept.",
      ),
    );
    const now = scene("two", "Ines lit the harbour lantern.");
    const found = index.for(now, [entry("Ines"), entry("Tomas")])(now.paragraphs[0] ?? "");
    expect(found.entries.map((e) => e.id)).toEqual(["Ines"]);
    expect(found.passages.map((p) => p.text)).toEqual([
      "The harbour lantern burned, Ines saw.",
      "Ines crossed the square.",
    ]);
  });

  it("follows the author's AI settings, also for related entries and linked ones", () => {
    const index = new EvidenceIndex([rule("Ines"), rule("Secret"), rule("Manual")]);
    index.add(scene("one", "Secret met Manual.", "Ines met Secret."));
    const now = { ...scene("two", "Ines, Secret and Manual."), linked: ["Secret", "Manual"] };
    const found = index.for(now, [
      entry("Ines", {
        related: [
          { id: "Secret", kind: "sister" },
          { id: "Manual", kind: "friend" },
        ],
      }),
      entry("Secret", { visibility: "never" }),
      entry("Manual", { visibility: "manual" }),
      entry("World", { visibility: "always" }),
    ])(now.paragraphs[0] ?? "");
    expect(found.entries.map((e) => e.id)).toEqual(["Ines", "World"]);
    expect(found.entries[0]?.text).toBe("Ines (character)\nRelated: Manual (friend)");
    expect(found.passages.map((p) => p.text)).toEqual(["Ines met Secret."]);
  });
});

describe("dividing a scene into requests", () => {
  const budget = { contextToUse: 4096, answer: 1024 };
  const long = (words: number, word = "word") =>
    Array.from({ length: words }, (_, i) => `${word}${String(i)}.`).join(" ");

  it("never goes over the model's context, whatever the sizes, and loses no scene text", () => {
    for (const contextToUse of [2560, 4096, 8192, 16_384]) {
      const size = { contextToUse, answer: contextToUse / 4 };
      for (const make of [
        () => long(3000),
        () => Array.from({ length: 900 }, (_, i) => `緑色の目${String(i)}。`).join(""),
        () => Array.from({ length: 1800 }, (_, i) => String(i)).join("x"),
      ]) {
        const text = make();
        const entries: SourceText[] = ["a", "b", "c"].map((id) => ({
          kind: "entry",
          id,
          label: id,
          text: make(),
        }));
        const passages: Passage[] = Array.from({ length: 50 }, (_, i) => ({
          sceneId: `s${String(i % 5)}`,
          label: "Earlier",
          order: i,
          text: long(60),
          score: i,
        }));
        const plan = planScene(
          { label: "Now", text },
          () => ({ entries, passages, unoffered: 7 }),
          size,
        );
        const parts = [...new Set(plan.requests.map((r) => r.scenePart))];
        expect(parts.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
        for (const r of plan.requests) {
          expect(r.estimate).toBeLessThanOrEqual(contextToUse - size.answer);
          expect(r.sources.length).toBeGreaterThan(0);
        }
        expect(plan.requests.length).toBeLessThanOrEqual(parts.length * MAX_REQUESTS_PER_PART);
        expect(plan.left.passages).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it("marks sources, joins neighbouring passages and shows gaps", () => {
    const passage = (order: number, text: string): Passage => ({
      sceneId: "one",
      label: "One",
      order,
      text,
      score: order,
    });
    const plan = planScene(
      { label: "Two", text: "Ines waits." },
      () => ({
        entries: [{ kind: "entry", id: "ines", label: "Ines", text: "Grey eyes." }],
        passages: [passage(5, "Fifth."), passage(1, "First."), passage(2, "Second.")],
        unoffered: 0,
      }),
      budget,
    );
    expect(plan.requests).toHaveLength(1);
    expect(plan.requests[0]?.sources.map((s) => [s.mark, s.text])).toEqual([
      ["C1", "Grey eyes."],
      ["S1", "First.\n\nSecond.\n\n[…]\n\nFifth."],
    ]);
    const user = plan.requests[0]?.messages[1]?.content ?? "";
    expect(user).toContain("[[begin source C1 “Ines”]]\nGrey eyes.\n[[end source C1]]");
    expect(user).toContain("[[begin scene “Two”]]\nInes waits.\n[[end scene]]");
  });

  it("asks nothing when there is nothing to compare", () => {
    const none = () => ({ entries: [], passages: [], unoffered: 0 });
    expect(planScene({ label: "Two", text: "Rain." }, none, budget).requests).toEqual([]);
  });

  it("splits at paragraphs, then sentences, and counts wide scripts as more", () => {
    expect(splitText("One.\n\nTwo.", 100)).toEqual(["One.\n\nTwo."]);
    expect(splitText("One is here. Two is here. Three is here.", 9)).toEqual([
      "One is here. Two is here.",
      "Three is here.",
    ]);
    expect(splitText("緑色の目。黒い髪。長い手。", 9)).toEqual(["緑色の目。黒い髪。", "長い手。"]);
    expect(tokensFor("緑色の目")).toBe(4);
    expect(tokensFor("green eyes")).toBe(4);
    expect(roomFor({ contextToUse: 2048, answer: 512 })).toBeGreaterThan(400);
  });

  it("puts every planted passage of the made-up stories before the model with its counterpart", () => {
    // Not how good a model is: whether it gets to see both sides at all.
    const missed: string[] = [];
    for (const story of CHECK_STORIES) {
      const rules = story.codex.map((e) => ({
        ...rule(e.name),
        terms: [e.name, e.name.split(" ")[0] ?? e.name],
      }));
      const index = new EvidenceIndex(rules);
      story.scenes.forEach((s, i) => {
        const here = scene(String(i + 1), ...s.text.split(/\n+/).filter(Boolean));
        const entries = story.codex.map((e) =>
          entry(e.name, {
            text: [
              e.text,
              ...(e.changes ?? []).filter((c) => c.fromScene <= i + 1).map((c) => c.text),
            ].join("\n"),
          }),
        );
        const plan = planScene(
          { label: s.title, text: here.paragraphs.join("\n\n") },
          index.for(here, entries),
          budget,
        );
        const sees = (r: (typeof plan.requests)[number], planted: (typeof story.planted)[number]) =>
          findQuote(plain(r.scenePart), planted.at) !== null &&
          planted.against.some((a) => r.sources.some((x) => findQuote(plain(x.text), a) !== null));
        for (const planted of story.planted.filter((p) => p.scene === i + 1)) {
          if (!plan.requests.some((r) => sees(r, planted)))
            missed.push(`${story.id}/${planted.id}`);
        }
        index.add(here);
      });
    }
    expect(missed).toEqual([]);
  });
});
