import { writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as connectionModels from "@/app/api/v1/ai/connections/[connectionId]/models/route.ts";
import * as connections from "@/app/api/v1/ai/connections/route.ts";
import * as modelItem from "@/app/api/v1/ai/models/[modelId]/route.ts";
import * as runCancel from "@/app/api/v1/ai/runs/[runId]/cancel/route.ts";
import * as runOutcome from "@/app/api/v1/ai/runs/[runId]/outcome/route.ts";
import * as runItem from "@/app/api/v1/ai/runs/[runId]/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as threadExport from "@/app/api/v1/chat/threads/[threadId]/export/route.ts";
import * as threadItem from "@/app/api/v1/chat/threads/[threadId]/route.ts";
import * as threadSend from "@/app/api/v1/chat/threads/[threadId]/send/route.ts";
import * as entryProgressions from "@/app/api/v1/codex/entries/[entryId]/progressions/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelThreads from "@/app/api/v1/novels/[novelId]/chat/threads/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as contextPreview from "@/app/api/v1/novels/[novelId]/context/preview/route.ts";
import * as contextRun from "@/app/api/v1/novels/[novelId]/context/run/route.ts";
import * as extractPreview from "@/app/api/v1/novels/[novelId]/extract/preview/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneDrafts from "@/app/api/v1/scenes/[sceneId]/ai-drafts/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import { settled } from "@/server/ai/executor.ts";
import { db } from "@/server/db/client.ts";
import type { DiscoveryDto, ModelDto, RunDto } from "@/shared/schemas/ai.ts";
import { FINISHED_STATUSES } from "@/shared/schemas/ai.ts";
import type {
  ChatSendResultDto,
  ChatThreadDetailDto,
  ChatThreadDto,
} from "@/shared/schemas/chat.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";
import type { ContextPreviewDto } from "@/shared/schemas/context.ts";
import type { ExtractPreviewDto } from "@/shared/schemas/extract.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { ContentDto } from "@/shared/schemas/manuscript.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
import { OWNER, call, createOwner, makeRequest, resetDb, signIn } from "../integration/helpers.ts";

// Phase 9 gate with a real local model (opt-in `pnpm test:ai-gate`; never part of verify).
// Everything goes through the app's own route handlers and services, against the Ollama at
// AI_GATE_URL (default http://127.0.0.1:11434), in the disposable `poiesis_test` database with
// a synthetic novel. Every outgoing HTTP request is recorded: only that one local origin may
// appear. Nothing about Ollama or the host is changed.
//   AI_GATE_MODEL  model to use (default qwen3.5:9b)
//   AI_GATE_OUT    optional path for a JSON record of the result

const URL_ = process.env.AI_GATE_URL ?? "http://127.0.0.1:11434";
const MODEL = process.env.AI_GATE_MODEL ?? "qwen3.5:9b";
const outgoing: string[] = [];
let cookie = "";

type Handler = Parameters<typeof call>[0];
const send = (
  handler: Handler,
  path: string,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
) =>
  call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie,
    }),
    params,
  );

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

function hostOf(args: unknown[]): string {
  const first = args[0];
  if (typeof first === "string") return new URL(first).host;
  if (first instanceof URL) return first.host;
  const o = first as { host?: string; hostname?: string; port?: number | string };
  return `${o.hostname ?? o.host ?? "?"}:${String(o.port ?? "")}`;
}

beforeAll(async () => {
  for (const mod of [http, https]) {
    const original = mod.request.bind(mod);
    vi.spyOn(mod, "request").mockImplementation((...args: unknown[]) => {
      outgoing.push(hostOf(args));
      return (original as (...a: unknown[]) => http.ClientRequest)(...args);
    });
  }
  const fetchOriginal = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    outgoing.push(new URL(input instanceof Request ? input.url : String(input)).host);
    return fetchOriginal(input, init);
  });
  await settled();
  await resetDb();
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await settled().catch(() => undefined);
  vi.restoreAllMocks();
  await db.$disconnect();
});

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]) => ({ type: "doc", content });

async function finished(id: string): Promise<RunDto> {
  const until = Date.now() + 540_000;
  for (;;) {
    const r = await ok<RunDto>(send(runItem.GET, `/api/v1/ai/runs/${id}`, { runId: id }));
    if (FINISHED_STATUSES.includes(r.status)) return r;
    if (Date.now() > until) throw new Error(`run still ${r.status}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

it("writes a beat with the right Codex state, keeps the scene on cancel, saves chat", async () => {
  const record: Record<string, unknown> = { url: URL_, model: MODEL };

  // A synthetic novel: four scenes; Nell's state changes in scene 2 and again in scene 4.
  const novel = await ok<NovelDto>(send(novels.POST, "/api/v1/novels", {}, { title: "Gate" }), 201);
  const act = await ok<ActDto>(
    send(novelActs.POST, `/api/v1/novels/${novel.id}/acts`, { novelId: novel.id }, { title: "I" }),
    201,
  );
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, `/api/v1/acts/${act.id}/chapters`, { actId: act.id }, { title: "A" }),
    201,
  );
  const scenes: SceneDto[] = [];
  for (let i = 0; i < 4; i++) {
    const afterId = scenes.at(-1)?.id;
    scenes.push(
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
  const [s1, s2, s3, s4] = scenes as [SceneDto, SceneDto, SceneDto, SceneDto];
  const write = (scene: SceneDto, content: unknown[]) =>
    ok<ContentDto>(
      send(
        sceneContent.PUT,
        `/api/v1/scenes/${scene.id}/content`,
        { sceneId: scene.id },
        {
          expectedVersion: 0,
          clientId: "tab-aigate001",
          schemaVersion: 1,
          doc: doc(...content),
        },
        "PUT",
      ),
    );
  await write(s1, [p("Nell climbed the lighthouse stairs at dusk.")]);
  const third = await write(s3, [
    p("Nell watched the fog roll over the rocks."),
    {
      type: "sceneBeat",
      attrs: {
        id: "gate-beat",
        instruction: "Nell hears a ship's bell in the fog and goes down to the shore.",
        countWords: false,
        export: false,
        aiVisible: true,
      },
    },
  ]);
  await write(s4, [p("Morning came.")]);
  const nell = await ok<EntryDto>(
    send(
      novelCodex.POST,
      `/api/v1/novels/${novel.id}/codex`,
      { novelId: novel.id },
      {
        type: "character",
        name: "Nell Ward",
        aliases: ["Nell"],
      },
    ),
    201,
  );
  const progression = (anchor: SceneDto, text: string) =>
    ok(
      send(
        entryProgressions.POST,
        `/api/v1/codex/entries/${nell.id}/progressions`,
        { entryId: nell.id },
        { anchorSceneId: anchor.id, operation: "append", value: doc(p(text)) },
      ),
      201,
    );
  await progression(s2, "PAST-STATE: Nell has lost her brass lantern.");
  await progression(s4, "FUTURE-STATE: Nell leaves the island for good.");

  // The real local Ollama, discovered through the app; a modest context and answer length.
  const connection = await ok<{ id: string }>(
    send(
      connections.POST,
      "/api/v1/ai/connections",
      {},
      {
        name: "Local Ollama",
        type: "ollama",
        baseUrl: URL_,
      },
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
  let model = found.models.find((m) => m.modelId === MODEL);
  if (!model) throw new Error(`${MODEL} is not installed`);
  model = await ok<ModelDto>(
    send(
      modelItem.PATCH,
      `/api/v1/ai/models/${model.id}`,
      { modelId: model.id },
      {
        expectedVersion: model.version,
        overrides: { contextWindow: 8192 },
        defaults: { maxOutput: 300, reasoning: false, temperature: 0.7 },
      },
      "PATCH",
    ),
  );
  expect(model.location).toBe("local");

  // 1. Beat: the preview has the scene-2 state and not the scene-4 one.
  const context = {
    task: "beat",
    sceneId: s3.id,
    beatId: "gate-beat",
    baseContentVersion: third.version,
    modelId: model.id,
  };
  const pv = await ok<ContextPreviewDto>(
    send(
      contextPreview.POST,
      `/api/v1/novels/${novel.id}/context/preview`,
      { novelId: novel.id },
      context,
    ),
  );
  expect(pv.ready, JSON.stringify(pv.issues)).toBe(true);
  const sent = pv.messages.map((m) => m.content).join("\n");
  expect(sent).toContain("PAST-STATE");
  expect(sent).not.toContain("FUTURE-STATE");
  expect(sent).not.toContain("Morning came.");
  record.preview = { sources: pv.manifest.length, estimate: pv.budget.estimate };

  const startedAt = performance.now();
  const run = await ok<RunDto>(
    send(
      contextRun.POST,
      `/api/v1/novels/${novel.id}/context/run`,
      { novelId: novel.id },
      {
        context,
        previewHash: pv.previewHash,
      },
    ),
    201,
  );
  const done = await finished(run.id);
  expect(done.status, done.errorMessage ?? "").toBe("completed");
  expect(done.output.trim().length).toBeGreaterThan(0);
  record.beat = {
    seconds: Math.round((performance.now() - startedAt) / 100) / 10,
    tokensIn: done.usage?.inputTokens ?? null,
    tokensOut: done.usage?.outputTokens ?? null,
    excerpt: done.output.slice(0, 160),
  };
  // A draft only: the scene is unchanged until the author applies it in the editor.
  const unchanged = await ok<ContentDto>(
    send(sceneContent.GET, `/api/v1/scenes/${s3.id}/content`, { sceneId: s3.id }),
  );
  expect(unchanged.version).toBe(third.version);
  const drafts = await ok<RunDto[]>(
    send(sceneDrafts.GET, `/api/v1/scenes/${s3.id}/ai-drafts`, { sceneId: s3.id }),
  );
  expect(drafts.map((d) => d.id)).toContain(run.id);
  await ok(
    send(
      runOutcome.POST,
      `/api/v1/ai/runs/${run.id}/outcome`,
      { runId: run.id },
      {
        outcome: "inserted",
      },
    ),
  );

  // 2. A second draft is stopped at once and dismissed; the scene stays as it was.
  const pv2 = await ok<ContextPreviewDto>(
    send(
      contextPreview.POST,
      `/api/v1/novels/${novel.id}/context/preview`,
      { novelId: novel.id },
      context,
    ),
  );
  const second = await ok<RunDto>(
    send(
      contextRun.POST,
      `/api/v1/novels/${novel.id}/context/run`,
      { novelId: novel.id },
      {
        context,
        previewHash: pv2.previewHash,
      },
    ),
    201,
  );
  await send(
    runCancel.POST,
    `/api/v1/ai/runs/${second.id}/cancel`,
    { runId: second.id },
    undefined,
    "POST",
  );
  const stopped = await finished(second.id);
  expect(["canceled", "completed"]).toContain(stopped.status);
  await ok(
    send(
      runOutcome.POST,
      `/api/v1/ai/runs/${second.id}/outcome`,
      { runId: second.id },
      {
        outcome: "dismissed",
      },
    ),
  );
  const still = await ok<ContentDto>(
    send(sceneContent.GET, `/api/v1/scenes/${s3.id}/content`, { sceneId: s3.id }),
  );
  expect(still.version).toBe(third.version);
  record.cancel = stopped.status;

  // 3. Chat: answered by the real model, saved, read back and exported.
  const thread = await ok<ChatThreadDto>(
    send(novelThreads.POST, `/api/v1/novels/${novel.id}/chat/threads`, { novelId: novel.id }, {}),
    201,
  );
  const chat = {
    task: "chat",
    sceneId: s3.id,
    modelId: model.id,
    request:
      "List two minor characters who could live near the lighthouse, as 'Name (character): one line'.",
    thread: { id: thread.id },
  };
  const pv3 = await ok<ContextPreviewDto>(
    send(
      contextPreview.POST,
      `/api/v1/novels/${novel.id}/context/preview`,
      { novelId: novel.id },
      chat,
    ),
  );
  expect(pv3.ready, JSON.stringify(pv3.issues)).toBe(true);
  expect(pv3.messages.map((m) => m.content).join("\n")).not.toContain("FUTURE-STATE");
  const chatStarted = performance.now();
  const sentChat = await ok<ChatSendResultDto>(
    send(
      threadSend.POST,
      `/api/v1/chat/threads/${thread.id}/send`,
      { threadId: thread.id },
      {
        context: chat,
        previewHash: pv3.previewHash,
      },
    ),
    201,
  );
  const answer = await finished(sentChat.assistantMessage.run?.id ?? "");
  expect(answer.status, answer.errorMessage ?? "").toBe("completed");
  const detail = await ok<ChatThreadDetailDto>(
    send(threadItem.GET, `/api/v1/chat/threads/${thread.id}`, { threadId: thread.id }),
  );
  expect(detail.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  expect(detail.messages[1]?.run?.output).toBe(answer.output);
  const exported = await (
    await send(threadExport.GET, `/api/v1/chat/threads/${thread.id}/export`, {
      threadId: thread.id,
    })
  ).text();
  expect(exported).toContain(answer.output.trim().slice(0, 40));
  const staged = await ok<ExtractPreviewDto>(
    send(
      extractPreview.POST,
      `/api/v1/novels/${novel.id}/extract/preview`,
      { novelId: novel.id },
      {
        kind: "entries",
        source: { kind: "chat_message", id: sentChat.assistantMessage.id },
      },
    ),
  );
  record.chat = {
    seconds: Math.round((performance.now() - chatStarted) / 100) / 10,
    excerpt: answer.output.slice(0, 200),
    extractedNames: staged.items.map((i) => i.name),
  };

  // 4. Only the local Ollama was contacted.
  const hosts = [...new Set(outgoing)];
  record.outgoingHosts = hosts;
  const local = new URL(URL_);
  expect(hosts.every((h) => h === local.host || h === `${local.hostname}:${local.port}`)).toBe(
    true,
  );
  if (process.env.AI_GATE_OUT)
    writeFileSync(process.env.AI_GATE_OUT, JSON.stringify(record, null, 2));
});
