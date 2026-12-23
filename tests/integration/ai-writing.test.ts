import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as connectionModels from "@/app/api/v1/ai/connections/[connectionId]/models/route.ts";
import * as connections from "@/app/api/v1/ai/connections/route.ts";
import * as runOutcome from "@/app/api/v1/ai/runs/[runId]/outcome/route.ts";
import * as runItem from "@/app/api/v1/ai/runs/[runId]/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as messageSelect from "@/app/api/v1/chat/messages/[messageId]/select/route.ts";
import * as threadExport from "@/app/api/v1/chat/threads/[threadId]/export/route.ts";
import * as threadItem from "@/app/api/v1/chat/threads/[threadId]/route.ts";
import * as threadSend from "@/app/api/v1/chat/threads/[threadId]/send/route.ts";
import * as entryMentions from "@/app/api/v1/codex/entries/[entryId]/mentions/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelThreads from "@/app/api/v1/novels/[novelId]/chat/threads/route.ts";
import * as entryChats from "@/app/api/v1/novels/[novelId]/codex/[entryId]/chat-mentions/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as contextPreview from "@/app/api/v1/novels/[novelId]/context/preview/route.ts";
import * as contextRun from "@/app/api/v1/novels/[novelId]/context/run/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneDrafts from "@/app/api/v1/scenes/[sceneId]/ai-drafts/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as sceneRevisions from "@/app/api/v1/scenes/[sceneId]/revisions/route.ts";
import { settled } from "@/server/ai/executor.ts";
import { db } from "@/server/db/client.ts";
import { splitExcerpt } from "@/shared/codex/mentions.ts";
import type { DiscoveryDto, ModelDto, RunDto } from "@/shared/schemas/ai.ts";
import { FINISHED_STATUSES } from "@/shared/schemas/ai.ts";
import type {
  ChatMentionsDto,
  ChatSendResultDto,
  ChatThreadDetailDto,
  ChatThreadDto,
} from "@/shared/schemas/chat.ts";
import type { EntryMentionsDto } from "@/shared/schemas/codex.ts";
import type { ContextPreviewDto } from "@/shared/schemas/context.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { ContentDto, RevisionDto } from "@/shared/schemas/manuscript.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
import { type FakeServer, startFakeOllama } from "../support/fake-providers.ts";
import {
  OTHER,
  OWNER,
  call,
  createOtherWorkspace,
  createOwner,
  makeRequest,
  resetDb,
  signIn,
} from "./helpers.ts";

// Phase 9 backend (AIW-001…009, WSH-001…006, ADR-095…098): beats and selections found in
// the saved scene, freshness, drafts tied to scenes with outcomes and no source change, and
// Workshop chat threads with history, alternates and export. Synthetic text throughout.

const FAKE_OLLAMA = "http://127.0.0.1:39412";
let ollama: FakeServer;
let cookie = "";

beforeAll(async () => {
  ollama = await startFakeOllama(39412);
});

beforeEach(async () => {
  await settled();
  await resetDb();
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
  ollama.received.length = 0;
});

afterAll(async () => {
  await settled().catch(() => undefined);
  await ollama.close();
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];
interface Envelope {
  error: { code: string; message: string; details?: { reason?: string } };
}

function send(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
  as = cookie,
) {
  return call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie: as,
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function fails(response: Promise<Response>, status: number, reason: string) {
  const res = await response;
  const body = (await res.json()) as Envelope;
  expect(res.status, JSON.stringify(body)).toBe(status);
  expect(body.error.details?.reason ?? body.error.code).toBe(reason);
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const beat = (id: string, instruction: string) => ({
  type: "sceneBeat",
  attrs: { id, instruction, countWords: false, export: false, aiVisible: true },
});
const hidden = (...content: unknown[]) => ({
  type: "manuscriptSection",
  attrs: {
    id: "sec",
    title: "Aside",
    color: "slate",
    countWords: true,
    export: true,
    aiVisible: false,
  },
  content,
});

async function setup(sceneCount = 3) {
  const novel = await ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title: "Lantern Coast" }),
    201,
  );
  const act = await ok<ActDto>(
    send(novelActs.POST, `/api/v1/novels/${novel.id}/acts`, { novelId: novel.id }, { title: "I" }),
    201,
  );
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, `/api/v1/acts/${act.id}/chapters`, { actId: act.id }, { title: "A" }),
    201,
  );
  const list: SceneDto[] = [];
  for (let i = 0; i < sceneCount; i++) {
    const afterId = list[list.length - 1]?.id;
    list.push(
      await ok<SceneDto>(
        send(
          chapterScenes.POST,
          `/api/v1/chapters/${chapter.id}/scenes`,
          { chapterId: chapter.id },
          { title: `Scene ${String(i + 1)}`, ...(afterId ? { afterId } : {}) },
        ),
        201,
      ),
    );
  }
  const connection = await ok<{ id: string }>(
    send(
      connections.POST,
      "/api/v1/ai/connections",
      {},
      { name: "Fake", type: "ollama", baseUrl: FAKE_OLLAMA },
    ),
    201,
  );
  const found = await ok<DiscoveryDto>(
    send(
      connectionModels.POST,
      `/api/v1/ai/connections/${connection.id}/models`,
      { connectionId: connection.id },
      undefined,
      "POST",
    ),
  );
  const model = found.models.find((m) => m.modelId === "fake-small:1b") as ModelDto;
  return { novel, scenes: list, model };
}

async function write(sceneId: string, expectedVersion: number, ...content: unknown[]) {
  return ok<ContentDto>(
    send(
      sceneContent.PUT,
      `/api/v1/scenes/${sceneId}/content`,
      { sceneId },
      {
        expectedVersion,
        clientId: "tab-aiwrite01",
        schemaVersion: 1,
        doc: { type: "doc", content },
      },
      "PUT",
    ),
  );
}

const preview = (novelId: string, body: Record<string, unknown>) =>
  ok<ContextPreviewDto>(
    send(contextPreview.POST, `/api/v1/novels/${novelId}/context/preview`, { novelId }, body),
  );

async function run(novelId: string, context: Record<string, unknown>): Promise<RunDto> {
  const pv = await preview(novelId, context);
  expect(pv.ready, JSON.stringify(pv.issues)).toBe(true);
  return ok<RunDto>(
    send(
      contextRun.POST,
      `/api/v1/novels/${novelId}/context/run`,
      { novelId },
      { context, previewHash: pv.previewHash },
    ),
    201,
  );
}

async function finished(id: string): Promise<RunDto> {
  const until = Date.now() + 10_000;
  for (;;) {
    const r = await ok<RunDto>(send(runItem.GET, `/api/v1/ai/runs/${id}`, { runId: id }));
    if (FINISHED_STATUSES.includes(r.status)) return r;
    if (Date.now() > until) throw new Error(`run still ${r.status}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const userText = (pv: ContextPreviewDto) => pv.messages.at(-1)?.content ?? "";

describe("AI writing in a scene", () => {
  it("a beat is found by its id: only prose before it is sent, its text comes from the scene", async () => {
    const { novel, scenes, model } = await setup(1);
    const s1 = scenes[0] as SceneDto;
    const saved = await write(
      s1.id,
      0,
      p("BEFORE-BEAT the gulls rose."),
      beat("beat-1", "Nell opens the sea chest."),
      p("AFTER-BEAT she sleeps."),
      hidden(beat("beat-2", "A beat inside an aside.")),
    );
    const base = {
      task: "beat",
      sceneId: s1.id,
      modelId: model.id,
      baseContentVersion: saved.version,
    };
    const pv = await preview(novel.id, { ...base, beatId: "beat-1" });
    expect(pv.ready).toBe(true);
    expect(userText(pv)).toContain("BEFORE-BEAT");
    expect(userText(pv)).toContain("Nell opens the sea chest.");
    expect(userText(pv)).not.toContain("AFTER-BEAT");
    // A beat in a section hidden from AI is still found; the hidden prose is not sent.
    const inAside = await preview(novel.id, { ...base, beatId: "beat-2" });
    expect(inAside.ready).toBe(true);
    expect(userText(inAside)).toContain("A beat inside an aside.");
    // Unknown beat: not ready, says why.
    const missing = await preview(novel.id, { ...base, beatId: "nope" });
    expect(missing.ready).toBe(false);
    expect(missing.issues.map((i) => i.code)).toContain("beat_not_found");
    // A different saved version is refused: the editor saves and asks again.
    await fails(
      send(
        contextPreview.POST,
        `/api/v1/novels/${novel.id}/context/preview`,
        { novelId: novel.id },
        { ...base, beatId: "beat-1", baseContentVersion: saved.version - 1 },
      ),
      409,
      "scene_changed",
    );
  });

  it("a selection is found by its text and occurrence; hidden text can't be selected", async () => {
    const { novel, scenes, model } = await setup(1);
    const s1 = scenes[0] as SceneDto;
    const saved = await write(
      s1.id,
      0,
      p("FIRST-PART The door creaked."),
      p("MIDDLE-PART The door creaked."),
      p("LAST-PART"),
      hidden(p("SECRET-ASIDE words.")),
    );
    const base = {
      task: "rewrite",
      sceneId: s1.id,
      modelId: model.id,
      baseContentVersion: saved.version,
      promptId: "builtin:rewrite-rephrase",
      selection: "The door creaked.",
    };
    const second = await preview(novel.id, { ...base, occurrence: 1 });
    expect(second.ready).toBe(true);
    expect(userText(second)).toContain("MIDDLE-PART");
    expect(userText(second)).toContain("LAST-PART");
    // MIDDLE-PART is before the second match and after the first.
    const afterMark = (pv: ContextPreviewDto) => userText(pv).indexOf("Text just after");
    expect(userText(second).indexOf("MIDDLE-PART")).toBeLessThan(afterMark(second));
    const first = await preview(novel.id, { ...base, occurrence: 0 });
    expect(userText(first).indexOf("MIDDLE-PART")).toBeGreaterThan(afterMark(first));
    // Selections spanning paragraphs compare in a normalised form.
    const span = await preview(novel.id, {
      ...base,
      selection: "The door creaked.\n MIDDLE-PART The door creaked.  ",
    });
    expect(span.ready).toBe(true);
    const aside = await preview(novel.id, { ...base, selection: "SECRET-ASIDE words." });
    expect(aside.ready).toBe(false);
    expect(aside.issues.map((i) => i.code)).toContain("selection_not_found");
    // (The selection itself is the author's own text; the blocked preview can't be run.)
    const tooFar = await preview(novel.id, { ...base, occurrence: 2 });
    expect(tooFar.issues.map((i) => i.code)).toContain("selection_not_found");
  });

  it("an editor draft is tied to its scene, recoverable, never applied, and its outcome kept without text", async () => {
    const { novel, scenes, model } = await setup(1);
    const s1 = scenes[0] as SceneDto;
    const saved = await write(
      s1.id,
      0,
      p("The lamp guttered."),
      beat("b", "Wind slams the shutter."),
    );
    const draft = await run(novel.id, {
      task: "beat",
      sceneId: s1.id,
      modelId: model.id,
      baseContentVersion: saved.version,
      beatId: "b",
    });
    expect(draft.sceneId).toBe(s1.id);
    expect(draft.baseContentVersion).toBe(saved.version);
    expect(draft.target).toEqual({ kind: "beat", beatId: "b" });
    const done = await finished(draft.id);
    expect(done.status).toBe("completed");
    expect(done.output).toContain("Fake reply to:");
    // The run changed nothing in the scene.
    const content = await ok<ContentDto>(
      send(sceneContent.GET, `/api/v1/scenes/${s1.id}/content`, { sceneId: s1.id }),
    );
    expect(content.version).toBe(saved.version);
    expect(JSON.stringify(content.doc)).not.toContain("Fake reply");
    // After a reload the draft is offered again.
    const pending = await ok<RunDto[]>(
      send(sceneDrafts.GET, `/api/v1/scenes/${s1.id}/ai-drafts`, { sceneId: s1.id }),
    );
    expect(pending.map((r) => r.id)).toEqual([draft.id]);
    // Checkpoint before applying (ADR-097).
    const checkpoint = await ok<RevisionDto>(
      send(
        sceneRevisions.POST,
        `/api/v1/scenes/${s1.id}/revisions`,
        { sceneId: s1.id },
        { expectedVersion: saved.version, reason: "before_ai", label: "Before AI text" },
      ),
      201,
    );
    expect(checkpoint.reason).toBe("before_ai");
    // Outcome: recorded once; repeating it is harmless; another is refused.
    const outcome = (body: unknown) =>
      send(runOutcome.POST, `/api/v1/ai/runs/${draft.id}/outcome`, { runId: draft.id }, body);
    expect((await ok<RunDto>(outcome({ outcome: "inserted" }))).outcome).toBe("inserted");
    expect((await ok<RunDto>(outcome({ outcome: "inserted" }))).outcome).toBe("inserted");
    await fails(outcome({ outcome: "dismissed" }), 409, "outcome_recorded");
    const after = await ok<RunDto[]>(
      send(sceneDrafts.GET, `/api/v1/scenes/${s1.id}/ai-drafts`, { sceneId: s1.id }),
    );
    expect(after).toEqual([]);
    const audit = await db.auditEvent.findFirst({ where: { action: "ai.run_outcome" } });
    expect(audit?.metadata).toEqual({ outcome: "inserted", task: "beat" });
    const row = await db.generationRun.findUniqueOrThrow({ where: { id: draft.id } });
    expect(JSON.stringify(row.target)).not.toContain("Wind");
  });

  it("Workshop runs (no saved version) are not scene drafts; another user can't record outcomes", async () => {
    const { novel, scenes, model } = await setup(1);
    const s1 = scenes[0] as SceneDto;
    await write(s1.id, 0, p("Fog."));
    const workshop = await run(novel.id, {
      task: "beat",
      sceneId: s1.id,
      modelId: model.id,
      beat: "Something stirs.",
    });
    expect(workshop.sceneId).toBeNull();
    await finished(workshop.id);
    await fails(
      send(
        runOutcome.POST,
        `/api/v1/ai/runs/${workshop.id}/outcome`,
        { runId: workshop.id },
        {
          outcome: "accepted",
        },
      ),
      400,
      "invalid_request",
    );
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    await fails(
      send(
        runOutcome.POST,
        `/api/v1/ai/runs/${workshop.id}/outcome`,
        { runId: workshop.id },
        { outcome: "dismissed" },
        undefined,
        other,
      ),
      404,
      "not_found",
    );
    await fails(
      send(
        sceneDrafts.GET,
        `/api/v1/scenes/${s1.id}/ai-drafts`,
        { sceneId: s1.id },
        undefined,
        undefined,
        other,
      ),
      404,
      "not_found",
    );
  });
});

describe("Workshop chat", () => {
  async function thread(novelId: string): Promise<ChatThreadDto> {
    return ok<ChatThreadDto>(
      send(novelThreads.POST, `/api/v1/novels/${novelId}/chat/threads`, { novelId }, {}),
      201,
    );
  }

  async function say(
    novelId: string,
    threadId: string,
    context: Record<string, unknown>,
  ): Promise<ChatSendResultDto> {
    const pv = await preview(novelId, context);
    expect(pv.ready, JSON.stringify(pv.issues)).toBe(true);
    const result = await ok<ChatSendResultDto>(
      send(
        threadSend.POST,
        `/api/v1/chat/threads/${threadId}/send`,
        { threadId },
        {
          context,
          previewHash: pv.previewHash,
        },
      ),
      201,
    );
    await finished(result.assistantMessage.run?.id ?? "");
    return result;
  }

  const detail = (threadId: string) =>
    ok<ChatThreadDetailDto>(send(threadItem.GET, `/api/v1/chat/threads/${threadId}`, { threadId }));

  it("keeps a conversation: history as prior turns, alternates, chosen answers, export", async () => {
    const { novel, scenes, model } = await setup(3);
    const [s1, s2, s3] = scenes as [SceneDto, SceneDto, SceneDto];
    await write(s1.id, 0, p("OPENING-SCENE prose."));
    await write(s3.id, 0, p("LATER-SCENE prose."));
    const t = await thread(novel.id);
    const chat = (request: string, extra: Record<string, unknown> = {}) => ({
      task: "chat",
      sceneId: s2.id,
      modelId: model.id,
      request,
      ...extra,
      thread: { id: t.id, ...((extra.thread as object | undefined) ?? {}) },
    });
    const first = await say(novel.id, t.id, chat("Who keeps the lighthouse?"));
    expect(first.userMessage.content).toBe("Who keeps the lighthouse?");
    let d = await detail(t.id);
    expect(d.thread.title).toBe("Who keeps the lighthouse?");
    expect(d.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(d.messages[1]?.run?.output).toContain("Fake reply to:");

    // The next message carries the earlier turns as their own messages.
    const pv = await preview(novel.id, chat("And who visits them?"));
    const roles = pv.messages.map((m) => m.role);
    expect(roles).toEqual(["system", "user", "assistant", "user"]);
    expect(pv.messages[1]?.content).toBe("Who keeps the lighthouse?");
    expect(pv.manifest.filter((m) => m.type === "message").map((m) => m.reason)).toEqual([
      "history",
      "history",
    ]);

    // Answer the latest message again: an alternate, selected; history uses the selection.
    const again = await say(
      novel.id,
      t.id,
      chat("", { thread: { replyTo: first.userMessage.id } }),
    );
    expect(again.userMessage.id).toBe(first.userMessage.id);
    d = await detail(t.id);
    const answers = d.messages.filter((m) => m.role === "assistant");
    expect(answers.map((m) => m.selected)).toEqual([false, true]);
    await ok(
      send(
        messageSelect.POST,
        `/api/v1/chat/messages/${answers[0]?.id ?? ""}/select`,
        {
          messageId: answers[0]?.id ?? "",
        },
        undefined,
        "POST",
      ),
    );
    d = await detail(t.id);
    expect(d.messages.filter((m) => m.role === "assistant").map((m) => m.selected)).toEqual([
      true,
      false,
    ]);
    // Only the chosen answer is sent as the earlier turn, never its alternate.
    await db.generationRun.update({
      where: { id: answers[0]?.run?.id ?? "" },
      data: { output: "FIRST-ANSWER text." },
    });
    await db.generationRun.update({
      where: { id: answers[1]?.run?.id ?? "" },
      data: { output: "SECOND-ANSWER text." },
    });
    const chosen = await preview(novel.id, chat("Next question."));
    const assistantTurns = chosen.messages.filter((m) => m.role === "assistant");
    expect(assistantTurns.map((m) => m.content)).toEqual(["FIRST-ANSWER text."]);
    expect(chosen.messages.map((m) => m.content).join("\n")).not.toContain("SECOND-ANSWER");

    // Chosen scenes: required, never past the chosen point unless whole-novel.
    const withScene = await preview(novel.id, chat("Compare the opening.", { scenes: [s1.id] }));
    expect(userText(withScene)).toContain("OPENING-SCENE");
    await fails(
      send(
        contextPreview.POST,
        `/api/v1/novels/${novel.id}/context/preview`,
        { novelId: novel.id },
        chat("Peek ahead.", { scenes: [s3.id] }),
      ),
      409,
      "resource_future",
    );
    const whole = await preview(
      novel.id,
      chat("Peek ahead.", { mode: "novel_end", sceneId: null, scenes: [s3.id] }),
    );
    expect(userText(whole)).toContain("LATER-SCENE");

    // A second turn, then only the latest message can be answered again.
    await say(novel.id, t.id, chat("Second question."));
    await fails(
      send(
        contextPreview.POST,
        `/api/v1/novels/${novel.id}/context/preview`,
        { novelId: novel.id },
        chat("", { thread: { replyTo: first.userMessage.id } }),
      ),
      409,
      "not_latest_message",
    );

    // Export: the author's messages and the chosen answers.
    const exported = await send(threadExport.GET, `/api/v1/chat/threads/${t.id}/export`, {
      threadId: t.id,
    });
    expect(exported.headers.get("content-type")).toContain("text/markdown");
    const md = await exported.text();
    expect(md).toContain("# Who keeps the lighthouse?");
    expect(md).toContain("**You:**\n\nSecond question.");
    expect(md.match(/\*\*Answer \(/g)).toHaveLength(2);
  });

  it("drops the oldest turns when space runs out, keeps chosen ones, and saves the author's words if the run can't start", async () => {
    const { novel, scenes, model } = await setup(1);
    const s1 = scenes[0] as SceneDto;
    const t = await thread(novel.id);
    const base = { task: "chat", sceneId: s1.id, modelId: model.id };
    const firstSent = await say(novel.id, t.id, {
      ...base,
      request: `OLDEST ${"long words ".repeat(300)}`,
      thread: { id: t.id },
    });
    await say(novel.id, t.id, { ...base, request: "NEWER short.", thread: { id: t.id } });
    // 4 096 context − 1 024 answer: the old long turn and its long echo can't all fit.
    const pv = await preview(novel.id, {
      ...base,
      request: "Now?",
      thread: { id: t.id },
      parameters: { maxOutput: 3000 },
    });
    const turns = pv.manifest.filter((m) => m.type === "message");
    expect(turns.find((m) => m.label.startsWith("You: OLDEST"))?.status).toBe("dropped");
    expect(turns.find((m) => m.label.startsWith("You: NEWER"))?.status).toBe("included");
    expect(pv.messages.map((m) => m.content).join("\n")).not.toContain("OLDEST");
    // Chosen: required, so it is sent or the preview says it doesn't fit.
    const chosen = await preview(novel.id, {
      ...base,
      request: "Now?",
      thread: { id: t.id, messages: [firstSent.userMessage.id] },
      parameters: { maxOutput: 3000 },
    });
    const old = chosen.manifest.find((m) => m.id === firstSent.userMessage.id);
    expect(old?.reason).toBe("explicit");
    expect(old?.status).toBe("included");

    // Model switched off after the preview: refused before anything is saved (the
    // composer still holds the words).
    const context = { ...base, request: "Kept words.", thread: { id: t.id } };
    const ready = await preview(novel.id, context);
    await db.modelDefinition.update({ where: { id: model.id }, data: { enabled: false } });
    const res = await send(
      threadSend.POST,
      `/api/v1/chat/threads/${t.id}/send`,
      { threadId: t.id },
      {
        context,
        previewHash: ready.previewHash,
      },
    );
    expect(res.status).toBe(409);
    const d = await detail(t.id);
    expect(d.messages.some((m) => m.content === "Kept words.")).toBe(false);
  });

  it("asks for an answer of a chosen length, exactly as the preview shows (ADR-144)", async () => {
    const { novel, scenes, model } = await setup(1);
    const s1 = scenes[0] as SceneDto;
    const t = await thread(novel.id);
    const base = {
      task: "chat",
      sceneId: s1.id,
      modelId: model.id,
      request: "Who keeps the lighthouse?",
      thread: { id: t.id },
    };
    const automatic = await preview(novel.id, base);
    expect(JSON.stringify(automatic.messages)).not.toContain("words.)");
    const short = await preview(novel.id, { ...base, answerWords: 150 });
    expect(short.messages.at(-1)?.content).toMatch(
      /Who keeps the lighthouse\?\n\n\(Answer in about 150 words\.\)$/,
    );
    expect(short.parameters.maxOutput).toBe(812);
    expect(short.budget.reservedOutput).toBe(812);
    expect(short.previewHash).not.toBe(automatic.previewHash);

    const sent = await say(novel.id, t.id, { ...base, answerWords: 150 });
    // The author's own words are kept as written; the length is kept as a choice.
    expect(sent.userMessage.content).toBe("Who keeps the lighthouse?");
    expect(sent.userMessage.choices?.answerWords).toBe(150);
    expect(sent.assistantMessage.run?.parameters.maxOutput).toBe(812);

    // A length that can't fit is refused with the reason, never quietly shortened.
    const huge = await preview(novel.id, { ...base, answerWords: 10_000 });
    expect(huge.ready).toBe(false);
    expect(huge.issues.some((i) => i.code === "required_too_large")).toBe(true);
    for (const bad of [
      { ...base, answerWords: 5 },
      { ...base, answerWords: 1.5 },
      { task: "summary", sceneId: s1.id, modelId: model.id, answerWords: 150 },
    ])
      expect(
        (
          await send(
            contextPreview.POST,
            `/api/v1/novels/${novel.id}/context/preview`,
            { novelId: novel.id },
            bad,
          )
        ).status,
      ).toBe(400);
  });

  it("lists names from your chats on an entry only when the novel's switch is on, and counts them nowhere (WSH-009)", async () => {
    const { novel, scenes, model } = await setup(1);
    const s1 = scenes[0] as SceneDto;
    const make = (name: string, extra: object = {}) =>
      ok<{ id: string }>(
        send(
          novelCodex.POST,
          `/api/v1/novels/${novel.id}/codex`,
          { novelId: novel.id },
          { type: "character", name, ...extra },
        ),
        201,
      );
    const mira = await make("Mira");
    const mast = await make("Mira Mast");
    const base = { task: "chat", sceneId: s1.id, modelId: model.id };
    const t = await thread(novel.id);
    await say(novel.id, t.id, {
      ...base,
      request: "Would Mira climb the Mira Mast at night?",
      thread: { id: t.id },
    });
    const look = (entryId: string, as = cookie) =>
      send(
        entryChats.GET,
        `/api/v1/novels/${novel.id}/codex/${entryId}/chat-mentions`,
        { novelId: novel.id, entryId },
        undefined,
        undefined,
        as,
      );
    expect(await ok<ChatMentionsDto>(look(mira.id))).toEqual({
      enabled: false,
      mentions: [],
      more: false,
    });

    const current = await ok<NovelDto>(
      send(novelItem.GET, `/api/v1/novels/${novel.id}`, { novelId: novel.id }),
    );
    expect(current.chatMentions).toBe(false);
    const switched = await ok<NovelDto>(
      send(
        novelItem.PATCH,
        `/api/v1/novels/${novel.id}`,
        { novelId: novel.id },
        { expectedVersion: current.version, chatMentions: true },
        "PATCH",
      ),
    );
    expect(switched.chatMentions).toBe(true);

    const found = await ok<ChatMentionsDto>(look(mira.id));
    const mine = found.mentions.filter((m) => m.from === "you");
    // "Mira Mast" is the longer name of another entry, so it is not a mention of Mira.
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      threadId: t.id,
      threadTitle: "Would Mira climb the Mira Mast at night?",
      archived: false,
      candidates: [],
    });
    expect(splitExcerpt(mine[0]?.excerpt ?? "")).toEqual({
      before: "Would ",
      match: "Mira",
      after: " climb the Mira Mast at night?",
    });
    expect((await ok<ChatMentionsDto>(look(mast.id))).mentions.length).toBeGreaterThan(0);

    // An answer names its message; an answer that was not chosen is not listed.
    const answer = await db.chatMessage.findFirstOrThrow({
      where: { threadId: t.id, role: "assistant" },
    });
    await db.generationRun.update({
      where: { id: answer.runId ?? "" },
      data: { output: "Mira would not." },
    });
    const answers = async () =>
      (await ok<ChatMentionsDto>(look(mira.id))).mentions.filter((m) => m.from === "answer");
    expect(await answers()).toMatchObject([{ messageId: answer.replyToId }]);
    await db.chatMessage.update({ where: { id: answer.id }, data: { selected: false } });
    expect(await answers()).toEqual([]);
    await db.chatMessage.update({ where: { id: answer.id }, data: { selected: true } });

    // Nothing of it reaches the mention index, so not the counts, the graph or AI context.
    expect(await db.mention.count({ where: { entryId: mira.id } })).toBe(0);
    const tab = await ok<EntryMentionsDto>(
      send(entryMentions.GET, `/api/v1/codex/entries/${mira.id}/mentions`, { entryId: mira.id }),
    );
    expect(tab.counts).toMatchObject({ mentions: 0, scenes: 0 });
    expect(JSON.stringify(tab)).not.toContain("climb");
    const other = await thread(novel.id);
    const pv = await preview(novel.id, {
      ...base,
      request: "Tell me about Mira.",
      thread: { id: other.id },
    });
    expect(JSON.stringify(pv.messages)).not.toContain("climb");

    // Only the author's own chats, and only of a novel they can read.
    await createOtherWorkspace();
    const stranger = await signIn(OTHER.email, OTHER.password);
    await fails(look(mira.id, stranger), 404, "not_found");
    expect((await look(mira.id, "")).status).toBe(401);
    await db.chatThread.deleteMany({ where: { id: t.id } });
    expect((await ok<ChatMentionsDto>(look(mira.id))).mentions).toEqual([]);
  });

  it("threads are private to their author; archive blocks sending; delete removes chat only", async () => {
    const { novel, scenes, model } = await setup(1);
    const s1 = scenes[0] as SceneDto;
    await write(s1.id, 0, p("Unchanged prose."));
    const t = await thread(novel.id);
    await say(novel.id, t.id, {
      task: "chat",
      sceneId: s1.id,
      modelId: model.id,
      request: "Hi.",
      thread: { id: t.id },
    });
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    await fails(
      send(
        threadItem.GET,
        `/api/v1/chat/threads/${t.id}`,
        { threadId: t.id },
        undefined,
        undefined,
        other,
      ),
      404,
      "not_found",
    );
    let current = (await detail(t.id)).thread;
    const archived = await ok<ChatThreadDto>(
      send(
        threadItem.PATCH,
        `/api/v1/chat/threads/${t.id}`,
        { threadId: t.id },
        { expectedVersion: current.version, archived: true },
        "PATCH",
      ),
    );
    expect(archived.archivedAt).not.toBeNull();
    const list = await ok<ChatThreadDto[]>(
      send(novelThreads.GET, `/api/v1/novels/${novel.id}/chat/threads`, { novelId: novel.id }),
    );
    expect(list).toEqual([]);
    await fails(
      send(
        contextPreview.POST,
        `/api/v1/novels/${novel.id}/context/preview`,
        { novelId: novel.id },
        {
          task: "chat",
          sceneId: s1.id,
          modelId: model.id,
          request: "Again?",
          thread: { id: t.id },
        },
      ),
      409,
      "thread_archived",
    );
    current = (await detail(t.id)).thread;
    await fails(
      send(
        threadItem.PATCH,
        `/api/v1/chat/threads/${t.id}`,
        { threadId: t.id },
        { expectedVersion: current.version - 1, title: "Stale" },
        "PATCH",
      ),
      409,
      "version_conflict",
    );
    const del = await send(
      threadItem.DELETE,
      `/api/v1/chat/threads/${t.id}`,
      { threadId: t.id },
      { expectedVersion: current.version },
      "DELETE",
    );
    expect(del.status).toBe(204);
    expect(await db.chatMessage.count()).toBe(0);
    expect(await db.generationRun.count()).toBe(1); // AI history keeps the run
    const content = await ok<ContentDto>(
      send(sceneContent.GET, `/api/v1/scenes/${s1.id}/content`, { sceneId: s1.id }),
    );
    expect(JSON.stringify(content.doc)).toContain("Unchanged prose.");
    const audit = await db.auditEvent.findFirst({ where: { action: "chat.thread_delete" } });
    expect(audit?.metadata).toEqual({ novelId: novel.id, messages: 2 });
  });
});
