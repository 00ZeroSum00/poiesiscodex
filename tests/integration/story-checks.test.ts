import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as connectionModels from "@/app/api/v1/ai/connections/[connectionId]/models/route.ts";
import * as connectionItem from "@/app/api/v1/ai/connections/[connectionId]/route.ts";
import * as connections from "@/app/api/v1/ai/connections/route.ts";
import * as runCancel from "@/app/api/v1/ai/runs/[runId]/cancel/route.ts";
import * as runs from "@/app/api/v1/ai/runs/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryProgressions from "@/app/api/v1/codex/entries/[entryId]/progressions/route.ts";
import * as entryRoute from "@/app/api/v1/codex/entries/[entryId]/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as checkPause from "@/app/api/v1/novels/[novelId]/story-checks/[checkId]/pause/route.ts";
import * as checkResume from "@/app/api/v1/novels/[novelId]/story-checks/[checkId]/resume/route.ts";
import * as checkItem from "@/app/api/v1/novels/[novelId]/story-checks/[checkId]/route.ts";
import * as checkPreview from "@/app/api/v1/novels/[novelId]/story-checks/preview/route.ts";
import * as checks from "@/app/api/v1/novels/[novelId]/story-checks/route.ts";
import * as findingItem from "@/app/api/v1/novels/[novelId]/story-findings/[findingId]/route.ts";
import * as findings from "@/app/api/v1/novels/[novelId]/story-findings/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import { settled } from "@/server/ai/executor.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import {
  abandonChecks,
  resumeInterruptedChecks,
  runCheck,
} from "@/server/services/checks/runner.ts";
import type { DiscoveryDto } from "@/shared/schemas/ai.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type {
  CheckPreviewDto,
  StoryCheckDetailDto,
  StoryCheckDto,
  StoryFindingDto,
} from "@/shared/schemas/story-checks.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
import { type FakeServer, startFakeOllama } from "../support/fake-providers.ts";
import { OWNER, call, createOwner, makeRequest, resetDb, signIn } from "./helpers.ts";

// Story checks end to end (P19-02, ADR-148): what is sent, how each kind of answer is treated,
// stopping and going on, and the author's list. Only pretend models answer.

let ollama: FakeServer;
let cookie = "";
let workspaceId = "";
let novelId = "";
let sceneIds: string[] = [];
let ines: EntryDto;
let models = new Map<string, string>();

type Handler = Parameters<typeof call>[0];

function send(handler: Handler, params: Record<string, string>, body?: unknown, method?: string) {
  return call(
    handler,
    makeRequest("/api/v1/test", {
      cookie,
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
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
  const body = (await res.json()) as { error: { code: string; details?: { reason?: string } } };
  expect(res.status, JSON.stringify(body)).toBe(status);
  expect(body.error.details?.reason ?? body.error.code).toBe(reason);
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]) => ({ type: "doc", content });

async function write(sceneId: string, ...content: unknown[]) {
  const old = await db.sceneContent.findUnique({ where: { sceneId } });
  const data = { doc: doc(...content) as object, version: (old?.version ?? 0) + 1 };
  await db.sceneContent.upsert({
    where: { sceneId },
    create: { sceneId, workspaceId, novelId, ...data },
    update: data,
  });
}

async function connect(type: "mock" | "ollama", baseUrl?: string) {
  const connection = await ok<{ id: string }>(
    send(connections.POST, {}, { name: type, type, ...(baseUrl ? { baseUrl } : {}) }),
    201,
  );
  const found = await ok<DiscoveryDto>(
    send(connectionModels.POST, { connectionId: connection.id }, undefined, "POST"),
  );
  return new Map(found.models.map((m) => [m.modelId, m.id]));
}

const patchEntry = async (id: string, body: object) =>
  ok<EntryDto>(
    send(
      entryRoute.PATCH,
      { entryId: id },
      {
        expectedVersion: (await db.codexEntry.findUniqueOrThrow({ where: { id } })).version,
        ...body,
      },
      "PATCH",
    ),
  );

const newEntry = (name: string) =>
  ok<EntryDto>(
    send(novelCodex.POST, { novelId }, { type: "character", name, scope: "novel" }),
    201,
  );

beforeAll(async () => {
  ollama = await startFakeOllama(39412);
});

beforeEach(async () => {
  await abandonChecks(db);
  await settled();
  await resetDb();
  ({ workspaceId } = await createOwner());
  cookie = await signIn(OWNER.email, OWNER.password);
  ollama.received.length = 0;
  novelId = (await ok<NovelDto>(send(novels.POST, {}, { title: "Port Sorrel" }), 201)).id;
  const act = await ok<ActDto>(send(novelActs.POST, { novelId }, { title: "I" }), 201);
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, { actId: act.id }, { title: "A" }),
    201,
  );
  sceneIds = [];
  for (let i = 0; i < 4; i++) {
    const afterId = sceneIds.at(-1);
    const scene = await ok<SceneDto>(
      send(
        chapterScenes.POST,
        { chapterId: chapter.id },
        { title: `Scene ${String(i + 1)}`, ...(afterId ? { afterId } : {}) },
      ),
      201,
    );
    sceneIds.push(scene.id);
  }
  ines = await newEntry("Ines");
  await patchEntry(ines.id, { description: doc(p("Ines has grey eyes.")) });
  await write(sceneIds[0] ?? "", p("The lamps were lit. Ines had grey eyes and no patience."));
  await write(sceneIds[1] ?? "", p("In the rain Ines had green eyes."), p("Nobody else came."));
  await write(sceneIds[2] ?? "", p("Ines walked home."));
  await write(sceneIds[3] ?? "", p("Ines had brown eyes that night."));
  models = await connect("mock");
});

afterEach(async () => {
  await abandonChecks(db);
});

afterAll(async () => {
  await settled().catch(() => undefined);
  await ollama.close();
  await db.$disconnect();
});

const options = (model: string, over: object = {}) => ({
  modelId: models.get(model) ?? "",
  gentle: false,
  ...over,
});
const preview = (check: object, texts = false) =>
  ok<CheckPreviewDto>(send(checkPreview.POST, { novelId }, { check, texts }));

async function start(model: string, over: object = {}): Promise<StoryCheckDto> {
  const check = options(model, over);
  const { previewHash } = await preview(check);
  return ok<StoryCheckDto>(send(checks.POST, { novelId }, { check, previewHash }), 201);
}

const read = (id: string) => ok<StoryCheckDetailDto>(send(checkItem.GET, { novelId, checkId: id }));

async function ended(id: string): Promise<StoryCheckDetailDto> {
  const until = Date.now() + 15_000;
  for (;;) {
    const check = await read(id);
    if (check.state !== "running") return check;
    if (Date.now() > until) throw new Error("the check did not end");
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

const check = async (model: string, over: object = {}) => ended((await start(model, over)).id);
const list = () => ok<StoryFindingDto[]>(send(findings.GET, { novelId }));
const states = (c: StoryCheckDetailDto) => c.scenes.map((s) => s.reason ?? s.state);
const [ONLY_SECOND, SECOND_AND_LAST] = [
  () => ({ sceneIds: [sceneIds[1]] }),
  () => ({ sceneIds: [sceneIds[1], sceneIds[3]] }),
];

/** Everything the author wrote, to show that a check leaves it alone. */
async function authored(): Promise<string> {
  return JSON.stringify([
    await db.scene.findMany({ orderBy: { id: "asc" } }),
    await db.sceneContent.findMany({ orderBy: { sceneId: "asc" } }),
    await db.sceneRevision.count(),
    await db.codexEntry.findMany({ orderBy: { id: "asc" } }),
    await db.codexProgression.findMany({ orderBy: { id: "asc" } }),
    await db.novel.findMany(),
  ]);
}

describe("what a check sends", () => {
  it("only what is known by that scene and may be seen by AI, exactly as previewed", async () => {
    await ok(
      send(
        entryProgressions.POST,
        { entryId: ines.id },
        { anchorSceneId: sceneIds[2], operation: "append", value: doc(p("FUTURE-CODEX scar.")) },
      ),
      201,
    );
    const vell = await newEntry("Vell");
    await patchEntry(vell.id, {
      aiVisibility: "never",
      description: doc(p("HIDDEN-ENTRY smuggler.")),
    });
    const pike = await newEntry("Pike");
    await patchEntry(pike.id, {
      aiVisibility: "manual",
      description: doc(p("MANUAL-ENTRY pilot.")),
    });
    await write(
      sceneIds[0] ?? "",
      p("The lamps were lit. Ines had grey eyes."),
      {
        type: "manuscriptSection",
        attrs: {
          id: "sec",
          title: "Aside",
          color: "slate",
          countWords: true,
          export: true,
          aiVisible: false,
        },
        content: [p("HIDDEN-SECTION Ines.")],
      },
      p("Vell and Pike met without her."),
    );
    await write(sceneIds[1] ?? "", p("Ines had green eyes. Vell and Pike laughed."));
    await write(sceneIds[2] ?? "", p("LATER-SCENE Ines walked."));
    const before = await authored();

    const seen = await preview(options("check-good", ONLY_SECOND()), true);
    expect(seen.ready).toBe(true);
    expect(seen.requests).toBe(1);
    const sent = JSON.stringify(seen.scenes[0]?.requests[0]?.messages);
    expect(sent).toContain("Ines has grey eyes.");
    expect(sent).toContain("The lamps were lit.");
    for (const secret of ["FUTURE", "HIDDEN", "MANUAL", "LATER", "without her"])
      expect(sent).not.toContain(secret);
    expect(await db.generationRun.count()).toBe(0);

    // From its own scene on, the change belongs to the Codex.
    const third = await preview(options("check-good", { sceneIds: [sceneIds[2]] }), true);
    expect(JSON.stringify(third)).toContain("FUTURE-CODEX");

    const done = await check("check-good", ONLY_SECOND());
    expect(done.state).toBe("finished");
    expect(await authored()).toBe(before);
    const run = await db.generationRun.findFirstOrThrow();
    expect(run).toMatchObject({ task: "check", providerLocation: "local", sceneId: null });
    expect(run.inputChars).toBe(
      (seen.scenes[0]?.requests[0]?.messages ?? []).map((m) => m.content).join("\n").length,
    );
  });

  it("leaves out excluded, archived and empty scenes, also as evidence, and says so", async () => {
    await db.scene.update({ where: { id: sceneIds[0] ?? "" }, data: { aiExcluded: true } });
    await db.scene.update({ where: { id: sceneIds[2] ?? "" }, data: { archivedAt: new Date() } });
    await write(sceneIds[3] ?? "", p("Rain, only rain."));
    const all = await preview(options("check-good"));
    expect(all.scenes.map((s) => s.skipped)).toEqual(["excluded", null, "nothing_to_compare"]);
    expect(all.scenes[1]?.requests[0]?.sources.map((s) => [s.mark, s.label])).toEqual([
      ["C1", "Ines"],
    ]);
    const chosen = await preview(options("check-good", { sceneIds: [sceneIds[0], sceneIds[2]] }));
    expect(chosen.ready).toBe(false);
    expect(chosen.issues[0]?.code).toBe("nothing_to_check");
    await fails(
      send(
        checks.POST,
        { novelId },
        {
          check: options("check-good", { sceneIds: [sceneIds[0], sceneIds[2]] }),
          previewHash: chosen.previewHash,
        },
      ),
      400,
      "nothing_to_check",
    );
  });

  it("refuses a changed story, cloud models, switched-off and too small ones, and unknown scenes", async () => {
    const wanted = options("check-good");
    const { previewHash } = await preview(wanted);
    await write(sceneIds[1] ?? "", p("Ines had blue eyes."));
    await fails(
      send(checks.POST, { novelId }, { check: wanted, previewHash }),
      409,
      "context_changed",
    );
    const ask = (body: object) => send(checkPreview.POST, { novelId }, { check: body });
    await fails(ask({ ...wanted, sceneIds: [newId()] }), 404, "not_found");
    await fails(ask({ ...wanted, modelId: newId() }), 404, "not_found");
    const id = models.get("check-good") ?? "";
    await db.modelDefinition.update({
      where: { id },
      data: { overrides: { contextWindow: 1024 } },
    });
    await fails(ask(wanted), 400, "context_too_small");
    await db.modelDefinition.update({ where: { id }, data: { overrides: {}, enabled: false } });
    await fails(ask(wanted), 409, "model_unavailable");
    await db.modelDefinition.update({ where: { id }, data: { enabled: true } });
    await db.modelConnection.updateMany({
      data: { location: "cloud", cloudConsentAt: new Date() },
    });
    await fails(ask(wanted), 400, "cloud_refused");
    expect(await db.generationRun.count()).toBe(0);
  });

  it("asks Ollama for the answer's shape without thinking, and for thinking only when chosen", async () => {
    models = await connect("ollama", "http://127.0.0.1:39412");
    // This server only repeats what it is told, which is no answer to a check.
    const small = await check("fake-small:1b", ONLY_SECOND());
    expect(states(small)).toEqual(["unreadable"]);
    await check("fake-think:2b", { ...ONLY_SECOND(), thinking: true });
    await check("fake-think:2b", ONLY_SECOND());
    const chats = ollama.received
      .filter((r) => r.path === "/api/chat")
      .map(
        (r) =>
          r.body as {
            model: string;
            format?: { required: string[] };
            think?: boolean;
            options: Record<string, number>;
          },
      );
    expect(chats).toHaveLength(6); // Each asked once more.
    expect(chats.every((c) => c.format?.required[0] === "findings")).toBe(true);
    expect(chats.map((c) => c.think)).toEqual([undefined, undefined, true, true, false, false]);
    expect(chats[0]?.options).toMatchObject({ num_ctx: 4096, num_predict: 1024, temperature: 0 });
  });
});

describe("any model may answer", () => {
  it("a good answer becomes findings quoted from the author's own text", async () => {
    const done = await check("check-good");
    expect(states(done)).toEqual(["checked", "checked", "checked", "checked"]);
    const found = await list();
    // Scene 2 against the entry and scene 1; scene 4 against the entry, scene 1 and scene 2.
    expect(found.map((f) => [f.sceneQuote, f.source.kind, f.sourceQuote])).toEqual([
      ["Ines had green eyes", "entry", "Ines has grey eyes"],
      ["Ines had green eyes", "scene", "Ines had grey eyes"],
      ["Ines had brown eyes", "entry", "Ines has grey eyes"],
      ["Ines had brown eyes", "scene", "Ines had grey eyes"],
      ["Ines had brown eyes", "scene", "Ines had green eyes"],
    ]);
    expect(found[0]).toMatchObject({
      status: "open",
      freshness: "current",
      certainty: "likely",
      source: { label: "Ines" },
    });
    expect(done.found).toBe(5);
  });

  it.each([
    ["check-chatty", {}, "checked", 2, {}],
    ["check-second-try", {}, "checked", 2, {}],
    ["check-thinker", {}, "checked", 2, {}],
    ["check-none", {}, "checked", 0, {}],
    ["check-repeats", {}, "checked", 2, { repeated: 4 }],
    ["check-misquote", {}, "checked", 0, { quote: 4 }],
    ["check-mixed-up", {}, "checked", 0, { quote: 2 }],
    ["check-withdraws", {}, "checked", 0, { withdrawn: 2, quote: 2 }],
    ["check-thinker", { thinking: true }, "cut_off", 0, {}],
    ["check-cut", {}, "cut_off", 0, {}],
    ["check-prose", {}, "unreadable", 0, {}],
    ["check-silent", {}, "unreadable", 0, {}],
    ["check-fails", {}, "provider", 0, {}],
    ["echo", {}, "unreadable", 0, {}],
  ])("%s %j ends as %s with %i found", async (model, over, state, found, leftOut) => {
    const done = await check(model, { ...ONLY_SECOND(), ...over });
    expect(done.state).toBe("finished");
    expect(states(done)).toEqual([state]);
    expect(done.found).toBe(found);
    expect(await list()).toHaveLength(found);
    expect(done.leftOut).toEqual({
      quote: 0,
      withdrawn: 0,
      malformed: 0,
      repeated: 0,
      known: 0,
      ...leftOut,
    });
    if (state === "provider") expect(done.scenes[0]?.detail).toContain("failed on purpose");
    // Asked again only when an answer came that couldn't be read.
    const again = ["check-second-try", "check-prose", "check-silent", "echo"].includes(model);
    expect(await db.generationRun.count()).toBe(again ? 2 : 1);
  });

  it("stops after three scenes in a row without a result, and can try them again", async () => {
    await write(sceneIds[0] ?? "", p("Ines had grey eyes."));
    const stopped = await check("check-fails");
    expect(stopped).toMatchObject({ state: "paused", reason: "three_failures" });
    expect(states(stopped)).toEqual(["provider", "provider", "provider", "waiting"]);
    // The author picks the same check up when the model works again.
    await db.storyCheck.updateMany({ data: { modelId: models.get("check-good") ?? "" } });
    await ok(send(checkResume.POST, { novelId, checkId: stopped.id }, {}));
    const done = await ended(stopped.id);
    expect(done.state).toBe("finished");
    expect(states(done)).toEqual(["checked", "checked", "checked", "checked"]);
    await fails(send(checkResume.POST, { novelId, checkId: stopped.id }, {}), 409, "check_done");
  });
});

describe("a long check", () => {
  it("runs one at a time, stops at once, and goes on from the last finished scene", async () => {
    const running = await start("check-slow", SECOND_AND_LAST());
    expect(running.state).toBe("running");
    const wanted = options("check-good");
    const { previewHash } = await preview(wanted);
    await fails(
      send(checks.POST, { novelId }, { check: wanted, previewHash }),
      409,
      "check_running",
    );
    // The author is told which novel to look in.
    const refused = await send(checks.POST, { novelId }, { check: wanted, previewHash });
    const { title } = await db.novel.findUniqueOrThrow({ where: { id: novelId } });
    expect(await refused.text()).toContain(`running in “${title}”`);
    await expect
      .poll(async () => (await read(running.id)).counts.checked, { timeout: 8000 })
      .toBe(1);
    const at = Date.now();
    const stopped = await ok<StoryCheckDto>(
      send(checkPause.POST, { novelId, checkId: running.id }, undefined, "POST"),
    );
    expect(Date.now() - at).toBeLessThan(1000);
    expect(stopped).toMatchObject({ state: "paused", reason: "by_you", now: null });
    expect(stopped.counts).toMatchObject({ checked: 1, waiting: 1 });
    expect(await db.generationRun.count({ where: { status: { in: ["queued", "running"] } } })).toBe(
      0,
    );
    await ok(send(checkResume.POST, { novelId, checkId: running.id }, {}));
    expect(states(await ended(running.id))).toEqual(["checked", "checked"]);
    // Scene 2 was not asked about again.
    expect(await db.generationRun.count({ where: { status: "completed" } })).toBe(2);
  });

  it("goes on by itself after one restart, and waits for the author after the second", async () => {
    const { id } = await start("check-slow", SECOND_AND_LAST());
    await abandonChecks(db);
    expect((await read(id)).state).toBe("running");
    await resumeInterruptedChecks(db);
    await expect.poll(async () => (await read(id)).now?.phase).toBe("answering");
    await abandonChecks(db);
    await resumeInterruptedChecks(db);
    expect(await read(id)).toMatchObject({
      state: "paused",
      reason: "interrupted",
      counts: { waiting: 2 },
    });
    await ok(send(checkResume.POST, { novelId, checkId: id }, {}));
    expect((await ended(id)).state).toBe("finished");
    expect(await list()).toHaveLength(5);
  });

  it("rests as long as the answer took unless full speed is chosen, and lets a chat in", async () => {
    const running = await start("check-slow", { ...SECOND_AND_LAST(), gentle: true });
    await expect
      .poll(async () => (await read(running.id)).now?.phase, { timeout: 5000 })
      .toBe("resting");
    // While it rests the model is free for the author.
    const chat = await ok<{ id: string }>(
      send(runs.POST, {}, { modelId: models.get("echo"), prompt: "Hello" }),
      201,
    );
    await expect
      .poll(
        async () => (await db.generationRun.findUniqueOrThrow({ where: { id: chat.id } })).status,
      )
      .toBe("completed");
    expect((await read(running.id)).now?.phase).toBe("resting");
    await ended(running.id);
    const [first, second] = await db.generationRun.findMany({
      where: { task: "check" },
      orderBy: { createdAt: "asc" },
    });
    const took = (first?.finishedAt?.getTime() ?? 0) - (first?.startedAt?.getTime() ?? 0);
    const rested = (second?.startedAt?.getTime() ?? 0) - (first?.finishedAt?.getTime() ?? 0);
    expect(took).toBeGreaterThanOrEqual(1400);
    expect(rested).toBeGreaterThanOrEqual(took - 20);
  });

  it("notices what changes meanwhile: text, AI settings, a removed scene, a switched-off model", async () => {
    const { id } = await start("check-slow", { gentle: false });
    await expect.poll(async () => (await read(id)).now?.phase).toBe("answering");
    await db.scene.update({ where: { id: sceneIds[1] ?? "" }, data: { aiExcluded: true } });
    await write(sceneIds[3] ?? "", p("Ines had violet eyes."));
    await expect.poll(async () => (await read(id)).counts.skipped, { timeout: 5000 }).toBe(1);
    await db.modelDefinition.updateMany({ data: { enabled: false } });
    const stopped = await ended(id);
    expect(stopped).toMatchObject({ state: "paused", reason: "model_unavailable" });
    await fails(send(checkResume.POST, { novelId, checkId: id }, {}), 409, "model_unavailable");
    await db.modelDefinition.updateMany({ data: { enabled: true } });
    await ok(send(checkResume.POST, { novelId, checkId: id }, {}));
    await ended(id);
    expect((await list()).map((f) => f.sceneQuote)).toEqual([
      "Ines had violet eyes",
      "Ines had violet eyes",
    ]);
  });

  it("says why when an answer is ended from outside", async () => {
    const first = await start("check-slow", ONLY_SECOND());
    const answering = async () => {
      await expect
        .poll(() => db.generationRun.count({ where: { status: "running" } }), { timeout: 5000 })
        .toBe(1);
      return db.generationRun.findFirstOrThrow({ where: { status: "running" } });
    };
    const run = await answering();
    await ok(send(runCancel.POST, { runId: run.id }, undefined, "POST"));
    expect(await ended(first.id)).toMatchObject({ state: "paused", reason: "by_you" });
    await ok(send(checkResume.POST, { novelId, checkId: first.id }, {}));
    await answering();
    const connection = await db.modelConnection.findFirstOrThrow();
    await ok(
      send(
        connectionItem.PATCH,
        { connectionId: connection.id },
        { expectedVersion: connection.version, enabled: false },
        "PATCH",
      ),
    );
    expect(await ended(first.id)).toMatchObject({
      state: "paused",
      reason: "model_unavailable",
      counts: { waiting: 1 },
    });
  });

  it("can be removed while running; what it found stays", async () => {
    const { id } = await start("check-slow", SECOND_AND_LAST());
    await expect.poll(async () => (await list()).length, { timeout: 8000 }).toBe(2);
    await ok(send(checkItem.DELETE, { novelId, checkId: id }, undefined, "DELETE"));
    await fails(send(checkItem.GET, { novelId, checkId: id }), 404, "not_found");
    expect(await list()).toHaveLength(2);
    expect((await list())[0]?.checkId).toBeNull();
    runCheck(db, id); // A leftover start finds nothing to do.
    await abandonChecks(db);
  });
});

describe("the author's list", () => {
  const mark = (f: StoryFindingDto, status: string, expectedVersion = f.version) =>
    send(findingItem.PATCH, { novelId, findingId: f.id }, { expectedVersion, status }, "PATCH");

  it("keeps each decision, and a dismissed one stays away while the text is the same", async () => {
    await check("check-good", ONLY_SECOND());
    const [first, second] = await list();
    if (!first || !second) throw new Error("two findings expected");
    const marked = await ok<StoryFindingDto>(mark(first, "dismissed"));
    expect(marked).toMatchObject({ status: "dismissed", version: 2 });
    await fails(mark(first, "to_fix", 1), 409, "version_conflict");
    await fails(mark(first, "true"), 400, "invalid_request");
    await ok(mark(second, "to_fix"));

    const again = await check("check-good", ONLY_SECOND());
    expect(again).toMatchObject({ found: 0, leftOut: { known: 2 } });
    expect((await list()).map((f) => f.status)).toEqual(["dismissed", "to_fix"]);

    // With other words it is a new statement, which the author hasn't judged.
    await write(sceneIds[1] ?? "", p("In the rain Ines had hazel eyes."));
    expect((await list()).map((f) => f.freshness)).toEqual(["gone", "gone"]);
    expect((await check("check-good", ONLY_SECOND())).found).toBe(2);
    expect((await list()).map((f) => [f.status, f.freshness])).toEqual([
      ["dismissed", "gone"],
      ["to_fix", "gone"],
      ["open", "current"],
      ["open", "current"],
    ]);
  });

  it("says when a text changed around the quotes, on either side", async () => {
    await check("check-good", ONLY_SECOND());
    const freshness = async () => (await list()).map((f) => f.freshness);
    expect(await freshness()).toEqual(["current", "current"]);
    await patchEntry(ines.id, {
      description: doc(p("Ines has grey eyes. She keeps bees.")),
    });
    expect(await freshness()).toEqual(["changed", "current"]);
    // A change of the entry at this scene counts too, though the entry itself is untouched.
    await ok(
      send(
        entryProgressions.POST,
        { entryId: ines.id },
        { anchorSceneId: sceneIds[1], operation: "replace", value: doc(p("Ines has green eyes.")) },
      ),
      201,
    );
    expect(await freshness()).toEqual(["gone", "current"]);
    await write(sceneIds[0] ?? "", p("Nothing left."));
    expect(await freshness()).toEqual(["gone", "gone"]);
    await db.codexEntry.update({ where: { id: ines.id }, data: { deletedAt: new Date() } });
    expect((await list())[0]).toMatchObject({ freshness: "gone", source: { label: "Ines" } });
  });
});
