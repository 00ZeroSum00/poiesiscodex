import { describe, expect, it } from "vitest";
import {
  appearances,
  charactersPerScene,
  coverage,
  longAbsences,
  outlineOf,
  wordStats,
  type ReviewOptions,
} from "@/shared/review/analyze.ts";
import { csvCell, csvFileName, toCsv } from "@/shared/review/csv.ts";
import type { CodexType, MatrixCellDto } from "@/shared/schemas/codex.ts";
import type { ReviewDto } from "@/shared/schemas/review.ts";

// REV-001…006 (ADR-103/105): a fixture with hand-computed answers.
//   Act "Arrival": Chapter (untitled) s1 100, s2 250, s3 0; Chapter "Storm" s4 400, s5 50
//   Act (untitled): Chapter (untitled) s6…s12, 10 words each
//   Nell: s1 POV, s2 3 mentions, s12 reference · Tom: s2 1 mention · Mara: s1…s7 references
//   Subplot "Lost bell": s4 reference, s5 2 mentions · Cove (location): s1 1 mention
//   Label "Clue": s4, s6

const words = [100, 250, 0, 400, 50, 10, 10, 10, 10, 10, 10, 10];
const sid = (n: number) => `s${String(n)}`;

function scene(n: number, labelIds: string[] = []) {
  return { id: sid(n), title: "", status: "draft", labelIds, wordCount: words[n - 1] ?? 0 };
}

const entry = (id: string, name: string, type: CodexType) => ({
  id,
  name,
  type,
  category: "",
  tags: [],
  scope: "novel" as const,
  choices: {},
});

const cell = (n: number, entryId: string, c: Partial<MatrixCellDto>): MatrixCellDto => ({
  sceneId: sid(n),
  entryId,
  pov: false,
  reference: false,
  mentions: 0,
  ...c,
});

const review = {
  structure: {
    novelId: "n",
    labels: [{ id: "clue", name: "Clue", color: "ochre", version: 1 }],
    acts: [
      {
        id: "a1",
        title: "Arrival",
        chapters: [
          { id: "c1", title: "", scenes: [scene(1), scene(2), scene(3)] },
          { id: "c2", title: "Storm", scenes: [scene(4, ["clue"]), scene(5)] },
        ],
      },
      {
        id: "a2",
        title: "",
        chapters: [
          {
            id: "c3",
            title: "",
            scenes: [scene(6, ["clue"]), ...[7, 8, 9, 10, 11, 12].map((n) => scene(n))],
          },
        ],
      },
    ],
  },
  entries: [
    entry("nell", "Nell", "character"),
    entry("tom", "Tom", "character"),
    entry("mara", "Mara", "character"),
    entry("bell", "Lost bell", "subplot"),
    entry("cove", "Cove", "location"),
  ],
  cells: [
    cell(1, "nell", { pov: true }),
    cell(2, "nell", { mentions: 3 }),
    cell(12, "nell", { reference: true }),
    cell(2, "tom", { mentions: 1 }),
    ...[1, 2, 3, 4, 5, 6, 7].map((n) => cell(n, "mara", { reference: true })),
    cell(4, "bell", { reference: true }),
    cell(5, "bell", { mentions: 2 }),
    cell(1, "cove", { mentions: 1 }),
  ],
  index: { pending: 0, failed: 0, stale: 0, sceneIds: [] },
} as unknown as ReviewDto;

const options: ReviewOptions = {
  wordsPerPage: 250,
  wordsPerMinute: 230,
  countDetected: true,
  crowdedAbove: 1,
  absenceScenes: 3,
};

describe("review analysis", () => {
  const outline = outlineOf(review);

  it("totals words by novel, act, chapter and scene, with pages and reading time", () => {
    expect(wordStats(outline, options)).toEqual({
      words: 870,
      acts: 2,
      chapters: 3,
      scenes: 12,
      pages: 3.5,
      minutes: 4,
      emptyScenes: 1,
      sceneWords: { min: 10, max: 400, mean: 79, median: 10 },
    });
    expect(outline.acts).toEqual([
      { id: "a1", name: "Arrival", words: 800, chapters: 2, scenes: 5 },
      { id: "a2", name: "Act 2", words: 70, chapters: 1, scenes: 7 },
    ]);
    expect(outline.chapters.map((c) => [c.name, c.words, c.scenes])).toEqual([
      ["Chapter 1", 350, 3],
      ["Storm", 450, 2],
      ["Chapter 3", 70, 7],
    ]);
    expect(outline.scenes.map((s) => s.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(outline.scenes[3]?.name).toBe("Scene 1");
    expect(
      wordStats(outlineOf({ ...review, structure: { ...review.structure, acts: [] } }), options),
    ).toMatchObject({ words: 0, scenes: 0, pages: 0, minutes: 0, sceneWords: null });
  });

  it("counts appearances, manual and detected separately", () => {
    const rows = appearances(review, outline, options, ["character"]);
    expect(
      rows.map((r) => [
        r.entry.name,
        r.scenes,
        r.manualScenes,
        r.detectedScenes,
        r.mentions,
        r.firstPosition,
        r.lastPosition,
      ]),
    ).toEqual([
      ["Nell", 3, 2, 1, 3, 1, 12],
      ["Tom", 1, 0, 1, 1, 2, 2],
      ["Mara", 7, 7, 0, 0, 1, 7],
    ]);
    const manualOnly = appearances(review, outline, { countDetected: false }, ["character"]);
    expect(manualOnly.map((r) => r.scenes)).toEqual([2, 0, 7]);
  });

  it("finds characters per scene and crowded scenes", () => {
    const cast = charactersPerScene(review, outline, options);
    expect(cast.map((c) => c.count)).toEqual([2, 3, 1, 1, 1, 1, 1, 0, 0, 0, 0, 1]);
    expect(cast.filter((c) => c.crowded).map((c) => c.scene.id)).toEqual(["s1", "s2"]);
    const manual = charactersPerScene(review, outline, { ...options, countDetected: false });
    expect(manual.map((c) => c.count).slice(0, 2)).toEqual([2, 1]);
  });

  it("finds long absences after a character is introduced", () => {
    expect(
      longAbsences(review, outline, options).map((a) => [
        a.entry.name,
        a.from,
        a.to,
        a.scenes,
        a.untilEnd,
      ]),
    ).toEqual([
      ["Tom", 3, 12, 10, true],
      ["Nell", 3, 11, 9, false],
      ["Mara", 8, 12, 5, true],
    ]);
    expect(
      longAbsences(review, outline, { ...options, countDetected: false }).map((a) => [
        a.entry.name,
        a.scenes,
      ]),
    ).toEqual([
      ["Nell", 10],
      ["Mara", 5],
    ]);
    expect(longAbsences(review, outline, { ...options, absenceScenes: 11 })).toEqual([]);
    // A gap exactly as long as the threshold counts; one scene shorter does not.
    const atNine = longAbsences(review, outline, { ...options, absenceScenes: 9 });
    expect(atNine.map((a) => [a.entry.name, a.scenes])).toEqual([
      ["Tom", 10],
      ["Nell", 9],
    ]);
    expect(
      longAbsences(review, outline, { ...options, absenceScenes: 10 }).map((a) => a.entry.name),
    ).toEqual(["Tom"]);
  });

  it("covers subplots and labels across scenes", () => {
    const rows = coverage(review, outline, options);
    expect(rows.map((r) => [r.kind, r.name, r.scenes, r.firstPosition, r.lastPosition])).toEqual([
      ["subplot", "Lost bell", 2, 4, 5],
      ["label", "Clue", 2, 4, 6],
    ]);
    expect(coverage(review, outline, { countDetected: false })[0]?.scenes).toBe(1);
  });

  it("writes CSV that spreadsheets will not run as formulas", () => {
    expect(csvCell("=SUM(A1)")).toBe(`"'=SUM(A1)"`);
    expect(csvCell("-2+3")).toBe(`"'-2+3"`);
    expect(csvCell("@cmd")).toBe(`"'@cmd"`);
    expect(csvCell(-5)).toBe(`"-5"`);
    expect(csvCell('Say "hi"')).toBe(`"Say ""hi"""`);
    expect(toCsv(["Scene", "Words"], [["Opening", 100]])).toBe(
      `\uFEFF"Scene","Words"\r\n"Opening","100"\r\n`,
    );
    expect(csvFileName("Lantern / Coast: Book 1", "scenes")).toBe(
      "Lantern-Coast-Book-1-scenes.csv",
    );
  });
});
