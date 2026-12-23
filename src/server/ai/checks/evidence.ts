import type { CandidateEntry } from "@/server/ai/context/assemble.ts";
import { detectMentions, type MatchRule } from "@/shared/codex/mentions.ts";
import { passageHash, passagesOf } from "@/server/ai/meaning/passages.ts";
import { similarity } from "@/server/ai/meaning/vectors.ts";
import type { Passage, SourceText } from "./requests.ts";

// Choosing what a scene is compared with (ADR-148): the Codex entries it names, as they stand at
// that scene, and the earlier passages that name the same entries or, where search by meaning is on
// for the novel, say something close (ADR-150). Pure. Scenes are added in
// story order and each is asked about before it is added, so a later scene can't be evidence.

interface Indexed {
  sceneId: string;
  label: string;
  order: number;
  text: string;
  /** Different words, for judging how much of a passage is shared. */
  words: number;
}

/** Words this common say nothing about what a passage is about. */
const COMMON = 200;
/** Earlier passages taken for their meaning, for each passage of the scene. */
const CLOSEST = 6;
/** Passages offered for one part of a scene; the rest are counted as left out. */
const OFFERED = 200;

function wordsOf(text: string): Set<string> {
  // The first letters only: "lamp" and "lamps", "green" and "greenish" are about the same.
  return new Set((text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).map((w) => w.slice(0, 6)));
}

function textOfEntry(entry: CandidateEntry, all: ReadonlyMap<string, CandidateEntry>): string {
  const related = entry.related
    .map((r) => ({ kind: r.kind, other: all.get(r.id) }))
    .filter(({ other }) => other && other.visibility !== "never")
    .map(({ kind, other }) => `${other?.name ?? ""}${kind ? ` (${kind})` : ""}`)
    .sort();
  return related.length ? `${entry.text}\nRelated: ${related.join("; ")}` : entry.text;
}

/** Each entry's text exactly as a check would send it. */
export function entryTexts(entries: readonly CandidateEntry[]): Map<string, string> {
  const all = new Map(entries.map((e) => [e.id, e]));
  return new Map(entries.map((e) => [e.id, textOfEntry(e, all)]));
}

export interface EvidenceScene {
  sceneId: string;
  label: string;
  paragraphs: string[];
  /** Entries linked to the scene by hand, and its point of view. */
  linked: string[];
}

/** Stored vectors of a scene's passages, by hash. */
export type SceneVectors = (sceneId: string) => ReadonlyMap<string, Int8Array> | undefined;

/** A stretch of paragraphs with its vector. */
interface Stretch {
  vector: Int8Array;
  text: string;
  from: number;
  to: number;
}

export class EvidenceIndex {
  private readonly stretches: Stretch[] = [];
  private readonly passages: Indexed[] = [];
  private readonly byEntry = new Map<string, number[]>();
  private readonly byWord = new Map<string, number[]>();
  private readonly rules: readonly MatchRule[];
  private readonly vectors: SceneVectors;

  constructor(rules: readonly MatchRule[], vectors: SceneVectors = () => undefined) {
    this.rules = rules;
    this.vectors = vectors;
  }

  /** The scene's passages that have a vector; paragraphs count from `base`. */
  private stretchesOf(scene: EvidenceScene, base: number): Stretch[] {
    const stored = this.vectors(scene.sceneId);
    if (!stored) return [];
    return passagesOf(scene.paragraphs).flatMap(({ text, from, to }) => {
      const vector = stored.get(passageHash("", text));
      return vector ? [{ vector, text, from: base + from, to: base + to }] : [];
    });
  }

  add(scene: EvidenceScene): void {
    this.stretches.push(...this.stretchesOf(scene, this.passages.length));
    for (const text of scene.paragraphs) {
      const at = this.passages.length;
      const words = wordsOf(text);
      this.passages.push({
        sceneId: scene.sceneId,
        label: scene.label,
        order: at,
        text,
        words: words.size,
      });
      const note = (map: Map<string, number[]>, key: string) => {
        const list = map.get(key);
        if (list) list.push(at);
        else map.set(key, [at]);
      };
      for (const id of new Set(detectMentions(text, this.rules).flatMap((m) => m.entryIds)))
        note(this.byEntry, id);
      for (const word of words) note(this.byWord, word);
    }
  }

  /** For one scene: a function giving the evidence for each part of it. */
  for(
    scene: EvidenceScene,
    entries: readonly CandidateEntry[],
  ): (part: string) => { entries: SourceText[]; passages: Passage[]; unoffered: number } {
    // The author's settings decide: hidden and "only when I choose it" entries are never sent.
    const allowed = new Map(
      entries
        .filter((e) => e.visibility === "always" || e.visibility === "detected")
        .map((e) => [e.id, e]),
    );
    const all = new Map(entries.map((e) => [e.id, e]));
    const own = this.stretchesOf(scene, 0);
    return (part) => {
      const named = new Set([
        ...detectMentions(part, this.rules).flatMap((m) => m.entryIds),
        ...scene.linked,
      ]);
      const ids = [...named].filter((id) => allowed.has(id));
      const always = [...allowed.values()].filter(
        (e) => e.visibility === "always" && !named.has(e.id),
      );
      const sources = [...ids.map((id) => allowed.get(id)), ...always].flatMap((entry) => {
        if (!entry) return [];
        return [
          {
            kind: "entry" as const,
            id: entry.id,
            label: entry.name,
            text: textOfEntry(entry, all),
          },
        ];
      });

      const total = this.passages.length;
      const weight = (count: number) => Math.log(1 + total / count);
      const scores = new Map<number, number>();
      for (const id of ids) {
        const list = this.byEntry.get(id) ?? [];
        for (const at of list) scores.set(at, (scores.get(at) ?? 0) + weight(list.length));
      }
      // Close in meaning counts like naming an entry rarely named, less for each next place.
      const mine = own.filter((s) => s.text.split("\n").some((line) => part.includes(line)));
      const close = new Map<number, number>();
      for (const { vector } of mine.length > 0 ? mine : own) {
        this.stretches
          .map((s) => ({ s, score: similarity(vector, s.vector) }))
          .filter(({ score }) => score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, CLOSEST)
          .forEach(({ s }, rank) => {
            const value = weight(1) * (1 - rank / CLOSEST);
            for (let at = s.from; at < s.to; at++)
              close.set(at, Math.max(close.get(at) ?? 0, value));
          });
      }
      for (const [at, value] of close) scores.set(at, (scores.get(at) ?? 0) + value);
      const shared = new Map<number, number>();
      for (const word of wordsOf(part)) {
        const list = this.byWord.get(word) ?? [];
        if (list.length === 0 || list.length > COMMON) continue;
        for (const at of list) {
          if (scores.has(at)) shared.set(at, (shared.get(at) ?? 0) + weight(list.length));
        }
      }
      const ranked = [...scores]
        .map(([at, score]) => ({
          at,
          score:
            score + (3 * (shared.get(at) ?? 0)) / Math.sqrt((this.passages[at]?.words ?? 0) + 8),
        }))
        .sort((a, b) => b.score - a.score || b.at - a.at);
      const passages = ranked.slice(0, OFFERED).flatMap(({ at, score }) => {
        const p = this.passages[at];
        return p
          ? [{ sceneId: p.sceneId, label: p.label, order: p.order, text: p.text, score }]
          : [];
      });
      return { entries: sources, passages, unoffered: ranked.length - passages.length };
    };
  }
}
