import "server-only";
import { createHash } from "node:crypto";
import type { CandidateEntry } from "@/server/ai/context/assemble.ts";
import { codexAt, loadCodex, type LoadedCodex } from "@/server/ai/context/codex-at.ts";
import {
  EvidenceIndex,
  type EvidenceScene,
  type SceneVectors,
} from "@/server/ai/checks/evidence.ts";
import { planScene, type CheckBudget, type PlannedScene } from "@/server/ai/checks/requests.ts";
import type { Db } from "@/server/db/client.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { novelContext, type NovelContext } from "@/server/services/codex/common.ts";
import { matchRules } from "@/server/services/codex/mention-index.ts";
import { splitVectors } from "@/server/ai/meaning/vectors.ts";
import { storedPassages } from "@/server/services/meaning/sources.ts";
import { loadStory, type Story } from "@/server/services/codex/story.ts";
import type { MatchRule } from "@/shared/codex/mentions.ts";
import type { CheckSceneReason } from "@/shared/schemas/story-checks.ts";
import { aiParagraphs } from "@/shared/text/ai-text.ts";

// The story as a check sees it (ADR-148). Story order and the Codex at each scene come from the
// context engine's own code; nothing here decides anew what AI may see.

export interface World {
  novel: NovelContext;
  story: Story;
  codex: LoadedCodex;
  rules: MatchRule[];
  /** Set when search by meaning is on for the novel and has been through it once. */
  vectors: SceneVectors | null;
}

async function sceneVectors(client: Db, novel: NovelContext): Promise<SceneVectors | null> {
  const on = await client.meaningNovel.findUnique({ where: { novelId: novel.id } });
  if (!on?.readyAt) return null;
  const byScene = new Map(
    (await storedPassages(client, novel.workspaceId, [novel.id]))
      .filter((row) => row.kind === "scene")
      .map((row) => {
        const vectors = splitVectors(row.vectors, row.hashes.length);
        return [row.id, new Map(vectors.map((v, i) => [row.hashes[i] ?? "", v]))];
      }),
  );
  return (sceneId) => byScene.get(sceneId);
}

export async function loadWorld(client: Db, actor: Actor, novelId: string): Promise<World> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const story = await loadStory(client, { novelId, seriesId: null });
  const seriesStory = novel.seriesId
    ? await loadStory(client, { novelId: null, seriesId: novel.seriesId })
    : null;
  const codex = await loadCodex(client, novel, story, seriesStory);
  const ids = new Set(codex.rows.map((r) => r.id));
  const rules = (await matchRules(client, { novelId, seriesId: null }, "scene")).filter((r) =>
    ids.has(r.entryId),
  );
  return { novel, story, codex, rules, vectors: await sceneVectors(client, novel) };
}

/** The Codex as it stands at a scene (its own changes included). */
export function entriesAt(world: World, sceneId: string): CandidateEntry[] {
  return codexAt(world.codex, (story) => {
    const found = story.byId.get(sceneId) ?? world.story.byId.get(sceneId);
    if (!found) throw new Error("The scene is not in this story.");
    return found.position;
  });
}

interface SceneText extends EvidenceScene {
  aiExcluded: boolean;
}

/** Scenes' AI-visible text, a few at a time so a long novel doesn't hold up other requests. */
export async function* sceneTexts(
  client: Db,
  world: World,
  ids: readonly string[],
): AsyncGenerator<SceneText> {
  for (let i = 0; i < ids.length; i += 20) {
    const some = ids.slice(i, i + 20);
    const rows = await client.scene.findMany({
      where: { id: { in: some }, novelId: world.novel.id },
      select: {
        id: true,
        aiExcluded: true,
        povEntryId: true,
        references: { select: { entryId: true } },
        content: { select: { doc: true } },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of some) {
      const row = byId.get(id);
      if (!row) continue;
      yield {
        sceneId: id,
        label: world.story.byId.get(id)?.label.label ?? "",
        aiExcluded: row.aiExcluded,
        paragraphs: row.content ? aiParagraphs(row.content.doc) : [],
        linked: [
          ...(row.povEntryId ? [row.povEntryId] : []),
          ...row.references.map((r) => r.entryId).sort(),
        ],
      };
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export const textOf = (paragraphs: readonly string[]) => paragraphs.join("\n\n");
export const hashText = (text: string) => createHash("sha256").update(text).digest("hex");

export interface ScenePlan extends PlannedScene {
  sceneId: string;
  label: string;
  skipped: CheckSceneReason | null;
  text: string;
}

/**
 * The requests for each wanted scene, in story order. Goes through the story once: a scene is
 * planned before its own text joins the evidence, so only earlier scenes can be compared with it.
 */
export async function* planScenes(
  client: Db,
  world: World,
  wanted: ReadonlySet<string>,
  budget: CheckBudget,
): AsyncGenerator<ScenePlan> {
  const nothing = { requests: [], left: { entries: 0, passages: 0 } };
  const last = world.story.scenes.findLastIndex((s) => wanted.has(s.sceneId));
  const ids = world.story.scenes.slice(0, last + 1).map((s) => s.sceneId);
  const index = new EvidenceIndex(world.rules, world.vectors ?? undefined);
  for await (const scene of sceneTexts(client, world, ids)) {
    const archived = world.story.byId.get(scene.sceneId)?.archived === true;
    if (wanted.has(scene.sceneId)) {
      const text = textOf(scene.paragraphs);
      const base = { sceneId: scene.sceneId, label: scene.label, text };
      const reason: CheckSceneReason | null = archived
        ? "archived"
        : scene.aiExcluded
          ? "excluded"
          : text
            ? null
            : "empty";
      if (reason) yield { ...base, ...nothing, skipped: reason };
      else {
        const plan = planScene(
          { label: scene.label, text },
          index.for(scene, entriesAt(world, scene.sceneId)),
          budget,
        );
        yield {
          ...base,
          ...plan,
          skipped: plan.requests.length === 0 ? "nothing_to_compare" : null,
        };
      }
    }
    if (!archived && !scene.aiExcluded) index.add(scene);
  }
}
