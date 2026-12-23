import type { CodexType, MatrixCellDto, MatrixEntryDto } from "@/shared/schemas/codex.ts";
import type { ReviewDto } from "@/shared/schemas/review.ts";
import type { SceneStatus } from "@/shared/schemas/structure.ts";
import { readingStats } from "@/shared/text/word-count.ts";

// Review analysis (REV-001…005, ADR-103): pure functions over the Review data, so the numbers
// are the same in every chart, table and CSV, and can be checked against a known fixture.

export interface ReviewOptions {
  wordsPerPage: number;
  wordsPerMinute: number;
  /** Count detected mentions as appearances (otherwise only POV and manual references). */
  countDetected: boolean;
  /** A scene with more characters than this is crowded. */
  crowdedAbove: number;
  /** A character missing for at least this many scenes in a row has a long absence. */
  absenceScenes: number;
}

export const DEFAULT_REVIEW_OPTIONS: Omit<ReviewOptions, "wordsPerPage" | "wordsPerMinute"> = {
  countDetected: true,
  crowdedAbove: 6,
  absenceScenes: 10,
};

export interface ReviewScene {
  id: string;
  /** 1-based position in story order. */
  position: number;
  name: string;
  actId: string;
  chapterId: string;
  chapterName: string;
  words: number;
  status: SceneStatus;
  labelIds: string[];
}

export interface ReviewChapter {
  id: string;
  actId: string;
  name: string;
  words: number;
  scenes: number;
}

export interface ReviewAct {
  id: string;
  name: string;
  words: number;
  chapters: number;
  scenes: number;
}

export interface Outline {
  acts: ReviewAct[];
  chapters: ReviewChapter[];
  scenes: ReviewScene[];
}

/** Acts, chapters and scenes in story order with names as the Plan shows them. */
export function outlineOf(review: ReviewDto): Outline {
  const acts: ReviewAct[] = [];
  const chapters: ReviewChapter[] = [];
  const scenes: ReviewScene[] = [];
  let chapterNo = 0;
  review.structure.acts.forEach((act, a) => {
    const actRow: ReviewAct = {
      id: act.id,
      name: act.title || `Act ${String(a + 1)}`,
      words: 0,
      chapters: act.chapters.length,
      scenes: 0,
    };
    acts.push(actRow);
    for (const chapter of act.chapters) {
      chapterNo++;
      const chapterRow: ReviewChapter = {
        id: chapter.id,
        actId: act.id,
        name: chapter.title || `Chapter ${String(chapterNo)}`,
        words: 0,
        scenes: chapter.scenes.length,
      };
      chapters.push(chapterRow);
      chapter.scenes.forEach((scene, s) => {
        scenes.push({
          id: scene.id,
          position: scenes.length + 1,
          name: scene.title || `Scene ${String(s + 1)}`,
          actId: act.id,
          chapterId: chapter.id,
          chapterName: chapterRow.name,
          words: scene.wordCount,
          status: scene.status,
          labelIds: scene.labelIds,
        });
        chapterRow.words += scene.wordCount;
        actRow.words += scene.wordCount;
        actRow.scenes++;
      });
    }
  });
  return { acts, chapters, scenes };
}

export interface WordStats {
  words: number;
  acts: number;
  chapters: number;
  scenes: number;
  pages: number;
  minutes: number;
  /** Scenes with no prose yet. */
  emptyScenes: number;
  /** Over scenes with prose; null when there are none. */
  sceneWords: { min: number; max: number; mean: number; median: number } | null;
}

export function wordStats(outline: Outline, options: ReviewOptions): WordStats {
  const words = outline.scenes.reduce((sum, s) => sum + s.words, 0);
  const reading = readingStats(words, options.wordsPerPage, options.wordsPerMinute);
  const written = outline.scenes
    .map((s) => s.words)
    .filter((w) => w > 0)
    .sort((a, b) => a - b);
  const middle = Math.floor(written.length / 2);
  return {
    words,
    acts: outline.acts.length,
    chapters: outline.chapters.length,
    scenes: outline.scenes.length,
    pages: reading.pages,
    minutes: reading.minutes,
    emptyScenes: outline.scenes.length - written.length,
    sceneWords:
      written.length === 0
        ? null
        : {
            min: written[0] ?? 0,
            max: written[written.length - 1] ?? 0,
            mean: Math.round(written.reduce((a, b) => a + b, 0) / written.length),
            median:
              written.length % 2 === 1
                ? (written[middle] ?? 0)
                : Math.round(((written[middle - 1] ?? 0) + (written[middle] ?? 0)) / 2),
          },
  };
}

export interface Presence {
  /** POV or manual reference. */
  manual: boolean;
  pov: boolean;
  /** Detected mentions in the scene's prose. */
  mentions: number;
}

/** Whether a cell counts as an appearance under the options. */
export function appears(cell: Presence | undefined, countDetected: boolean): boolean {
  if (!cell) return false;
  return cell.manual || (countDetected && cell.mentions > 0);
}

/** sceneId → entryId → presence. */
export function presenceMap(cells: MatrixCellDto[]): Map<string, Map<string, Presence>> {
  const map = new Map<string, Map<string, Presence>>();
  for (const cell of cells) {
    const row = map.get(cell.sceneId) ?? new Map<string, Presence>();
    row.set(cell.entryId, {
      manual: cell.pov || cell.reference,
      pov: cell.pov,
      mentions: cell.mentions,
    });
    map.set(cell.sceneId, row);
  }
  return map;
}

export interface Appearance {
  entry: MatrixEntryDto;
  /** Scenes where it appears under the options. */
  scenes: number;
  /** Scenes with POV or a manual reference. */
  manualScenes: number;
  /** Scenes with detected mentions. */
  detectedScenes: number;
  /** Detected mentions in all scenes. */
  mentions: number;
  firstPosition: number | null;
  lastPosition: number | null;
}

export function appearances(
  review: ReviewDto,
  outline: Outline,
  options: Pick<ReviewOptions, "countDetected">,
  types?: readonly CodexType[],
): Appearance[] {
  const presence = presenceMap(review.cells);
  return review.entries
    .filter((entry) => !types || types.includes(entry.type))
    .map((entry) => {
      const row: Appearance = {
        entry,
        scenes: 0,
        manualScenes: 0,
        detectedScenes: 0,
        mentions: 0,
        firstPosition: null,
        lastPosition: null,
      };
      for (const scene of outline.scenes) {
        const cell = presence.get(scene.id)?.get(entry.id);
        if (!cell) continue;
        if (cell.manual) row.manualScenes++;
        if (cell.mentions > 0) row.detectedScenes++;
        row.mentions += cell.mentions;
        if (appears(cell, options.countDetected)) {
          row.scenes++;
          row.firstPosition ??= scene.position;
          row.lastPosition = scene.position;
        }
      }
      return row;
    });
}

export interface SceneCast {
  scene: ReviewScene;
  entryIds: string[];
  count: number;
  crowded: boolean;
}

/** Characters appearing in each scene; crowded when more than the threshold. */
export function charactersPerScene(
  review: ReviewDto,
  outline: Outline,
  options: Pick<ReviewOptions, "countDetected" | "crowdedAbove">,
): SceneCast[] {
  const presence = presenceMap(review.cells);
  const characters = review.entries.filter((e) => e.type === "character");
  return outline.scenes.map((scene) => {
    const row = presence.get(scene.id);
    const entryIds = characters
      .filter((c) => appears(row?.get(c.id), options.countDetected))
      .map((c) => c.id);
    return {
      scene,
      entryIds,
      count: entryIds.length,
      crowded: entryIds.length > options.crowdedAbove,
    };
  });
}

export interface Absence {
  entry: MatrixEntryDto;
  /** First and last missing scene (story positions); untilEnd = still absent at the end. */
  from: number;
  to: number;
  scenes: number;
  untilEnd: boolean;
}

/**
 * Long absences: runs of at least `absenceScenes` scenes without a character, after its first
 * appearance (before it is introduced is not an absence). Longest first.
 */
export function longAbsences(
  review: ReviewDto,
  outline: Outline,
  options: Pick<ReviewOptions, "countDetected" | "absenceScenes">,
): Absence[] {
  const presence = presenceMap(review.cells);
  const out: Absence[] = [];
  for (const entry of review.entries.filter((e) => e.type === "character")) {
    let seen = false;
    let gapStart: number | null = null;
    for (const scene of outline.scenes) {
      const here = appears(presence.get(scene.id)?.get(entry.id), options.countDetected);
      if (here) {
        if (gapStart !== null && scene.position - gapStart >= options.absenceScenes) {
          out.push({
            entry,
            from: gapStart,
            to: scene.position - 1,
            scenes: scene.position - gapStart,
            untilEnd: false,
          });
        }
        seen = true;
        gapStart = null;
      } else if (seen && gapStart === null) {
        gapStart = scene.position;
      }
    }
    const last = outline.scenes.length;
    if (gapStart !== null && last - gapStart + 1 >= options.absenceScenes) {
      out.push({ entry, from: gapStart, to: last, scenes: last - gapStart + 1, untilEnd: true });
    }
  }
  return out.sort((a, b) => b.scenes - a.scenes || a.entry.name.localeCompare(b.entry.name));
}

export interface CoverageRow {
  kind: "label" | "subplot";
  id: string;
  name: string;
  /** For labels: the label colour name. */
  color: string | null;
  sceneIds: Set<string>;
  scenes: number;
  firstPosition: number | null;
  lastPosition: number | null;
}

/** Subplot entries and scene labels across scenes (REV-004). */
export function coverage(
  review: ReviewDto,
  outline: Outline,
  options: Pick<ReviewOptions, "countDetected">,
): CoverageRow[] {
  const presence = presenceMap(review.cells);
  const finish = (row: CoverageRow): CoverageRow => {
    const positions = outline.scenes.filter((s) => row.sceneIds.has(s.id)).map((s) => s.position);
    return {
      ...row,
      scenes: positions.length,
      firstPosition: positions[0] ?? null,
      lastPosition: positions[positions.length - 1] ?? null,
    };
  };
  const subplots = review.entries
    .filter((e) => e.type === "subplot")
    .map((entry) =>
      finish({
        kind: "subplot",
        id: entry.id,
        name: entry.name,
        color: null,
        sceneIds: new Set(
          outline.scenes
            .filter((s) => appears(presence.get(s.id)?.get(entry.id), options.countDetected))
            .map((s) => s.id),
        ),
        scenes: 0,
        firstPosition: null,
        lastPosition: null,
      }),
    );
  const labels = review.structure.labels.map((label) =>
    finish({
      kind: "label",
      id: label.id,
      name: label.name,
      color: label.color,
      sceneIds: new Set(
        outline.scenes.filter((s) => s.labelIds.includes(label.id)).map((s) => s.id),
      ),
      scenes: 0,
      firstPosition: null,
      lastPosition: null,
    }),
  );
  return [...subplots, ...labels];
}
