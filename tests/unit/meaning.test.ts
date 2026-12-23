import { describe, expect, it } from "vitest";
import { EvidenceIndex } from "@/server/ai/checks/evidence.ts";
import { passageHash, passagesOf } from "@/server/ai/meaning/passages.ts";
import { joinVectors, packVectors, similarity, splitVectors } from "@/server/ai/meaning/vectors.ts";
import { wordingFor } from "@/server/ai/meaning/wording.ts";
import { mockVector } from "@/server/ai/providers/mock-meaning.ts";
import { tokensFor } from "@/server/ai/checks/requests.ts";
import { meaningState, meaningStatusLine, meaningSummary } from "@/shared/search/meaning-words.ts";
import type { MeaningResultDto, MeaningStatusDto } from "@/shared/schemas/meaning.ts";

// Search by meaning, the pure parts (P19-04, ADR-150).

const words = (n: number, tag = "word") =>
  Array.from({ length: n }, (_, i) => `${tag}${String(i)}`).join(" ");

describe("passages", () => {
  it("cover every paragraph once, in order, and stay small in any script", () => {
    const paragraphs = [
      "Short.",
      words(60),
      words(60, "b"),
      words(900, "long"),
      "語".repeat(3000),
      "End.",
    ];
    const passages = passagesOf(paragraphs);
    const covered = new Set<number>();
    for (const p of passages) {
      expect(p.from).toBeLessThan(p.to);
      expect(tokensFor(p.text)).toBeLessThanOrEqual(400);
      for (let i = p.from; i < p.to; i++) covered.add(i);
    }
    expect([...covered]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(
      passages
        .map((p) => p.text)
        .join("")
        .replace(/\s/g, ""),
    ).toBe(paragraphs.join("").replace(/\s/g, ""));
    expect(passagesOf([])).toEqual([]);
  });

  it("are recognised by text and name", () => {
    expect(passageHash("Ines", "x")).toBe(passageHash("Ines", "x"));
    expect(passageHash("Ines", "x")).not.toBe(passageHash("Vell", "x"));
  });
});

describe("vectors", () => {
  it("keep their direction when stored", () => {
    const [a, b, c] = packVectors(
      ["the ship sank", "a boat sank", "bread and butter"].map((t) => mockVector(t)),
      3,
    );
    if (!a || !b || !c) throw new Error("missing");
    const [a2, b2] = splitVectors(joinVectors([a, b]), 2);
    expect(a2).toEqual(a);
    expect(b2).toEqual(b);
    expect(similarity(a, b)).toBeGreaterThan(similarity(a, c));
    expect(similarity(a, a)).toBeCloseTo(1);
    expect(similarity(a, new Int8Array(3))).toBe(-1);
  });

  it("refuse whatever isn't one usable vector per text", () => {
    for (const bad of [
      null,
      {},
      [],
      [[1]],
      [[1], [1, 2]],
      [[1], []],
      [[1], [0]],
      [[1], [Number.NaN]],
      [[1], ["1"]],
      [[1], null],
      [[1], [Number.POSITIVE_INFINITY]],
    ])
      expect(() => packVectors(bad, 2), JSON.stringify(bad)).toThrow();
    expect(splitVectors(new Uint8Array(7), 2)).toEqual([]);
  });
});

it("gives known families the words they were trained with, and any other the plain text", () => {
  expect(wordingFor("nomic-embed-text:latest").query("a gale")).toBe("search_query: a gale");
  expect(wordingFor("nomic-embed-text:latest").passage("Ines", "x")).toBe(
    "search_document: Ines\nx",
  );
  expect(wordingFor("qwen3-embedding:0.6b").query("a gale")).toMatch(
    /^Instruct: .+\nQuery:a gale$/,
  );
  expect(wordingFor("embeddinggemma").passage("", "x")).toBe("title: none | text: x");
  expect(wordingFor("someone/new-model").query("a gale")).toBe("a gale");
  expect(wordingFor("someone/new-model").passage("", "x")).toBe("x");
});

describe("evidence by meaning", () => {
  const scene = (sceneId: string, ...paragraphs: string[]) => ({
    sceneId,
    label: sceneId,
    paragraphs,
    linked: [],
  });
  const scenes = [
    scene("s1", "The boat went down in a gale."),
    scene("s2", "Bread was baked."),
    scene("s3", "Her ship never met a storm."),
    scene("s4", "A vessel, a tempest."),
  ];
  const vectors = new Map(
    scenes.map((s) => {
      const text = s.paragraphs.join("\n");
      const [vector] = packVectors([mockVector(text)], 1);
      return [s.sceneId, new Map([[passageHash("", text), vector ?? new Int8Array()]])];
    }),
  );
  const evidence = (known: typeof vectors) => {
    const index = new EvidenceIndex([], (id) => known.get(id));
    let found: string[] = [];
    for (const s of scenes) {
      if (s.sceneId === "s3") {
        found = index
          .for(
            s,
            [],
          )(s.paragraphs.join("\n\n"))
          .passages.map((p) => p.sceneId);
      }
      index.add(s);
    }
    return found;
  };

  it("finds earlier passages without a shared name, the closest first, never later ones", () => {
    expect(evidence(vectors)).toEqual(["s1", "s2"]);
  });

  it("is nothing without vectors, or when the text has changed since", () => {
    expect(evidence(new Map())).toEqual([]);
    const stale = new Map(vectors);
    stale.set("s1", new Map([["old", new Int8Array(96).fill(1)]]));
    expect(evidence(stale)).toEqual(["s2"]);
  });
});

describe("wording", () => {
  const result: MeaningResultDto = {
    query: "q",
    scope: "library",
    state: "ready",
    total: 5,
    done: 5,
    unreadable: 0,
    novelsOff: 0,
    hits: [],
  };
  it("says what a search leaves out", () => {
    expect(meaningStatusLine(result)).toBeNull();
    expect(meaningStatusLine({ ...result, done: 3, unreadable: 1, novelsOff: 1 })).toBe(
      "Not complete yet: 1 text of 5 new or changed. 1 text could not be read. 1 novel not searched: switched off there.",
    );
    expect(meaningSummary({ ...result, state: "off", scope: "novel" })).toContain("is off");
    expect(meaningSummary({ ...result, state: "indexing", done: 0 })).toContain("yet");
  });
  it("tells a pause by the author from one after a shutdown", () => {
    const status: MeaningStatusDto = {
      ...result,
      on: true,
      state: "paused",
      done: 2,
      model: null,
      otherNovels: 0,
      pausedBy: "you",
      problem: null,
      retryAt: null,
    };
    expect(meaningState(status)).toBe("2 of 5 texts ready. Paused.");
    expect(meaningState({ ...status, pausedBy: "interrupted" })).toContain("let it cool");
  });
});
