import "server-only";
import { lengthRequest } from "@/shared/ai/answer-length.ts";
import {
  DEFAULT_PERSONA_SLUG,
  builtinPart,
  builtinPrompt,
  builtinRef,
} from "@/server/ai/prompts/builtins.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { novelContext } from "@/server/services/codex/common.ts";
import { matchRules } from "@/server/services/codex/mention-index.ts";
import { loadStory, type Story } from "@/server/services/codex/story.ts";
import { conflict } from "@/server/services/library/common.ts";
import {
  checkBody,
  componentResolver,
  effectivePrompt,
  novelScopes,
} from "@/server/services/prompts/library.ts";
import type { StoryPosition } from "@/shared/codex/story-state.ts";
import { promptInputSchema, type PromptInput } from "@/shared/schemas/prompts.ts";
import type { ContextRequestParsed } from "@/shared/schemas/context.ts";
import { POV_LABEL, TENSE_LABEL } from "@/shared/schemas/library.ts";
import { passagePlace } from "@/shared/schemas/research.ts";
import { aiParagraphs, splitAtBeat, splitAtSelection } from "@/shared/text/ai-text.ts";
import { z } from "zod";
import {
  PROSE_WINDOW_CHARS,
  type HistoryTurn,
  type CandidateResearch,
  type CandidateSnippet,
  type ContextSnapshot,
  type OutlineItem,
  type ProseScene,
  type SnapshotPrompt,
} from "./assemble.ts";
import { codexAt, codexOwners, loadCodex } from "./codex-at.ts";
import { resolvePersona, type ResolvedPersona } from "@/server/services/ai/personas.ts";

// The loading half of the context engine (ADR-090). Everything returned is already limited
// to what the actor may read, what is visible from the novel, and what is known at the
// target position. The caller adds the budget; `assemble` does the rest.

const END: Omit<StoryPosition, "book"> = { act: "￿", chapter: "￿", scene: "￿" };

export const paragraphsOf = aiParagraphs;

export interface Gathered {
  snapshot: Omit<ContextSnapshot, "budget">;
  workspaceId: string;
  /** Model defaults stored with the prompt version. */
  promptDefaults: Record<string, unknown>;
}

export async function gather(
  client: Db,
  actor: Actor,
  novelId: string,
  request: ContextRequestParsed,
): Promise<Gathered> {
  const novelCtx = await novelContext(client, actor, novelId, "library.read");
  const workspaceId = novelCtx.workspaceId;
  const novel = await client.novel.findUniqueOrThrow({
    where: { id: novelId },
    select: { id: true, title: true, defaultPov: true, defaultTense: true, seriesRank: true },
  });
  const mode = request.task === "chat" ? request.mode : "scene";

  // --- Story order and the target ---
  const novelStory = await loadStory(client, { novelId, seriesId: null });
  const seriesStory: Story | null = novelCtx.seriesId
    ? await loadStory(client, { novelId: null, seriesId: novelCtx.seriesId })
    : null;
  let targetIndex = novelStory.scenes.length; // novel end: after every scene
  let sceneRow: {
    id: string;
    title: string;
    summary: string;
    version: number;
    povCharacter: string;
    povEntryId: string | null;
    aiExcluded: boolean;
    content: { doc: unknown; version: number } | null;
  } | null = null;
  if (mode === "scene") {
    const sceneId = request.sceneId ?? "";
    const storyScene = novelStory.byId.get(sceneId);
    if (!storyScene) throw notFound();
    if (storyScene.archived)
      throw conflict("This scene is archived. Restore it first.", "scene_archived");
    sceneRow = await client.scene.findUniqueOrThrow({
      where: { id: sceneId },
      select: {
        id: true,
        title: true,
        summary: true,
        version: true,
        povCharacter: true,
        povEntryId: true,
        aiExcluded: true,
        content: { select: { doc: true, version: true } },
      },
    });
    if (sceneRow.aiExcluded) {
      throw conflict(
        "This scene is excluded from AI. Change that in its details to use it here.",
        "scene_excluded",
      );
    }
    if (
      request.baseContentVersion !== null &&
      (sceneRow.content?.version ?? 0) !== request.baseContentVersion
    ) {
      throw conflict(
        "The scene changed since you started. Let it save, then try again.",
        "scene_changed",
        { version: sceneRow.content?.version ?? 0 },
      );
    }
    targetIndex = novelStory.scenes.findIndex((s) => s.sceneId === sceneId);
  }
  const targetLabel = sceneRow ? (novelStory.byId.get(sceneRow.id)?.label.label ?? "") : "";
  const targetIn = (story: Story): StoryPosition => {
    if (sceneRow) {
      const found = story.byId.get(sceneRow.id);
      if (found) return found.position;
    }
    return { book: story === seriesStory ? (novel.seriesRank ?? "") : "", ...END };
  };

  // --- Scenes the author chose (chat): this novel only, never past the chosen point ---
  const chosenIds: string[] = [];
  for (const id of new Set(request.task === "chat" ? request.scenes : [])) {
    const index = novelStory.scenes.findIndex((s) => s.sceneId === id);
    const found = novelStory.scenes[index];
    if (!found)
      throw conflict("A chosen scene isn't in this novel.", "resource_unavailable", { id });
    if (found.archived)
      throw conflict(`“${found.label.label}” is archived.`, "resource_archived", { id });
    if (index > targetIndex) {
      throw conflict(
        `“${found.label.label}” comes after the chosen point in the story. Choose the whole novel to use it.`,
        "resource_future",
        { id },
      );
    }
    if (id !== sceneRow?.id) chosenIds.push(id);
  }
  chosenIds.sort(
    (a, b) =>
      novelStory.scenes.findIndex((s) => s.sceneId === a) -
      novelStory.scenes.findIndex((s) => s.sceneId === b),
  );
  const chosenRows = chosenIds.length
    ? await client.scene.findMany({
        where: { id: { in: chosenIds } },
        select: { id: true, aiExcluded: true, content: { select: { doc: true, version: true } } },
      })
    : [];
  const chosenScenes: ProseScene[] = chosenIds.map((id) => {
    const row = chosenRows.find((r) => r.id === id);
    const label = novelStory.byId.get(id)?.label.label ?? "";
    if (!row || row.aiExcluded)
      throw conflict(`“${label}” is excluded from AI.`, "resource_hidden", { id });
    return {
      sceneId: id,
      label,
      version: row.content?.version ?? 0,
      paragraphs: row.content ? paragraphsOf(row.content.doc) : [],
    };
  });

  // --- Scenes of this novel before the target: prose window and outline ---
  const earlierIds = novelStory.scenes
    .slice(0, targetIndex)
    .filter((s) => !s.archived && !chosenIds.includes(s.sceneId))
    .map((s) => s.sceneId);
  const throughIds = mode === "scene" && sceneRow ? [...earlierIds, sceneRow.id] : earlierIds;
  const sceneMeta = await client.scene.findMany({
    where: { id: { in: throughIds } },
    select: { id: true, summary: true, version: true, aiExcluded: true },
  });
  const metaById = new Map(sceneMeta.map((m) => [m.id, m]));
  const outline: OutlineItem[] = [];
  for (const id of throughIds) {
    const meta = metaById.get(id);
    const label = novelStory.byId.get(id)?.label.label ?? "";
    if (!meta || meta.aiExcluded || !meta.summary.trim()) continue;
    outline.push({ sceneId: id, label, version: meta.version, summary: meta.summary.trim() });
  }
  // Load earlier prose nearest first, a few scenes at a time, until the window could be full.
  const earlier: ProseScene[] = [];
  const candidates = earlierIds.filter((id) => metaById.get(id)?.aiExcluded === false).reverse();
  let loaded = 0;
  for (let i = 0; i < candidates.length && loaded < PROSE_WINDOW_CHARS; i += 6) {
    const ids = candidates.slice(i, i + 6);
    const contents = await client.sceneContent.findMany({
      where: { sceneId: { in: ids } },
      select: { sceneId: true, doc: true, version: true },
    });
    const byId = new Map(contents.map((c) => [c.sceneId, c]));
    for (const id of ids) {
      const content = byId.get(id);
      const paragraphs = content ? paragraphsOf(content.doc) : [];
      if (paragraphs.length === 0) continue;
      earlier.unshift({
        sceneId: id,
        label: novelStory.byId.get(id)?.label.label ?? "",
        version: content?.version ?? 0,
        paragraphs,
      });
      loaded += paragraphs.reduce((n, p) => n + p.length + 2, 0);
      if (loaded >= PROSE_WINDOW_CHARS) break;
    }
  }

  // --- The target scene's own prose ---
  const sceneParagraphs = sceneRow?.content ? paragraphsOf(sceneRow.content.doc) : [];
  let before = sceneParagraphs;
  let after: string[] = [];
  let selectionFound = true;
  let beatFound = true;
  let beat = request.beat;
  if (request.task === "rewrite") {
    const split = splitAtSelection(sceneParagraphs, request.selection, request.occurrence);
    ({ before, after } = split);
    selectionFound = split.found;
  }
  if (request.task === "beat" && request.beatId !== null) {
    const split = splitAtBeat(sceneRow?.content?.doc ?? null, request.beatId);
    beatFound = split.found;
    if (split.found) {
      before = split.before;
      beat = split.instruction;
    }
  }
  if (request.task === "summary") before = [];

  // --- Codex: entries visible from the novel, at the target position ---
  const owners = codexOwners(novelCtx);
  const codex = await loadCodex(client, novelCtx, novelStory, seriesStory);
  const { eligibleNames } = codex;
  const entries = codexAt(codex, targetIn);
  const entryIds = new Set(entries.map((e) => e.id));
  for (const id of request.codex) {
    const entry = entries.find((e) => e.id === id);
    if (!entry)
      throw conflict(
        "A chosen Codex entry isn't available to this novel.",
        "resource_unavailable",
        { id },
      );
    if (entry.visibility === "never") {
      throw conflict(
        `“${entry.name}” is hidden from AI. Change its AI setting to send it.`,
        "resource_hidden",
        { id },
      );
    }
  }

  // --- Snippets ---
  const snippetRows = await client.snippet.findMany({
    where: { workspaceId, OR: owners, deletedAt: null },
    select: {
      id: true,
      title: true,
      version: true,
      aiVisibility: true,
      doc: true,
      archivedAt: true,
    },
    orderBy: { id: "asc" },
  });
  for (const id of request.snippets) {
    const row = snippetRows.find((r) => r.id === id);
    if (!row)
      throw conflict("A chosen musing isn't available to this novel.", "resource_unavailable", {
        id,
      });
    if (row.archivedAt)
      throw conflict(`The musing “${row.title}” is archived.`, "resource_archived", { id });
    if (row.aiVisibility === "never") {
      throw conflict(
        `The musing “${row.title}” is hidden from AI. Change its AI setting to send it.`,
        "resource_hidden",
        { id },
      );
    }
  }
  const snippets: CandidateSnippet[] = snippetRows
    .filter((r) => !r.archivedAt && r.aiVisibility !== "never")
    .map((r) => ({
      id: r.id,
      title: r.title || "Untitled musing",
      version: r.version,
      visibility: r.aiVisibility,
      text: paragraphsOf(r.doc).join("\n\n"),
    }));

  // --- Research passages the author chose (ADR-125): never gathered automatically ---
  const research = await loadResearch(client, workspaceId, novelId, novelCtx.seriesId, request);

  // --- References, POV, detection rules ---
  const references = sceneRow
    ? (
        await client.sceneReference.findMany({
          where: { sceneId: sceneRow.id },
          select: { entryId: true },
        })
      )
        .map((r) => r.entryId)
        .filter((id) => entryIds.has(id))
    : [];
  const rules = (await matchRules(client, { novelId, seriesId: null }, "scene")).filter((r) =>
    entryIds.has(r.entryId),
  );
  const povEntry =
    sceneRow?.povEntryId && entryIds.has(sceneRow.povEntryId) ? sceneRow.povEntryId : null;
  const povName = povEntry ? (eligibleNames.get(povEntry) ?? "") : (sceneRow?.povCharacter ?? "");

  // --- Chat thread: earlier turns (ADR-096) ---
  const { history, requestText } = await loadHistory(client, actor, workspaceId, novelId, request);

  // --- Prompt ---
  const effective = await effectivePrompt(
    client,
    workspaceId,
    novelId,
    request.task,
    request.promptId,
  );
  const persona = request.personaId
    ? await resolvePersona(client, workspaceId, novelId, request.personaId)
    : null;
  const { prompt, defaults } = await loadPrompt(
    client,
    workspaceId,
    novelId,
    effective.promptId,
    effective.source,
    request.inputs,
    persona,
  );

  return {
    workspaceId,
    promptDefaults: defaults,
    snapshot: {
      task: request.task,
      mode,
      novel: {
        id: novel.id,
        title: novel.title,
        pov: novel.defaultPov ? POV_LABEL[novel.defaultPov] : "",
        tense: novel.defaultTense ? TENSE_LABEL[novel.defaultTense] : "",
      },
      scene: sceneRow
        ? {
            id: sceneRow.id,
            label: targetLabel,
            title: sceneRow.title || targetLabel,
            version: sceneRow.content?.version ?? 0,
            summary: sceneRow.summary,
            pov: povName,
            povEntryId: povEntry,
            paragraphs: sceneParagraphs,
          }
        : null,
      request:
        request.answerWords === null
          ? requestText
          : `${requestText.trimEnd()}\n\n${lengthRequest(request.answerWords)}`,
      beat,
      selection: request.selection,
      selectionFound,
      beatFound,
      chosenScenes,
      history,
      before,
      after,
      earlier,
      outline,
      entries,
      references,
      rules,
      snippets,
      research,
      explicit: { codex: [...request.codex], snippets: [...request.snippets] },
      prompt,
    },
  };
}

/**
 * The chosen passages, in the order chosen. Each must belong to a document this novel can see
 * (its own, its series' or the whole library's) that is neither archived nor in the trash and
 * whose AI setting is "Only when I choose it"; anything else is refused, never dropped.
 */
async function loadResearch(
  client: Db,
  workspaceId: string,
  novelId: string,
  seriesId: string | null,
  request: ContextRequestParsed,
): Promise<CandidateResearch[]> {
  if (request.research.length === 0) return [];
  const rows = await client.researchPassage.findMany({
    where: { id: { in: request.research }, workspaceId },
    select: {
      id: true,
      page: true,
      section: true,
      text: true,
      document: {
        select: {
          id: true,
          title: true,
          version: true,
          novelId: true,
          seriesId: true,
          aiUse: true,
          archivedAt: true,
          deletedAt: true,
          novel: { select: { deletedAt: true } },
          series: { select: { deletedAt: true } },
        },
      },
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return [...new Set(request.research)].map((id) => {
    const row = byId.get(id);
    const doc = row?.document;
    const visible =
      doc &&
      !doc.novel?.deletedAt &&
      !doc.series?.deletedAt &&
      ((doc.novelId === null && doc.seriesId === null) ||
        doc.novelId === novelId ||
        (seriesId !== null && doc.seriesId === seriesId));
    if (!row || !doc || !visible)
      throw conflict(
        "A chosen research passage isn't available to this novel.",
        "resource_unavailable",
        { id },
      );
    if (doc.deletedAt || doc.archivedAt)
      throw conflict(`“${doc.title}” is archived or in the trash.`, "resource_archived", { id });
    if (doc.aiUse !== "when_chosen")
      throw conflict(
        `“${doc.title}” is set never to be sent to AI. Change its AI setting to send it.`,
        "resource_hidden",
        { id },
      );
    return {
      id: row.id,
      documentId: doc.id,
      title: doc.title,
      place: passagePlace(row),
      version: doc.version,
      text: row.text,
    };
  });
}

async function loadHistory(
  client: Db,
  actor: Actor,
  workspaceId: string,
  novelId: string,
  request: ContextRequestParsed,
): Promise<{ history: HistoryTurn[]; requestText: string }> {
  if (request.task !== "chat" || !request.thread)
    return { history: [], requestText: request.request };
  const thread = await client.chatThread.findFirst({
    where: { id: request.thread.id, workspaceId, novelId, userId: actor.userId },
    select: { id: true, archivedAt: true },
  });
  if (!thread) throw notFound();
  if (thread.archivedAt)
    throw conflict("This conversation is archived. Restore it to continue.", "thread_archived");
  const messages = await client.chatMessage.findMany({
    where: { threadId: thread.id },
    orderBy: { seq: "asc" },
    select: {
      id: true,
      seq: true,
      role: true,
      content: true,
      selected: true,
      run: { select: { output: true } },
    },
  });
  let cutoff = Number.POSITIVE_INFINITY;
  let requestText = request.request;
  const replyTo = request.thread.replyTo;
  if (replyTo !== null) {
    const answered = messages.find((m) => m.id === replyTo && m.role === "user");
    if (!answered) throw notFound();
    if (messages.some((m) => m.role === "user" && m.seq > answered.seq)) {
      throw conflict("Only the latest message can be answered again.", "not_latest_message");
    }
    cutoff = answered.seq;
    requestText = answered.content;
  }
  const chosen = new Set(request.thread.messages);
  const history: HistoryTurn[] = [];
  for (const m of messages) {
    if (m.seq >= cutoff) break;
    if (m.role === "user") {
      history.push({ id: m.id, role: "user", text: m.content, required: chosen.has(m.id) });
    } else if (m.selected && m.run && m.run.output.trim()) {
      history.push({ id: m.id, role: "assistant", text: m.run.output, required: chosen.has(m.id) });
    }
  }
  for (const id of chosen) {
    if (!history.some((t) => t.id === id)) {
      throw new ApiError("invalid_request", "A chosen message isn't part of this conversation.", {
        details: { id },
      });
    }
  }
  return { history, requestText };
}

async function loadPrompt(
  client: Db,
  workspaceId: string,
  novelId: string,
  promptId: string,
  source: SnapshotPrompt["source"],
  values: Record<string, string | number | boolean>,
  persona: ResolvedPersona | null,
): Promise<{ prompt: SnapshotPrompt; defaults: Record<string, unknown> }> {
  let body: {
    ref: string;
    name: string;
    kind: string;
    type: SnapshotPrompt["type"];
    systemTemplate: string;
    userTemplate: string;
    inputs: PromptInput[];
    defaults: Record<string, unknown>;
  };
  const builtin = builtinPrompt(promptId);
  const scopes = await novelScopes(client, workspaceId, novelId);
  if (builtin) {
    body = {
      ref: builtinRef(builtin),
      name: builtin.name,
      kind: builtin.kind,
      type: builtin.type,
      systemTemplate: builtin.systemTemplate,
      userTemplate: builtin.userTemplate,
      inputs: builtin.inputs,
      defaults: builtin.modelDefaults,
    };
  } else {
    const row = z.uuid().safeParse(promptId).success
      ? await client.prompt.findFirst({
          where: {
            id: promptId,
            workspaceId,
            archivedAt: null,
            OR: scopes.map((s) => ({ novelId: s.novelId, seriesId: s.seriesId })),
          },
          include: { versions: { orderBy: { number: "desc" }, take: 1 } },
        })
      : null;
    const version = row?.versions[0];
    if (!row || !version)
      throw new ApiError("not_found", "That prompt isn't available to this novel.");
    body = {
      ref: `${row.id}@${String(version.number)}`,
      name: row.name,
      kind: row.kind,
      type: row.type,
      systemTemplate: version.systemTemplate,
      userTemplate: version.userTemplate,
      inputs: z.array(promptInputSchema).catch([]).parse(version.inputs),
      defaults:
        typeof version.modelDefaults === "object" && version.modelDefaults !== null
          ? (version.modelDefaults as Record<string, unknown>)
          : {},
    };
  }
  if (body.kind !== "prompt")
    throw conflict("Components and personas can't be run on their own.", "prompt_not_runnable");
  const resolve = await componentResolver(client, workspaceId, scopes);
  // Snapshot the components the prompt can reach, so assembly is pure.
  const components: Record<string, string> = {};
  const collect = (text: string, depth: number) => {
    if (depth > 5) return;
    for (const match of text.matchAll(/\{\{>\s*([a-z0-9-]+)\s*\}\}/g)) {
      const slug = match[1] ?? "";
      if (slug in components) continue;
      // A chosen persona takes the default voice's place (ADR-121).
      const found =
        persona && slug === DEFAULT_PERSONA_SLUG
          ? persona.text
          : (resolve(slug) ?? builtinPart(slug)?.userTemplate ?? null);
      if (found === null) continue;
      components[slug] = found;
      collect(found, depth + 1);
    }
  };
  collect(body.systemTemplate + "\n" + body.userTemplate, 0);
  let placement: "replaced" | "added" = "replaced";
  if (persona && !(DEFAULT_PERSONA_SLUG in components)) {
    // The prompt has no default voice to replace: the persona goes at the start.
    placement = "added";
    body.systemTemplate = `{{> ${DEFAULT_PERSONA_SLUG}}}\n\n${body.systemTemplate}`;
    components[DEFAULT_PERSONA_SLUG] = persona.text;
    collect(persona.text, 1);
  }
  const issues = checkBody("prompt", body.type, body, (slug) => components[slug] ?? null).map(
    (i) => i.message,
  );
  const inputValues: Record<string, string> = {};
  const missingInputs: string[] = [];
  for (const input of body.inputs) {
    const raw = values[input.key] ?? input.default;
    const value = raw === null ? "" : typeof raw === "boolean" ? (raw ? "yes" : "") : String(raw);
    if (input.kind === "choice" && value && !input.options.includes(value)) {
      missingInputs.push(input.label);
      continue;
    }
    if (input.required && !value.trim()) missingInputs.push(input.label);
    inputValues[input.key] = value;
  }
  return {
    prompt: {
      id: promptId,
      ref: body.ref,
      name: body.name,
      source,
      type: body.type,
      systemTemplate: body.systemTemplate,
      userTemplate: body.userTemplate,
      inputValues,
      missingInputs,
      components,
      issues,
      persona: persona
        ? {
            id: persona.id,
            ref: persona.ref,
            name: persona.name,
            placement,
            chars: persona.text.length,
          }
        : null,
    },
    defaults: body.defaults,
  };
}
