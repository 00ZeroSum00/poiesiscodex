import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as collectionItem from "@/app/api/v1/ai/collections/[collectionId]/route.ts";
import * as collectionMove from "@/app/api/v1/ai/collections/[collectionId]/move/route.ts";
import * as collections from "@/app/api/v1/ai/collections/route.ts";
import * as connectionItem from "@/app/api/v1/ai/connections/[connectionId]/route.ts";
import * as connectionModels from "@/app/api/v1/ai/connections/[connectionId]/models/route.ts";
import * as connectionTest from "@/app/api/v1/ai/connections/[connectionId]/test/route.ts";
import * as connections from "@/app/api/v1/ai/connections/route.ts";
import * as modelItem from "@/app/api/v1/ai/models/[modelId]/route.ts";
import * as models from "@/app/api/v1/ai/models/route.ts";
import * as runCancel from "@/app/api/v1/ai/runs/[runId]/cancel/route.ts";
import * as runItem from "@/app/api/v1/ai/runs/[runId]/route.ts";
import * as runStream from "@/app/api/v1/ai/runs/[runId]/stream/route.ts";
import * as runs from "@/app/api/v1/ai/runs/route.ts";
import * as status from "@/app/api/v1/ai/status/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import { cancelRun, markInterruptedRuns, settled } from "@/server/ai/executor.ts";
import { sealSecret } from "@/server/ai/secret-box.ts";
import { hashPassword } from "better-auth/crypto";
import { MOCK_CHECK_MODELS } from "@/server/ai/providers/mock-checks.ts";
import { MOCK_MEANING_MODELS } from "@/server/ai/providers/mock-meaning.ts";
import { MOCK_MODELS } from "@/server/ai/providers/mock.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import type {
  AiStatusDto,
  CollectionDto,
  ConnectionDto,
  ConnectionTestDto,
  DiscoveryDto,
  ModelDto,
  RunDto,
  RunStreamEvent,
} from "@/shared/schemas/ai.ts";
import { FINISHED_STATUSES } from "@/shared/schemas/ai.ts";
import {
  FAKE_OPENAI_KEY,
  startFakeOllama,
  startFakeOpenAi,
  type FakeServer,
} from "../support/fake-providers.ts";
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

// AI gateway (Phase 7, AI-001…018): connections, discovery, models, collections and runs
// through the real routes, with the test provider and local fake Ollama/OpenAI servers on
// the ports listed in AI_LOCAL_ENDPOINTS for this suite. Nothing real is contacted.

const FAKE_OLLAMA = "http://127.0.0.1:39411";
const FAKE_OPENAI = "http://127.0.0.1:39412/v1";
const CLOSED = "http://127.0.0.1:9";
const EDITOR = { email: "editor@example.test", password: "an editor password long enough" };

let ollama: FakeServer;
let openai: FakeServer;
let cookie = "";
let workspaceId = "";

beforeAll(async () => {
  ollama = await startFakeOllama(39411);
  openai = await startFakeOpenAi(39412);
});

beforeEach(async () => {
  await settled();
  await resetDb();
  ({ workspaceId } = await createOwner());
  cookie = await signIn(OWNER.email, OWNER.password);
  ollama.received.length = 0;
  openai.received.length = 0;
});

afterAll(async () => {
  await settled().catch(() => undefined);
  await ollama.close();
  await openai.close();
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];

async function send(
  handler: Handler,
  path: string,
  params: Record<string, string> = {},
  options: { body?: unknown; method?: string; as?: string } = {},
): Promise<Response> {
  return call(
    handler,
    makeRequest(path, {
      ...(options.body === undefined ? {} : { body: options.body }),
      ...(options.method ? { method: options.method } : {}),
      cookie: options.as ?? cookie,
    }),
    params,
  );
}

async function ok<T>(
  handler: Handler,
  path: string,
  params: Record<string, string> = {},
  options: { body?: unknown; method?: string; as?: string } = {},
  expected = 200,
): Promise<T> {
  const res = await send(handler, path, params, options);
  const text = await res.text();
  if (res.status !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(res.status)}: ${text}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

async function failure(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  options: { body?: unknown; method?: string; as?: string },
) {
  const res = await send(handler, path, params, options);
  const body = (await res.json()) as {
    error: { code: string; message: string; details?: { category?: string; reason?: string } };
  };
  return { status: res.status, ...body.error };
}

const createConnection = (body: Record<string, unknown>) =>
  ok<ConnectionDto>(connections.POST, "/api/v1/ai/connections", {}, { body }, 201);

const refresh = (id: string) =>
  ok<DiscoveryDto>(
    connectionModels.POST,
    `/api/v1/ai/connections/${id}/models`,
    { connectionId: id },
    { method: "POST" },
  );

async function mockModels() {
  const connection = await createConnection({ name: "Test", type: "mock" });
  const found = await refresh(connection.id);
  const byName = (name: string) => {
    const model = found.models.find((m) => m.modelId === name);
    if (!model) throw new Error(`no mock model ${name}`);
    return model;
  };
  return { connection, byName };
}

const startRun = (body: Record<string, unknown>, as?: string) =>
  ok<RunDto>(runs.POST, "/api/v1/ai/runs", {}, { body, ...(as ? { as } : {}) }, 201);

const getRun = (id: string) => ok<RunDto>(runItem.GET, `/api/v1/ai/runs/${id}`, { runId: id });

async function finished(id: string, timeout = 10_000): Promise<RunDto> {
  const until = Date.now() + timeout;
  for (;;) {
    const run = await getRun(id);
    if (FINISHED_STATUSES.includes(run.status)) return run;
    if (Date.now() > until) throw new Error(`run ${id} still ${run.status}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function waitFor(id: string, wanted: RunDto["status"], minOutput = 0): Promise<RunDto> {
  const until = Date.now() + 10_000;
  for (;;) {
    const run = await getRun(id);
    if (run.status === wanted && run.output.length >= minOutput) return run;
    if (Date.now() > until) throw new Error(`run ${id} is ${run.status}, wanted ${wanted}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function addEditor(): Promise<string> {
  const userId = newId();
  await db.user.create({
    data: { id: userId, name: "Ed Itor", email: EDITOR.email, role: "member" },
  });
  await db.account.create({
    data: {
      id: newId(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(EDITOR.password),
    },
  });
  await db.membership.create({ data: { id: newId(), workspaceId, userId, role: "editor" } });
  return signIn(EDITOR.email, EDITOR.password);
}

describe("connections", () => {
  it("reports what the server allows", async () => {
    const s = await ok<AiStatusDto>(status.GET, "/api/v1/ai/status");
    expect(s).toMatchObject({ cloudAllowed: false, mockAvailable: true, encryptionKey: true });
    expect(s.localEndpoints).toContain("http://127.0.0.1:39411");
  });

  it("creates local connections; the API key is sealed and never returned", async () => {
    const local = await createConnection({
      name: "Fake Ollama",
      type: "ollama",
      baseUrl: `${FAKE_OLLAMA}/`,
    });
    expect(local).toMatchObject({
      type: "ollama",
      baseUrl: FAKE_OLLAMA,
      location: "local",
      hasSecret: false,
      enabled: true,
      maxConcurrency: 1,
      timeoutSeconds: 300,
    });
    const keyed = await createConnection({
      name: "Fake OpenAI",
      type: "openai_compatible",
      baseUrl: FAKE_OPENAI,
      apiKey: FAKE_OPENAI_KEY,
    });
    expect(keyed).toMatchObject({ hasSecret: true, secretState: "ok" });

    const row = await db.modelConnection.findUniqueOrThrow({ where: { id: keyed.id } });
    expect(row.secret).not.toContain(FAKE_OPENAI_KEY);
    const everything = JSON.stringify([
      keyed,
      await ok(connections.GET, "/api/v1/ai/connections"),
      await ok(
        connectionItem.PATCH,
        `/api/v1/ai/connections/${keyed.id}`,
        { connectionId: keyed.id },
        {
          method: "PATCH",
          body: { expectedVersion: keyed.version, name: "Renamed" },
        },
      ),
      await db.auditEvent.findMany(),
    ]);
    expect(everything).not.toContain(FAKE_OPENAI_KEY);
    expect(everything).not.toContain(row.secret);

    // Removing the key, then the model list refuses without it (401 from the fake).
    const renamed = await db.modelConnection.findUniqueOrThrow({ where: { id: keyed.id } });
    const cleared = await ok<ConnectionDto>(
      connectionItem.PATCH,
      `/api/v1/ai/connections/${keyed.id}`,
      { connectionId: keyed.id },
      { method: "PATCH", body: { expectedVersion: renamed.version, apiKey: null } },
    );
    expect(cleared.hasSecret).toBe(false);
    const refused = await failure(
      connectionModels.POST,
      `/api/v1/ai/connections/${keyed.id}/models`,
      { connectionId: keyed.id },
      { method: "POST" },
    );
    expect(refused).toMatchObject({
      status: 502,
      code: "provider_failed",
      details: { category: "auth" },
    });
  });

  it("refuses unlisted local services, metadata addresses and cloud while it is off", async () => {
    for (const [baseUrl, category] of [
      ["http://127.0.0.1:5434", "policy"],
      ["http://169.254.169.254/latest", "policy"],
      ["http://[::ffff:169.254.169.254]", "policy"],
      ["https://93.184.216.34/v1", "cloud_disabled"],
      ["http://user:pw@127.0.0.1:39411", "policy"],
      ["file:///etc/passwd", "policy"],
    ] as const) {
      const result = await failure(
        connections.POST,
        "/api/v1/ai/connections",
        {},
        {
          body: { name: "X", type: "ollama", baseUrl },
        },
      );
      expect(result, baseUrl).toMatchObject({ status: 400, details: { category } });
    }
    expect(await db.modelConnection.count()).toBe(0);
  });

  it("tests connections with sanitised outcomes", async () => {
    const good = await createConnection({ name: "Fake", type: "ollama", baseUrl: FAKE_OLLAMA });
    const down = await createConnection({ name: "Down", type: "ollama", baseUrl: CLOSED });
    const test = (id: string) =>
      ok<ConnectionTestDto>(
        connectionTest.POST,
        `/api/v1/ai/connections/${id}/test`,
        { connectionId: id },
        { method: "POST" },
      );
    expect(await test(good.id)).toMatchObject({
      ok: true,
      location: "local",
      detail: "Ollama 0.40.22-fake",
    });
    expect(await test(down.id)).toMatchObject({ ok: false, category: "unreachable" });
    const list = await ok<ConnectionDto[]>(connections.GET, "/api/v1/ai/connections");
    expect(list.find((c) => c.id === down.id)?.lastTest).toMatchObject({ ok: false });
    // The writing side does not notice: library calls work while a provider is down.
    expect((await send(novels.GET, "/api/v1/novels")).status).toBe(200);
  });

  it("archiving hides a connection and keeps its runs' history", async () => {
    const { connection, byName } = await mockModels();
    const run = await finished(
      (await startRun({ modelId: byName("echo").id, prompt: "keep me" })).id,
    );
    await ok(
      connectionItem.DELETE,
      `/api/v1/ai/connections/${connection.id}`,
      { connectionId: connection.id },
      {
        method: "DELETE",
        body: { expectedVersion: connection.version },
      },
      204,
    );
    expect(await ok<ConnectionDto[]>(connections.GET, "/api/v1/ai/connections")).toEqual([]);
    expect(await ok<ModelDto[]>(models.GET, "/api/v1/ai/models")).toEqual([]);
    expect((await getRun(run.id)).output).toBe("Echo: keep me");
  });
});

describe("discovery and model settings", () => {
  it("discovers Ollama models with provider limits, keeps owner overrides and marks missing models", async () => {
    const connection = await createConnection({
      name: "Fake",
      type: "ollama",
      baseUrl: FAKE_OLLAMA,
    });
    const first = await refresh(connection.id);
    expect(first).toMatchObject({ added: 4, updated: 0, missing: 0 });
    const small = first.models.find((m) => m.modelId === "fake-small:1b");
    expect(small?.capabilities.contextWindow).toEqual({ value: 4096, source: "provider" });
    expect(small?.capabilities.maxOutput).toEqual({ value: null, source: "unknown" });
    expect(small?.capabilities.parameterSize).toBe("1B");
    if (!small) throw new Error("missing model");

    const changed = await ok<ModelDto>(
      modelItem.PATCH,
      `/api/v1/ai/models/${small.id}`,
      { modelId: small.id },
      {
        method: "PATCH",
        body: {
          expectedVersion: small.version,
          displayName: "Small one",
          overrides: { contextWindow: 2048 },
          defaults: { temperature: 0.7, maxOutput: 200 },
        },
      },
    );
    expect(changed.capabilities.contextWindow).toEqual({ value: 2048, source: "owner" });
    expect(changed.defaults).toEqual({ temperature: 0.7, maxOutput: 200 });

    // A model the provider no longer lists is kept, unavailable, with its settings.
    await db.modelDefinition.create({
      data: {
        id: newId(),
        workspaceId,
        connectionId: connection.id,
        modelId: "retired:7b",
        displayName: "retired:7b",
      },
    });
    const second = await refresh(connection.id);
    expect(second).toMatchObject({ added: 0, updated: 4, missing: 1 });
    const again = second.models.find((m) => m.id === small.id);
    expect(again).toMatchObject({ displayName: "Small one", available: true });
    expect(again?.capabilities.contextWindow).toEqual({ value: 2048, source: "owner" });
    expect(second.models.find((m) => m.modelId === "retired:7b")).toMatchObject({
      available: false,
      usable: false,
    });
  });

  it("a stale version is refused", async () => {
    const { byName } = await mockModels();
    const echo = byName("echo");
    await ok(
      modelItem.PATCH,
      `/api/v1/ai/models/${echo.id}`,
      { modelId: echo.id },
      {
        method: "PATCH",
        body: { expectedVersion: echo.version, enabled: false },
      },
    );
    const stale = await failure(
      modelItem.PATCH,
      `/api/v1/ai/models/${echo.id}`,
      { modelId: echo.id },
      {
        method: "PATCH",
        body: { expectedVersion: echo.version, enabled: true },
      },
    );
    expect(stale.status).toBe(409);
  });

  it("an unreachable provider fails discovery with a category and changes nothing", async () => {
    const down = await createConnection({ name: "Down", type: "ollama", baseUrl: CLOSED });
    const result = await failure(
      connectionModels.POST,
      `/api/v1/ai/connections/${down.id}/models`,
      { connectionId: down.id },
      { method: "POST" },
    );
    expect(result).toMatchObject({ status: 502, details: { category: "unreachable" } });
    expect(await db.modelDefinition.count()).toBe(0);
  });

  it("collections: create, fill, reorder, rename, delete (models stay)", async () => {
    const { byName } = await mockModels();
    const a = await ok<CollectionDto>(
      collections.POST,
      "/api/v1/ai/collections",
      {},
      { body: { name: "Drafting" } },
      201,
    );
    const b = await ok<CollectionDto>(
      collections.POST,
      "/api/v1/ai/collections",
      {},
      { body: { name: "Editing" } },
      201,
    );
    const dup = await failure(
      collections.POST,
      "/api/v1/ai/collections",
      {},
      { body: { name: "Drafting" } },
    );
    expect(dup.status).toBe(409);
    const filled = await ok<CollectionDto>(
      collectionItem.PATCH,
      `/api/v1/ai/collections/${a.id}`,
      { collectionId: a.id },
      {
        method: "PATCH",
        body: { expectedVersion: a.version, modelIds: [byName("slow").id, byName("echo").id] },
      },
    );
    expect(filled.modelIds).toEqual([byName("slow").id, byName("echo").id]);
    const moved = await ok<CollectionDto[]>(
      collectionMove.POST,
      `/api/v1/ai/collections/${b.id}/move`,
      { collectionId: b.id },
      {
        body: { expectedVersion: b.version, direction: "up" },
      },
    );
    expect(moved.map((c) => c.name)).toEqual(["Editing", "Drafting"]);
    await send(
      collectionItem.DELETE,
      `/api/v1/ai/collections/${a.id}`,
      { collectionId: a.id },
      {
        method: "DELETE",
        body: { expectedVersion: filled.version },
      },
    );
    expect(
      (await ok<CollectionDto[]>(collections.GET, "/api/v1/ai/collections")).map((c) => c.name),
    ).toEqual(["Editing"]);
    expect((await ok<ModelDto[]>(models.GET, "/api/v1/ai/models")).length).toBe(
      MOCK_MODELS.length + MOCK_CHECK_MODELS.length + MOCK_MEANING_MODELS.length,
    );
  });
});

describe("permissions and isolation", () => {
  it("editors may run models but not manage them; other workspaces see nothing", async () => {
    const { connection, byName } = await mockModels();
    const editor = await addEditor();
    expect((await ok<ModelDto[]>(models.GET, "/api/v1/ai/models", {}, { as: editor })).length).toBe(
      MOCK_MODELS.length + MOCK_CHECK_MODELS.length + MOCK_MEANING_MODELS.length,
    );
    expect((await send(connections.GET, "/api/v1/ai/connections", {}, { as: editor })).status).toBe(
      404,
    );
    expect(
      (
        await send(
          connections.POST,
          "/api/v1/ai/connections",
          {},
          { as: editor, body: { name: "E", type: "mock" } },
        )
      ).status,
    ).toBe(404);
    const editorRun = await startRun({ modelId: byName("echo").id, prompt: "editor asks" }, editor);
    await settled();
    // The owner cannot read the editor's run, and vice versa.
    expect(
      (await send(runItem.GET, `/api/v1/ai/runs/${editorRun.id}`, { runId: editorRun.id })).status,
    ).toBe(404);

    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect(await ok<ModelDto[]>(models.GET, "/api/v1/ai/models", {}, { as: other })).toEqual([]);
    expect(
      (
        await send(
          connectionItem.PATCH,
          `/api/v1/ai/connections/${connection.id}`,
          { connectionId: connection.id },
          {
            as: other,
            method: "PATCH",
            body: { expectedVersion: 1, name: "Mine" },
          },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await send(
          runs.POST,
          "/api/v1/ai/runs",
          {},
          { as: other, body: { modelId: byName("echo").id, prompt: "x" } },
        )
      ).status,
    ).toBe(404);
    expect((await send(status.GET, "/api/v1/ai/status", {}, { as: "" })).status).toBe(401);
  });
});

describe("generation runs", () => {
  it("runs the test provider: draft output, parameters, no prompt stored", async () => {
    const { byName } = await mockModels();
    const prompt = "Mira counted the ships along the grey harbour wall";
    const created = await startRun({
      modelId: byName("echo").id,
      prompt,
      system: "Be brief.",
      parameters: { temperature: 0.2, reasoning: true },
    });
    expect(created.status).toBe("queued");
    expect(created.droppedParameters).toEqual(["reasoning"]);
    expect(created.parameters).toEqual({ temperature: 0.2 });
    const done = await finished(created.id);
    expect(done).toMatchObject({
      status: "completed",
      output: `Echo: ${prompt}`,
      finishReason: "stop",
      providerType: "mock",
      modelName: "echo",
    });
    expect(done.inputChars).toBe("Be brief.".length + 1 + prompt.length);
    expect(done.inputTokensEstimate).toBe(Math.ceil(done.inputChars / 4));
    expect(done.startedAt && done.firstTokenAt && done.finishedAt).toBeTruthy();
    // The prompt text is nowhere in the database (only the output echoes it, by design of "echo").
    const row = await db.generationRun.findUniqueOrThrow({ where: { id: created.id } });
    expect(JSON.stringify({ ...row, output: "" })).not.toContain("grey harbour");
    const audit = JSON.stringify(await db.auditEvent.findMany({ where: { objectId: created.id } }));
    expect(audit).toContain("ai.run_start");
    expect(audit).toContain("ai.run_finish");
    expect(audit).not.toContain("harbour");
  });

  it("runs a real adapter against the fake Ollama and records provider usage", async () => {
    const connection = await createConnection({
      name: "Fake",
      type: "ollama",
      baseUrl: FAKE_OLLAMA,
    });
    const found = await refresh(connection.id);
    const think = found.models.find((m) => m.modelId === "fake-think:2b");
    if (!think) throw new Error("missing model");
    const run = await finished(
      (
        await startRun({
          modelId: think.id,
          prompt: "low water",
          parameters: { reasoning: false, maxOutput: 50 },
        })
      ).id,
    );
    expect(run).toMatchObject({
      status: "completed",
      output: "Fake reply to: low water",
      reasoning: "Hmm. ",
    });
    expect(run.usage).toEqual({ inputTokens: 12, outputTokens: 5 });
    expect(ollama.received.find((r) => r.path === "/api/chat")?.body).toMatchObject({
      model: "fake-think:2b",
      options: { num_predict: 50 },
      think: false,
    });
  });

  it("stops a run on request and keeps what was written", async () => {
    const { byName } = await mockModels();
    const run = await startRun({ modelId: byName("slow").id, prompt: "go on" });
    await waitFor(run.id, "running", 10);
    const stopped = await ok<RunDto>(
      runCancel.POST,
      `/api/v1/ai/runs/${run.id}/cancel`,
      { runId: run.id },
      { method: "POST" },
    );
    expect(stopped.status).toBe("canceled");
    expect(stopped.output).toMatch(/^word1 word2 /);
    const again = await ok<RunDto>(
      runCancel.POST,
      `/api/v1/ai/runs/${run.id}/cancel`,
      { runId: run.id },
      { method: "POST" },
    );
    expect(again.status).toBe("canceled");
    await settled();
    expect((await getRun(run.id)).output).toBe(stopped.output);
  });

  it("cancelling closes the provider's stream (fake Ollama sees the disconnect)", async () => {
    const connection = await createConnection({
      name: "Fake",
      type: "ollama",
      baseUrl: FAKE_OLLAMA,
    });
    const found = await refresh(connection.id);
    const slow = found.models.find((m) => m.modelId === "fake-slow:1b");
    if (!slow) throw new Error("missing model");
    const before = ollama.aborted;
    const run = await startRun({ modelId: slow.id, prompt: "x" });
    await waitFor(run.id, "running", 5);
    await ok(
      runCancel.POST,
      `/api/v1/ai/runs/${run.id}/cancel`,
      { runId: run.id },
      { method: "POST" },
    );
    await expect.poll(() => ollama.aborted).toBe(before + 1);
  });

  it("a run stopped in its first moment never keeps the model working", async () => {
    const connection = await createConnection({
      name: "Fake",
      type: "ollama",
      baseUrl: FAKE_OLLAMA,
    });
    const slow = (await refresh(connection.id)).models.find((m) => m.modelId === "fake-slow:1b");
    if (!slow) throw new Error("missing model");
    const [asked, left] = [
      ollama.received.filter((r) => r.path === "/api/chat").length,
      ollama.aborted,
    ];
    // Taken from the queue, but not yet marked as running.
    const run = await startRun({ modelId: slow.id, prompt: "x" });
    await cancelRun(db, run.id);
    await settled(2000);
    expect((await getRun(run.id)).status).toBe("canceled");
    // Not asked at all, or let go of at once if the question had just been sent.
    const started = ollama.received.filter((r) => r.path === "/api/chat").length - asked;
    await expect.poll(() => ollama.aborted - left).toBe(started);
  });

  it("queues runs per connection (one at a time locally)", async () => {
    const { byName } = await mockModels();
    const first = await startRun({ modelId: byName("slow").id, prompt: "a" });
    const second = await startRun({ modelId: byName("slow").id, prompt: "b" });
    await waitFor(first.id, "running");
    const waiting = await getRun(second.id);
    expect(waiting).toMatchObject({ status: "queued", queuePosition: 1 });
    await ok(
      runCancel.POST,
      `/api/v1/ai/runs/${first.id}/cancel`,
      { runId: first.id },
      { method: "POST" },
    );
    await waitFor(second.id, "running");
    await ok(
      runCancel.POST,
      `/api/v1/ai/runs/${second.id}/cancel`,
      { runId: second.id },
      { method: "POST" },
    );
    // Cancelling a run that is still waiting never starts it.
    const third = await startRun({ modelId: byName("slow").id, prompt: "c" });
    const fourth = await startRun({ modelId: byName("slow").id, prompt: "d" });
    const canceledWaiting = await ok<RunDto>(
      runCancel.POST,
      `/api/v1/ai/runs/${fourth.id}/cancel`,
      { runId: fourth.id },
      { method: "POST" },
    );
    expect(canceledWaiting).toMatchObject({ status: "canceled", startedAt: null, output: "" });
    await ok(
      runCancel.POST,
      `/api/v1/ai/runs/${third.id}/cancel`,
      { runId: third.id },
      { method: "POST" },
    );
    await settled();
  });

  it("never falls back: an unavailable model or provider fails, and nothing else is tried", async () => {
    const { connection, byName } = await mockModels();
    const down = await createConnection({ name: "Down", type: "ollama", baseUrl: CLOSED });
    const ghost = await db.modelDefinition.create({
      data: {
        id: newId(),
        workspaceId,
        connectionId: down.id,
        modelId: "ghost:1b",
        displayName: "ghost:1b",
      },
    });
    const failed = await finished((await startRun({ modelId: ghost.id, prompt: "hello" })).id);
    expect(failed).toMatchObject({
      status: "failed",
      errorCategory: "unreachable",
      providerName: "Down",
      output: "",
    });
    expect(await db.generationRun.count()).toBe(1);

    const errored = await finished(
      (await startRun({ modelId: byName("fail").id, prompt: "x" })).id,
    );
    expect(errored).toMatchObject({
      status: "failed",
      errorCategory: "provider_error",
      output: "This answer will break ",
    });

    await ok(
      connectionItem.PATCH,
      `/api/v1/ai/connections/${connection.id}`,
      { connectionId: connection.id },
      {
        method: "PATCH",
        body: { expectedVersion: connection.version, enabled: false },
      },
    );
    const refused = await failure(
      runs.POST,
      "/api/v1/ai/runs",
      {},
      { body: { modelId: byName("echo").id, prompt: "x" } },
    );
    expect(refused).toMatchObject({ status: 409, details: { reason: "model_unavailable" } });
    expect(await db.generationRun.count()).toBe(2);
  });

  it("streams a snapshot, then text, then the final status (SSE)", async () => {
    const { byName } = await mockModels();
    const run = await startRun({
      modelId: byName("echo").id,
      prompt: "one two three four five six",
    });
    const res = await send(runStream.GET, `/api/v1/ai/runs/${run.id}/stream`, { runId: run.id });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const raw = await res.text();
    const events = raw
      .split("\n\n")
      .filter((block) => block.startsWith("data: "))
      .map((block) => JSON.parse(block.slice(6)) as RunStreamEvent);
    expect(events[0]?.type).toBe("snapshot");
    let text = events[0]?.type === "snapshot" ? events[0].run.output : "";
    for (const event of events.slice(1)) if (event.type === "text") text += event.text;
    const last = events.at(-1);
    expect(last?.type === "status" && last.run.status).toBe("completed");
    expect(text).toBe("Echo: one two three four five six");
    // A finished run streams its snapshot and closes.
    const replay = await (
      await send(runStream.GET, `/api/v1/ai/runs/${run.id}/stream`, { runId: run.id })
    ).text();
    expect(replay).toContain('"type":"snapshot"');
    expect(replay).toContain("Echo: one two three four five six");
  });

  it("runs left by a stopped process become interrupted and are never resent", async () => {
    const { byName } = await mockModels();
    const userId = (await db.user.findFirstOrThrow({ where: { email: OWNER.email } })).id;
    const id = newId();
    await db.generationRun.create({
      data: {
        id,
        workspaceId,
        userId,
        modelId: byName("echo").id,
        providerType: "mock",
        providerName: "Test",
        providerLocation: "local",
        modelName: "echo",
        task: "try",
        status: "running",
        output: "half a sen",
      },
    });
    expect(await markInterruptedRuns(db)).toBe(1);
    const run = await getRun(id);
    expect(run).toMatchObject({
      status: "interrupted",
      errorCategory: "interrupted",
      output: "half a sen",
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await db.generationRun.count()).toBe(1);
    expect((await getRun(id)).status).toBe("interrupted");
  });

  it("a key sealed with another deployment key asks to be re-entered", async () => {
    const connection = await createConnection({
      name: "Fake OA",
      type: "openai_compatible",
      baseUrl: FAKE_OPENAI,
      apiKey: FAKE_OPENAI_KEY,
    });
    const found = await refresh(connection.id);
    const model = found.models[0];
    if (!model) throw new Error("no model");
    await db.modelConnection.update({
      where: { id: connection.id },
      data: {
        secret: sealSecret(
          "x",
          { workspaceId, connectionId: connection.id },
          Buffer.alloc(32, 9).toString("base64url"),
        ),
      },
    });
    const list = await ok<ConnectionDto[]>(connections.GET, "/api/v1/ai/connections");
    expect(list[0]?.secretState).toBe("unreadable");
    const refused = await failure(
      runs.POST,
      "/api/v1/ai/runs",
      {},
      { body: { modelId: model.id, prompt: "x" } },
    );
    expect(refused).toMatchObject({ status: 400, details: { category: "not_configured" } });
  });

  it("the database refuses an enabled cloud connection without consent", async () => {
    await expect(
      db.modelConnection.create({
        data: {
          id: newId(),
          workspaceId,
          name: "Cloud",
          type: "openai_compatible",
          baseUrl: "https://93.184.216.34/v1",
          location: "cloud",
          enabled: true,
        },
      }),
    ).rejects.toThrow();
  });
});
