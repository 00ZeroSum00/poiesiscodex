import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as connectionModels from "@/app/api/v1/ai/connections/[connectionId]/models/route.ts";
import * as connections from "@/app/api/v1/ai/connections/route.ts";
import * as modelItem from "@/app/api/v1/ai/models/[modelId]/route.ts";
import * as personaModel from "@/app/api/v1/ai/personas/model/route.ts";
import * as personas from "@/app/api/v1/ai/personas/route.ts";
import * as runItem from "@/app/api/v1/ai/runs/[runId]/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as contextPreview from "@/app/api/v1/novels/[novelId]/context/preview/route.ts";
import * as contextRun from "@/app/api/v1/novels/[novelId]/context/run/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as promptItem from "@/app/api/v1/prompts/[promptId]/route.ts";
import * as prompts from "@/app/api/v1/prompts/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import { settled } from "@/server/ai/executor.ts";
import { db } from "@/server/db/client.ts";
import type { DiscoveryDto, ModelDto, RunDto } from "@/shared/schemas/ai.ts";
import { FINISHED_STATUSES } from "@/shared/schemas/ai.ts";
import type { ContextPreviewDto } from "@/shared/schemas/context.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { PersonaDto } from "@/shared/schemas/personas.ts";
import type { PromptDto } from "@/shared/schemas/prompts.ts";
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

// Personas (P13-01, ADR-121, PRM-015/016): the built-ins, a chosen persona in place of the
// default voice or at the start, in the preview hash, manifest and run; the preferred model
// is a suggestion that is never applied silently; scope and workspace isolation.

const PORT = 39412;
const FAKE_OLLAMA = `http://127.0.0.1:${String(PORT)}`;
let ollama: FakeServer;
let cookie = "";

beforeAll(async () => {
  ollama = await startFakeOllama(PORT);
});

beforeEach(async () => {
  await settled();
  await resetDb();
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await settled().catch(() => undefined);
  await ollama.close();
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];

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

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

async function setup() {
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
  const scene = await ok<SceneDto>(
    send(
      chapterScenes.POST,
      `/api/v1/chapters/${chapter.id}/scenes`,
      { chapterId: chapter.id },
      { title: "Harbour" },
    ),
    201,
  );
  const saved = await ok<{ version: number }>(
    send(
      sceneContent.PUT,
      `/api/v1/scenes/${scene.id}/content`,
      { sceneId: scene.id },
      {
        expectedVersion: 0,
        clientId: "tab-persona01",
        schemaVersion: 1,
        doc: { type: "doc", content: [p("Nell counted the lamps along the quay.")] },
      },
      "PUT",
    ),
  );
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
  const model = (name: string) => found.models.find((m) => m.modelId === name) as ModelDto;
  return {
    novel,
    scene,
    contentVersion: saved.version,
    small: model("fake-small:1b"),
    think: model("fake-think:2b"),
  };
}

const preview = (novelId: string, body: Record<string, unknown>) =>
  ok<ContextPreviewDto>(
    send(contextPreview.POST, `/api/v1/novels/${novelId}/context/preview`, { novelId }, body),
  );

const list = (novelId?: string) =>
  ok<PersonaDto[]>(
    send(
      personas.GET,
      `/api/v1/ai/personas${novelId ? `?novelId=${novelId}` : ""}`,
      {},
      undefined,
      "GET",
    ),
  );

const setModel = (body: Record<string, unknown>, as = cookie) =>
  send(personaModel.PUT, "/api/v1/ai/personas/model", {}, body, "PUT", as);

const system = (pv: ContextPreviewDto) => pv.messages.find((m) => m.role === "system")?.content;

async function finished(id: string): Promise<RunDto> {
  const until = Date.now() + 10_000;
  for (;;) {
    const r = await ok<RunDto>(send(runItem.GET, `/api/v1/ai/runs/${id}`, { runId: id }));
    if (FINISHED_STATUSES.includes(r.status)) return r;
    if (Date.now() > until) throw new Error(`run still ${r.status}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("personas", () => {
  it("lists the built-ins with Writing partner as the default voice", async () => {
    const all = await list();
    expect(all.map((x) => x.name)).toEqual([
      "Writing partner",
      "Creative Writer",
      "Literary Editor",
      "Narrative Architect",
      "Continuity Cop",
    ]);
    expect(all.filter((x) => x.isDefaultVoice).map((x) => x.id)).toEqual([
      "builtin:writing-partner",
    ]);
    expect(all.every((x) => x.builtIn && x.model === null && x.preferenceVersion === 0)).toBe(true);
  });

  it("a chosen persona replaces the default voice, changes the hash and is recorded on the run", async () => {
    const { novel, scene, small } = await setup();
    const base = {
      task: "chat",
      sceneId: scene.id,
      modelId: small.id,
      request: "Is the quay scene consistent?",
    };
    const plain = await preview(novel.id, base);
    expect(plain.persona).toBeNull();
    expect(system(plain)).toContain("careful writing partner");
    expect(plain.manifest.some((m) => m.type === "persona")).toBe(false);

    const cop = await preview(novel.id, { ...base, personaId: "builtin:continuity-cop" });
    expect(cop.ready, JSON.stringify(cop.issues)).toBe(true);
    expect(cop.persona).toEqual({
      id: "builtin:continuity-cop",
      ref: "builtin:continuity-cop@1",
      name: "Continuity Cop",
      placement: "replaced",
    });
    expect(system(cop)).toContain("strict continuity checker");
    expect(system(cop)).not.toContain("careful writing partner");
    expect(cop.previewHash).not.toBe(plain.previewHash);
    expect(cop.manifest.find((m) => m.type === "persona")).toMatchObject({
      label: "Persona: Continuity Cop",
      reason: "explicit",
      status: "included",
      note: "In place of the prompt's default voice (Writing partner).",
    });

    // The hash binds the persona: running a plain preview's hash with a persona is refused.
    const mismatch = await send(
      contextRun.POST,
      `/api/v1/novels/${novel.id}/context/run`,
      { novelId: novel.id },
      { context: { ...base, personaId: "builtin:continuity-cop" }, previewHash: plain.previewHash },
    );
    expect(mismatch.status).toBe(409);

    const started = await ok<RunDto>(
      send(
        contextRun.POST,
        `/api/v1/novels/${novel.id}/context/run`,
        { novelId: novel.id },
        { context: { ...base, personaId: "builtin:continuity-cop" }, previewHash: cop.previewHash },
      ),
      201,
    );
    await finished(started.id);
    const row = await db.generationRun.findUniqueOrThrow({ where: { id: started.id } });
    expect(row.personaRef).toBe("builtin:continuity-cop@1");
    const items = (row.contextManifest as { items: { type: string; id: string }[] }).items;
    expect(items.some((i) => i.type === "persona" && i.id === "builtin:continuity-cop@1")).toBe(
      true,
    );
    // The model received the persona, not the default voice.
    const sent = JSON.stringify(ollama.received.at(-1) ?? {});
    expect(sent).toContain("strict continuity checker");
    expect(sent).not.toContain("careful writing partner");
  });

  it("is added at the start when a prompt has no default voice; own personas follow scope", async () => {
    const { novel, scene, small } = await setup();
    const own = await ok<PromptDto>(
      send(
        prompts.POST,
        "/api/v1/prompts",
        {},
        {
          kind: "prompt",
          type: "chat",
          name: "Bare chat",
          systemTemplate: "{{> story-material}}\nAnswer briefly.",
          userTemplate: "{{request}}",
        },
      ),
      201,
    );
    const harbourmaster = await ok<PromptDto>(
      send(
        prompts.POST,
        "/api/v1/prompts",
        {},
        {
          kind: "persona",
          name: "Harbourmaster",
          slug: "harbourmaster",
          scope: { level: "novel", novelId: novel.id },
          systemTemplate: "",
          userTemplate: "You speak as a weathered harbourmaster. HARBOUR-VOICE.",
        },
      ),
      201,
    );
    const pv = await preview(novel.id, {
      task: "chat",
      sceneId: scene.id,
      modelId: small.id,
      promptId: own.id,
      personaId: harbourmaster.id,
      request: "Who keeps the lamps?",
    });
    expect(pv.ready, JSON.stringify(pv.issues)).toBe(true);
    expect(pv.persona?.placement).toBe("added");
    expect(system(pv)?.startsWith("You speak as a weathered harbourmaster. HARBOUR-VOICE.")).toBe(
      true,
    );
    expect(pv.manifest.find((m) => m.type === "persona")?.note).toBe(
      "Added at the start: this prompt has no default voice to replace.",
    );
    expect((await list(novel.id)).map((x) => x.name)).toContain("Harbourmaster");

    // Another novel can't see a novel's persona; an archived persona can't be chosen.
    const other = await ok<NovelDto>(
      send(novels.POST, "/api/v1/novels", {}, { title: "Other book" }),
      201,
    );
    expect((await list(other.id)).map((x) => x.name)).not.toContain("Harbourmaster");
    const otherAct = await ok<ActDto>(
      send(novelActs.POST, `/api/v1/novels/${other.id}/acts`, { novelId: other.id }, {}),
      201,
    );
    const otherChapter = await ok<ChapterDto>(
      send(actChapters.POST, `/api/v1/acts/${otherAct.id}/chapters`, { actId: otherAct.id }, {}),
      201,
    );
    const otherScene = await ok<SceneDto>(
      send(
        chapterScenes.POST,
        `/api/v1/chapters/${otherChapter.id}/scenes`,
        { chapterId: otherChapter.id },
        {},
      ),
      201,
    );
    const elsewhere = await send(
      contextPreview.POST,
      `/api/v1/novels/${other.id}/context/preview`,
      { novelId: other.id },
      {
        task: "chat",
        sceneId: otherScene.id,
        modelId: small.id,
        personaId: harbourmaster.id,
        request: "Hello",
      },
    );
    expect(elsewhere.status).toBe(404);
    const archived = await send(
      promptItem.DELETE,
      `/api/v1/prompts/${harbourmaster.id}`,
      { promptId: harbourmaster.id },
      { expectedVersion: harbourmaster.version },
      "DELETE",
    );
    expect(archived.status).toBe(204);
    expect((await list(novel.id)).map((x) => x.name)).not.toContain("Harbourmaster");
    // A prompt that isn't a persona can't be chosen as one.
    const notPersona = await send(
      contextPreview.POST,
      `/api/v1/novels/${novel.id}/context/preview`,
      { novelId: novel.id },
      {
        task: "chat",
        sceneId: scene.id,
        modelId: small.id,
        personaId: "builtin:chat-brainstorm",
        request: "Hello",
      },
    );
    expect(notPersona.status).toBe(404);
  });

  it("a preferred model is suggested, never applied silently; changes need the version", async () => {
    const { novel, scene, small, think } = await setup();
    const set = await ok<PersonaDto>(
      setModel({ personaId: "builtin:literary-editor", modelId: think.id, expectedVersion: 0 }),
    );
    expect(set.model).toMatchObject({ id: think.id, usable: true, reason: null });
    expect(set.preferenceVersion).toBe(1);
    // Stale version: refused, nothing changed.
    expect(
      (
        await setModel({
          personaId: "builtin:literary-editor",
          modelId: small.id,
          expectedVersion: 0,
        })
      ).status,
    ).toBe(409);

    const base = {
      task: "chat",
      sceneId: scene.id,
      personaId: "builtin:literary-editor",
      request: "Tighten this.",
    };
    // The author's model is used; the preview says the persona prefers another.
    const other = await preview(novel.id, { ...base, modelId: small.id });
    expect(other.model.id).toBe(small.id);
    expect(other.ready).toBe(true);
    expect(other.issues.find((i) => i.code === "persona_model_other")?.message).toBe(
      `Literary Editor is set to use ${think.displayName}; this run uses ${small.displayName}.`,
    );
    const same = await preview(novel.id, { ...base, modelId: think.id });
    expect(same.issues.some((i) => i.code.startsWith("persona_model"))).toBe(false);

    // The preferred model is turned off: the reason is given and the run keeps its model.
    const fresh = await db.modelDefinition.findUniqueOrThrow({ where: { id: think.id } });
    await ok(
      send(
        modelItem.PATCH,
        `/api/v1/ai/models/${think.id}`,
        { modelId: think.id },
        { expectedVersion: fresh.version, enabled: false },
        "PATCH",
      ),
    );
    const listed = (await list()).find((x) => x.id === "builtin:literary-editor");
    expect(listed?.model).toMatchObject({
      usable: false,
      reason: "The model is turned off in AI models.",
    });
    const off = await preview(novel.id, { ...base, modelId: small.id });
    expect(off.model.id).toBe(small.id);
    expect(off.ready).toBe(true);
    expect(off.issues.find((i) => i.code === "persona_model_unavailable")?.message).toBe(
      `Literary Editor is set to use ${think.displayName}, which can't be used now: The model is turned off in AI models. This run uses ${small.displayName}.`,
    );

    // Clearing the preference.
    const cleared = await ok<PersonaDto>(
      setModel({ personaId: "builtin:literary-editor", modelId: null, expectedVersion: 1 }),
    );
    expect(cleared.model).toBeNull();
    expect(cleared.preferenceVersion).toBe(0);
    expect(await db.personaModel.count()).toBe(0);
    const audit = await db.auditEvent.findMany({ where: { action: "ai.persona_model" } });
    expect(audit.map((a) => a.metadata)).toEqual([
      { builtIn: true, cleared: false },
      { builtIn: true, cleared: true },
    ]);
  });

  it("another workspace can't set or see this workspace's preferences", async () => {
    const { think } = await setup();
    await ok(
      setModel({ personaId: "builtin:creative-writer", modelId: think.id, expectedVersion: 0 }),
    );
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const theirs = await ok<PersonaDto[]>(
      send(personas.GET, "/api/v1/ai/personas", {}, undefined, "GET", other),
    );
    expect(theirs.find((x) => x.id === "builtin:creative-writer")?.model).toBeNull();
    // Our model id is not theirs to use.
    expect(
      (
        await setModel(
          { personaId: "builtin:creative-writer", modelId: think.id, expectedVersion: 0 },
          other,
        )
      ).status,
    ).toBe(404);
    expect(
      (await setModel({ personaId: "builtin:chat-brainstorm", modelId: null, expectedVersion: 0 }))
        .status,
    ).toBe(404);
    expect((await send(personas.GET, "/api/v1/ai/personas", {}, undefined, "GET", "")).status).toBe(
      401,
    );
  });
});
