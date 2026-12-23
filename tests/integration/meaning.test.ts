import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as connectionModels from "@/app/api/v1/ai/connections/[connectionId]/models/route.ts";
import * as connections from "@/app/api/v1/ai/connections/route.ts";
import * as meaningRoute from "@/app/api/v1/novels/[novelId]/meaning/route.ts";
import * as checkPreview from "@/app/api/v1/novels/[novelId]/story-checks/preview/route.ts";
import * as meaningSearchRoute from "@/app/api/v1/search/meaning/route.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import {
  SETTLE_MS,
  indexNext,
  noteInterruptedIndexing,
} from "@/server/services/meaning/indexer.ts";
import type { DiscoveryDto } from "@/shared/schemas/ai.ts";
import type { MeaningResultDto, MeaningStatusDto } from "@/shared/schemas/meaning.ts";
import type { CheckPreviewDto } from "@/shared/schemas/story-checks.ts";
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

// Search by meaning end to end (P19-04, ADR-150) with pretend embedding models: what is read,
// what is found, that it keeps up with the text, and models that misbehave.

let ollama: FakeServer;
let cookie = "";
let userId = "";
let workspaceId = "";
let novelId = "";
let chapterId = "";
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
const doc = (...content: unknown[]): object => ({ type: "doc", content });

/** Saves a scene text, as long ago as the indexer waits. */
async function write(sceneId: string, ...content: unknown[]) {
  const old = await db.sceneContent.findUnique({ where: { sceneId } });
  const data = {
    doc: doc(...content),
    version: (old?.version ?? 0) + 1,
    searchText: JSON.stringify(content).toLowerCase(),
  };
  await db.sceneContent.upsert({
    where: { sceneId },
    create: {
      sceneId,
      workspaceId,
      novelId: (await db.scene.findUniqueOrThrow({ where: { id: sceneId } })).novelId,
      ...data,
    },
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

let rank = 0;
const next = () => `a${String(++rank).padStart(4, "0")}`;

async function newNovel(title: string, seriesId: string | null = null) {
  const id = newId();
  await db.novel.create({
    data: {
      id,
      workspaceId,
      title,
      libraryRank: next(),
      seriesId,
      ...(seriesId ? { seriesRank: next() } : {}),
    },
  });
  const [actId, chapter] = [newId(), newId()];
  await db.act.create({ data: { id: actId, workspaceId, novelId: id, rank: "a", title: "I" } });
  await db.chapter.create({
    data: { id: chapter, workspaceId, novelId: id, actId, rank: "a", title: "A" },
  });
  return { id, chapterId: chapter };
}

async function scene(title: string, texts: string[], where = { id: novelId, chapterId }) {
  const id = newId();
  await db.scene.create({
    data: {
      id,
      workspaceId,
      novelId: where.id,
      chapterId: where.chapterId,
      rank: next(),
      title,
    },
  });
  await write(id, ...texts.map(p));
  return id;
}

type Owner = { novelId: string } | { seriesId: string };
async function entry(name: string, text: string, owner: Owner = { novelId }, over: object = {}) {
  const id = newId();
  await db.codexEntry.create({
    data: {
      id,
      workspaceId,
      ...owner,
      type: "lore",
      name,
      description: doc(p(text)),
      research: doc(),
      searchText: `${name} ${text}`.toLowerCase(),
      ...over,
    },
  });
  return id;
}
async function musing(title: string, text: string, over: object = {}) {
  const id = newId();
  await db.snippet.create({
    data: { id, workspaceId, novelId, title, doc: doc(p(text)), ...over },
  });
  return id;
}

const status = (id = novelId) => ok<MeaningStatusDto>(send(meaningRoute.GET, { novelId: id }));
const put = (body: object, id = novelId) => send(meaningRoute.PUT, { novelId: id }, body, "PUT");
const act = (action: string) =>
  ok<MeaningStatusDto>(send(meaningRoute.POST, { novelId }, { action }));
const turnOn = (model = "meaning", id = novelId) =>
  ok<MeaningStatusDto>(put({ on: true, modelId: models.get(model) }, id));

/** The clock as the indexer sees it: everything has settled. */
const later = (ms = 0) => new Date(Date.now() + SETTLE_MS + 1000 + ms);
async function indexAll(ms = 0): Promise<number> {
  let steps = 0;
  while ((await indexNext(db, workspaceId, later(ms))) === "worked") {
    if (++steps > 100) throw new Error("the index never finishes");
  }
  return steps;
}
const find = (q: string, over: object = {}) =>
  ok<MeaningResultDto>(
    send(meaningSearchRoute.POST, {}, { q, scope: "novel", novelId, ...over }, "POST"),
  );
const titles = (r: MeaningResultDto) => r.hits.map((h) => h.title);
const sent = () =>
  ollama.received
    .filter((r) => r.path === "/api/embed")
    .flatMap((r) => (r.body as { input: string[] }).input);

beforeAll(async () => {
  ollama = await startFakeOllama(39412);
});

beforeEach(async () => {
  await resetDb();
  ({ workspaceId, userId } = await createOwner());
  cookie = await signIn(OWNER.email, OWNER.password);
  ollama.received.length = 0;
  ({ id: novelId, chapterId } = await newNovel("Port Sorrel"));
  models = await connect("mock");
});

afterAll(async () => {
  await ollama.close();
  await db.$disconnect();
});

describe("the switch", () => {
  it("takes an embedding model on this computer, and nothing else", async () => {
    expect(await status()).toMatchObject({ on: false, state: "off", model: null });
    await fails(put({ on: true }), 409, "no_model");
    await fails(put({ on: true, modelId: models.get("echo") }), 400, "not_an_embedding_model");
    await fails(put({ on: true, modelId: newId() }), 404, "not_found");
    await db.modelConnection.updateMany({
      data: { location: "cloud", cloudConsentAt: new Date() },
    });
    await fails(put({ on: true, modelId: models.get("meaning") }), 400, "cloud_refused");
    await db.modelConnection.updateMany({ data: { location: "local", enabled: false } });
    await fails(put({ on: true, modelId: models.get("meaning") }), 409, "model_unavailable");
    expect(await db.meaningIndex.count()).toBe(0);
  });

  it("reads nothing before it is on, and forgets everything when it is off", async () => {
    await scene("Gale", ["The boat went down in the gale."]);
    expect(await indexAll()).toBe(0);
    expect(await find("a ship in a storm")).toMatchObject({ state: "off", hits: [], novelsOff: 1 });
    await turnOn();
    expect(await indexAll()).toBe(1);
    expect(titles(await find("a ship in a storm"))).toEqual(["Gale"]);
    expect(await ok<MeaningStatusDto>(put({ on: false }))).toMatchObject({ on: false });
    expect(await db.passageIndex.count()).toBe(0);
    expect((await find("a ship in a storm")).hits).toEqual([]);
  });

  it("starts again with another model", async () => {
    await scene("Gale", ["The boat went down in the gale."]);
    await turnOn();
    await indexAll();
    await turnOn("meaning-other");
    expect(await status()).toMatchObject({ state: "indexing", done: 0, total: 1 });
    await indexAll();
    expect(titles(await find("a ship in a storm"))).toEqual(["Gale"]);
    // Asked again without a change, nothing is thrown away.
    await turnOn("meaning-other");
    expect(await status()).toMatchObject({ state: "ready", done: 1 });
    await act("again");
    expect(await status()).toMatchObject({ done: 0 });
  });
});

describe("what is read and found", () => {
  it("never reads or finds text hidden from AI, in the trash, or outside the novel and its series", async () => {
    models = new Map([...models, ...(await connect("ollama", ollama.url))]);
    const seriesId = newId();
    await db.series.create({
      data: { id: seriesId, workspaceId, title: "Coast", libraryRank: "a" },
    });
    await db.novel.update({ where: { id: novelId }, data: { seriesId, seriesRank: "a" } });
    const other = await newNovel("Elsewhere", seriesId);
    await scene("Gale", ["The boat went down in the gale."]);
    const mixed = await scene("Mixed", ["A storm rose."]);
    await write(mixed, p("A storm rose."), {
      type: "manuscriptSection",
      attrs: {
        id: "s",
        title: "",
        color: "slate",
        countWords: true,
        export: true,
        aiVisible: false,
      },
      content: [p("SECRET-SECTION ship storm")],
    });
    const hidden = await scene("Hidden", ["SECRET-SCENE ship storm"]);
    await db.scene.update({ where: { id: hidden }, data: { aiExcluded: true } });
    await entry("Tides", "Ships fear the storm.");
    await entry("Shoals", "The storm drives ships ashore.", { seriesId });
    await entry("Never", "SECRET-ENTRY ship storm", { novelId }, { aiVisibility: "never" });
    await entry("Trashed", "SECRET-TRASH ship storm", { novelId }, { deletedAt: new Date() });
    await musing("Idea", "What if the storm takes the ship?");
    await musing("Private", "SECRET-MUSING ship storm", { aiVisibility: "never" });
    await scene("Not mine", ["SECRET-OTHER ship storm"], other);
    await turnOn("fake-embed:1b");
    await indexAll();

    const result = await find("ship storm");
    expect(titles(result).sort()).toEqual(["Gale", "Idea", "Mixed", "Shoals", "Tides"]);
    expect(result).toMatchObject({ state: "ready", total: 5, done: 5, unreadable: 0 });
    expect(result.hits.find((h) => h.title === "Shoals")).toMatchObject({
      kind: "entry",
      ownerKind: "series",
      ownerTitle: "Coast",
      novelId,
    });
    expect(sent().length).toBeGreaterThan(5);
    expect(JSON.stringify(ollama.received)).not.toContain("SECRET");

    // The other book of the series: off there, so not even the shared entry is offered.
    expect((await find("ship storm", { novelId: other.id })).state).toBe("off");
    const series = await find("ship storm", { scope: "series", novelId: undefined, seriesId });
    expect(series).toMatchObject({ novelsOff: 1 });
    expect(series.hits).toHaveLength(5);
    const all = await find("ship storm", { scope: "library", novelId: undefined });
    expect(all.hits).toHaveLength(5);

    // Hidden or deleted later: gone from the results at once, and from the index at the next step.
    await db.scene.update({ where: { id: mixed }, data: { aiExcluded: true } });
    await db.codexEntry.updateMany({ where: { name: "Tides" }, data: { aiVisibility: "never" } });
    await db.snippet.updateMany({ where: { title: "Idea" }, data: { deletedAt: new Date() } });
    expect(titles(await find("ship storm")).sort()).toEqual(["Gale", "Shoals"]);
    await indexAll();
    expect(await db.passageIndex.count()).toBe(2);
    await db.novel.update({ where: { id: novelId }, data: { deletedAt: new Date() } });
    await indexAll();
    expect(await db.passageIndex.count()).toBe(0);
  });

  it("orders by closeness and gives the closest passage as it is written", async () => {
    const filler = Array.from(
      { length: 30 },
      (_, i) => `Bread rose and rose, loaf ${String(i)} of many, slowly.`,
    );
    await scene("Long", [...filler, "Then the vessel met a tempest.", ...filler]);
    await scene("Bread", ["Bread and butter."]);
    await turnOn();
    await indexAll();
    const [first, second] = (await find("ship in a storm")).hits;
    expect(first).toMatchObject({ title: "Long", kind: "scene", where: "A" });
    expect(first?.passage).toContain("Then the vessel met a tempest.");
    expect(first?.passage.length).toBeLessThan(1200);
    expect(second?.title).toBe("Bread");
  });

  it("follows changes: only new passages are read, and old text is never shown", async () => {
    models = new Map([...models, ...(await connect("ollama", ollama.url))]);
    const long = (tag: string) =>
      Array.from({ length: 90 }, (_, i) => `${tag}${String(i)}`).join(" ");
    const id = await scene("Gale", [
      long("first"),
      long("second"),
      "The boat went down in the gale.",
    ]);
    await turnOn("fake-embed:1b");
    await indexAll();
    const before = sent().length;
    await write(id, p(long("first")), p(long("second")), p("The bread was baked."));
    // Not indexed again yet: the passage that is gone is not shown.
    const early = await find("ship storm");
    expect(early).toMatchObject({ state: "indexing", total: 1, done: 0 });
    expect(JSON.stringify(early)).not.toContain("gale");
    expect(await indexNext(db, workspaceId, new Date())).toBe("idle"); // Still being typed.
    await indexAll();
    const fresh = sent()
      .slice(before)
      .filter((t) => !t.includes("ship storm"));
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toContain("The bread was baked.");
    // A new title changes nothing for the model.
    const asked = sent().length;
    await db.scene.update({ where: { id }, data: { title: "Bread", version: { increment: 1 } } });
    expect(await indexAll()).toBe(1);
    expect(sent().length).toBe(asked);
    // The vectors go with the scene.
    await db.sceneContent.delete({ where: { sceneId: id } });
    await db.scene.delete({ where: { id } });
    expect(await db.passageIndex.count()).toBe(0);
  });

  it("belongs to one workspace", async () => {
    await scene("Gale", ["The boat went down in the gale."]);
    await turnOn();
    await indexAll();
    await createOtherWorkspace();
    cookie = await signIn(OTHER.email, OTHER.password);
    await fails(send(meaningRoute.GET, { novelId }), 404, "not_found");
    await fails(put({ on: false }), 404, "not_found");
    await fails(send(meaningRoute.POST, { novelId }, { action: "again" }), 404, "not_found");
    await fails(
      send(meaningSearchRoute.POST, {}, { q: "ship", scope: "novel", novelId }),
      404,
      "not_found",
    );
    expect((await find("ship", { scope: "library", novelId: undefined })).hits).toEqual([]);
    expect(await db.passageIndex.count()).toBe(1);
  });
});

describe("when the model misbehaves", () => {
  it("sets one unreadable text aside until it changes", async () => {
    const bad = await scene("Bad", ["CANNOTREAD this ship."]);
    await scene("Good", ["The boat."]);
    await turnOn();
    await indexAll();
    expect(await status()).toMatchObject({ state: "ready", total: 2, done: 1, unreadable: 1 });
    expect(titles(await find("ship"))).toEqual(["Good"]);
    await write(bad, p("Read this ship."));
    await indexAll();
    expect(await status()).toMatchObject({ done: 2, unreadable: 0 });
  });

  it.each(["meaning-fails", "meaning-short", "meaning-nonsense"])(
    "stops for a while after three failures in a row (%s)",
    async (name) => {
      for (let i = 0; i < 5; i++) await scene(`S${String(i)}`, [`Ship number ${String(i)}.`]);
      await turnOn(name);
      expect(await indexAll()).toBe(2);
      const now = await status();
      expect(now).toMatchObject({ state: "retrying", total: 5, done: 0, unreadable: 0 });
      expect(now.problem).toBeTruthy();
      expect(await indexAll()).toBe(0);
      // Tried again by itself later, or when the author says so.
      expect(await indexAll(61 * 60_000)).toBe(2);
      expect((await act("continue")).state).toBe("indexing");
      expect((await turnOn()).problem).toBeNull();
      await indexAll();
      expect(await status()).toMatchObject({ state: "ready", done: 5 });
    },
  );

  it("waits when the model is switched off, and says so in a search", async () => {
    await scene("Gale", ["The boat."]);
    await turnOn();
    await indexAll();
    await scene("Next", ["Another boat."]);
    await db.modelDefinition.updateMany({ data: { enabled: false } });
    expect(await indexAll()).toBe(0);
    expect((await status()).state).toBe("retrying");
    await fails(
      send(meaningSearchRoute.POST, {}, { q: "ship", scope: "novel", novelId }),
      409,
      "model_unavailable",
    );
  });
});

describe("easy on the computer", () => {
  it("steps aside for other AI work, and can be paused", async () => {
    await scene("Gale", ["The boat."]);
    await turnOn();
    const check = await db.storyCheck.create({
      data: {
        id: newId(),
        workspaceId,
        novelId,
        startedById: userId,
        modelId: newId(),
        modelName: "x",
        state: "running",
      },
    });
    expect(await indexAll()).toBe(0);
    expect((await status()).state).toBe("waiting");
    await db.storyCheck.delete({ where: { id: check.id } });
    expect(await act("pause")).toMatchObject({ state: "paused", pausedBy: "you" });
    expect(await indexAll()).toBe(0);
    await act("continue");
    expect(await indexAll()).toBe(1);
  });

  it("waits for the author when the app stopped twice in the middle", async () => {
    await scene("Gale", ["The boat."]);
    await turnOn();
    const cut = () => db.meaningIndex.updateMany({ data: { workingSince: new Date() } });
    await cut();
    expect(await indexAll()).toBe(0); // Another process may still be at work.
    await noteInterruptedIndexing(db);
    expect((await status()).state).toBe("indexing");
    await cut();
    await noteInterruptedIndexing(db);
    expect(await status()).toMatchObject({ state: "paused", pausedBy: "interrupted" });
    await act("continue");
    await indexAll();
    expect((await db.meaningIndex.findFirstOrThrow()).interruptions).toBe(0);
  });
});

it("gives a story check earlier passages close in meaning, by its own rules", async () => {
  await scene("One", ["The boat went down in the gale."]);
  const hidden = await scene("Secret", ["SECRET ship storm"]);
  const third = await scene("Three", ["Their ship never met a storm."]);
  await scene("Four", ["LATER vessel tempest."]);
  await db.scene.update({ where: { id: hidden }, data: { aiExcluded: true } });
  const preview = () =>
    ok<CheckPreviewDto>(
      send(
        checkPreview.POST,
        { novelId },
        { check: { modelId: models.get("check-good"), sceneIds: [third] }, texts: true },
      ),
    );
  const without = await preview();
  expect(without.byMeaning).toBe(false);
  expect(without.scenes[0]?.skipped).toBe("nothing_to_compare");
  await turnOn();
  // Half an index is not used: the preview would change with every step.
  await indexNext(db, workspaceId, later());
  expect((await preview()).byMeaning).toBe(false);
  await indexAll();
  const withIt = await preview();
  expect(withIt.byMeaning).toBe(true);
  expect(withIt.scenes[0]?.requests[0]?.sources.map((s) => s.kind)).toEqual(["scene"]);
  const text = JSON.stringify(withIt.scenes[0]?.requests);
  expect(text).toContain("The boat went down in the gale.");
  expect(text).not.toContain("SECRET");
  expect(text).not.toContain("LATER");
  // Hidden since: not sent, whatever is stored.
  await db.scene.updateMany({ where: { title: "One" }, data: { aiExcluded: true } });
  expect((await preview()).scenes[0]?.skipped).toBe("nothing_to_compare");
});
