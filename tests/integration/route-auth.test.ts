import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db/client.ts";
import { seedDemo } from "../../scripts/lib/demo-seed.ts";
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

// Authorization review (ADR-119, FND-009, MP§11 P12 gate): every API route and method is
// called (1) without a session, (2) as a signed-in user from another origin, and (3) as
// the owner of another workspace with real ids from this one. None may succeed or reveal
// anything; the owner's data must be unchanged afterwards.

type Handler = Parameters<typeof call>[0];
type RouteModule = Partial<Record<(typeof METHODS)[number], Handler>>;

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const modules = import.meta.glob<RouteModule>("/src/app/api/v1/**/route.ts", { eager: true });

/**
 * Routes anyone may call: first-run setup (it refuses once the owner exists) and setting a new
 * password with a one-time link from a command on this computer (password.test.ts).
 */
const PUBLIC = new Set(["/setup", "/password-reset"]);

interface Route {
  path: string;
  params: string[];
  methods: { method: (typeof METHODS)[number]; handler: Handler }[];
}

const ROUTES: Route[] = Object.entries(modules)
  .map(([file, mod]) => {
    const path = file.replace("/src/app/api/v1", "").replace(/\/route\.ts$/, "") || "/";
    return {
      path,
      params: [...path.matchAll(/\[(?:\.\.\.)?([A-Za-z]+)\]/g)].map((m) => m[1] ?? ""),
      methods: METHODS.flatMap((method) => {
        const handler = mod[method];
        return handler ? [{ method, handler }] : [];
      }),
    };
  })
  .sort((a, b) => a.path.localeCompare(b.path));

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
let ownerCookie = "";
let otherCookie = "";
/** Real ids from the owner's workspace, by route parameter name. */
const ids: Record<string, string> = {};
const missing: string[] = [];

const SECRET = "SWEEP-SECRET";

function routeOf(path: string): RouteModule {
  const mod = modules[`/src/app/api/v1${path}/route.ts`];
  if (!mod) throw new Error(`no route ${path}`);
  return mod;
}

async function as<T>(
  method: (typeof METHODS)[number],
  path: string,
  params: Record<string, string>,
  body?: unknown,
): Promise<T> {
  const handler = routeOf(path)[method];
  if (!handler) throw new Error(`no ${method} ${path}`);
  const url = `/api/v1${path.replace(/\[([A-Za-z]+)\]/g, (_, n: string) => params[n] ?? "")}`;
  const res = await call(
    handler,
    makeRequest(url, { method, cookie: ownerCookie, ...(body === undefined ? {} : { body }) }),
    params,
  );
  if (res.status >= 300)
    throw new Error(`${method} ${path}: ${String(res.status)} ${await res.text()}`);
  return (res.status === 204 ? {} : await res.json()) as T;
}

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** One of everything a route can name, in the owner's workspace. */
async function fillWorld(workspaceId: string) {
  const novelId = (await db.novel.findFirstOrThrow({ where: { workspaceId } })).id;
  const scene = await db.scene.findFirstOrThrow({ where: { novelId } });
  const n = { novelId };
  const entry = await as<{ id: string }>("POST", "/novels/[novelId]/codex", n, {
    type: "character",
    name: `${SECRET} Mira`,
  });
  const other = await as<{ id: string }>("POST", "/novels/[novelId]/codex", n, {
    type: "character",
    name: `${SECRET} Oren`,
  });
  await as(
    "POST",
    "/codex/entries/[entryId]/relations",
    { entryId: entry.id },
    { targetId: other.id },
  );
  await as(
    "POST",
    "/codex/entries/[entryId]/progressions",
    { entryId: entry.id },
    {
      anchorSceneId: scene.id,
      operation: "replace",
      value: doc(`${SECRET} later`),
    },
  );
  await as("POST", "/novels/[novelId]/snippets", n, { title: `${SECRET} note`, doc: doc(SECRET) });
  await as("POST", "/novels/[novelId]/labels", n, { name: "Clue", color: "ochre" });
  await as("POST", "/codex/tags", {}, { name: `${SECRET}-tag` });
  await as("POST", "/novels/[novelId]/codex/fields", n, { label: "Role", kind: "text" });
  const calendar = await as<{ id: string }>("POST", "/novels/[novelId]/calendars", n, {
    name: `${SECRET} calendar`,
    months: [{ name: `${SECRET} month`, days: 30 }],
    eras: [{ name: "Age", label: "", startYear: 1, backward: false }],
  });
  await as("POST", "/novels/[novelId]/events", n, {
    title: `${SECRET} event`,
    notes: SECRET,
    calendarId: calendar.id,
    start: { year: 3, month: 1, day: 2 },
    entryIds: [entry.id],
    sceneIds: [scene.id],
  });
  await as("POST", "/templates", {}, { name: `${SECRET} template`, fromNovelId: novelId });
  await as("POST", "/novels/[novelId]/pdf", n, {
    scope: "novel",
    beats: false,
    excluded: false,
    acts: true,
    subtitles: true,
    summaries: false,
    layout: "book",
    paper: "a5",
  });
  await as(
    "POST",
    "/prompts",
    {},
    {
      kind: "prompt",
      type: "chat",
      name: `${SECRET} prompt`,
      userTemplate: "{{request}}",
    },
  );
  const connection = await as<{ id: string }>(
    "POST",
    "/ai/connections",
    {},
    {
      name: "Local",
      type: "ollama",
      baseUrl: "http://127.0.0.1:9",
    },
  );
  const model = await db.modelDefinition.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      connectionId: connection.id,
      modelId: "sweep:1b",
      displayName: "Sweep",
    },
  });
  await as("POST", "/ai/collections", {}, { name: "Favourites" });
  const thread = await as<{ id: string }>("POST", "/novels/[novelId]/chat/threads", n, {
    title: `${SECRET} chat`,
  });
  const owner = await db.user.findFirstOrThrow({ where: { email: OWNER.email } });
  const run = await db.generationRun.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      userId: owner.id,
      novelId,
      providerType: "ollama",
      providerName: "Local",
      providerLocation: "local",
      modelName: model.modelId,
      task: "chat",
      output: `${SECRET} answer`,
    },
  });
  await db.chatMessage.create({
    data: { id: crypto.randomUUID(), threadId: thread.id, seq: 1, role: "user", content: SECRET },
  });
  const check = await db.storyCheck.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      novelId,
      startedById: owner.id,
      modelId: model.id,
      modelName: "Sweep",
      state: "paused",
      reason: "by_you",
      scenes: { create: { sceneId: scene.id, position: 0 } },
    },
  });
  await db.storyFinding.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      novelId,
      checkId: check.id,
      sceneId: scene.id,
      sceneHash: "",
      sceneQuote: SECRET,
      sourceSceneId: scene.id,
      sourceHash: "",
      sourceQuote: SECRET,
    },
  });
  const asset = await db.asset.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      kind: "import_source",
      storageKey: crypto.randomUUID(),
      originalName: "sweep.md",
      mime: "text/markdown",
      bytes: 10,
      sha256: "0".repeat(64),
      width: 0,
      height: 0,
      status: "ready",
    },
  });
  const image = await db.asset.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      kind: "library_image",
      storageKey: crypto.randomUUID(),
      originalName: "sweep.png",
      mime: "image/webp",
      bytes: 10,
      sha256: "1".repeat(64),
      width: 1,
      height: 1,
      status: "ready",
    },
  });
  const libraryAssetId = crypto.randomUUID();
  await db.libraryAsset.create({
    data: {
      id: libraryAssetId,
      workspaceId,
      assetId: image.id,
      title: SECRET,
      caption: SECRET,
      isMap: true,
    },
  });
  await db.assetLink.create({
    data: { id: crypto.randomUUID(), workspaceId, libraryAssetId, sceneId: scene.id, novelId },
  });
  // The image is a map with a layer and a marker linked to the scene (ADR-129).
  const layerId = crypto.randomUUID();
  await db.mapLayer.create({
    data: { id: layerId, workspaceId, libraryAssetId, name: SECRET, position: 0 },
  });
  const featureId = crypto.randomUUID();
  await db.mapFeature.create({
    data: {
      id: featureId,
      workspaceId,
      libraryAssetId,
      layerId,
      kind: "marker",
      label: SECRET,
      notes: SECRET,
      xs: [0.25],
      ys: [0.75],
    },
  });
  await db.mapFeatureLink.create({
    data: { id: crypto.randomUUID(), workspaceId, featureId, sceneId: scene.id, novelId },
  });
  const researchFile = await db.asset.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      kind: "research_source",
      storageKey: crypto.randomUUID(),
      originalName: "sweep.pdf",
      mime: "application/pdf",
      bytes: 10,
      sha256: "2".repeat(64),
      width: 0,
      height: 0,
      status: "ready",
    },
  });
  const researchDocumentId = crypto.randomUUID();
  await db.researchDocument.create({
    data: {
      id: researchDocumentId,
      workspaceId,
      assetId: researchFile.id,
      title: SECRET,
      notes: SECRET,
      format: "pdf",
      status: "ready",
      passageCount: 1,
    },
  });
  await db.researchPassage.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      documentId: researchDocumentId,
      ordinal: 0,
      page: 1,
      text: SECRET,
      searchText: SECRET.toLowerCase(),
    },
  });
  await db.researchLink.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      documentId: researchDocumentId,
      sceneId: scene.id,
      novelId,
    },
  });
  await db.importRecord.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      novelId,
      assetId: asset.id,
      format: "markdown",
      fileName: "sweep.md",
      sha256: "0".repeat(64),
      bytes: 10,
      counts: {},
      mapping: {},
      report: {},
    },
  });
  const content = await db.sceneContent.findUnique({ where: { sceneId: scene.id } });
  await as(
    "PUT",
    "/scenes/[sceneId]/content",
    { sceneId: scene.id },
    {
      expectedVersion: content?.version ?? 0,
      clientId: "tab-aaaaaaaa",
      schemaVersion: 1,
      doc: doc(`${SECRET} prose`),
    },
  );
  const fresh = await db.scene.findUniqueOrThrow({ where: { id: scene.id } });
  await as(
    "PATCH",
    "/scenes/[sceneId]",
    { sceneId: scene.id },
    {
      expectedVersion: fresh.version,
      title: `${SECRET} scene`,
    },
  );
  return run.id;
}

/** GET routes that need a query to reach their permission check. */
const QUERY: Record<string, (values: Record<string, string>) => string> = {
  "/codex/entries/[entryId]/resolve": (v) => `?sceneId=${v.sceneId ?? ""}`,
  "/codex/entries/[entryId]/scope": () => "?to=series",
  "/novels/[novelId]/export/data": () => "?parts=codex",
};

function urlFor(route: Route, values: Record<string, string>): string {
  const path = route.path.replace(
    /\[(?:\.\.\.)?([A-Za-z]+)\]/g,
    (_, name: string) => values[name] ?? "x",
  );
  return `/api/v1${path}${QUERY[route.path]?.(values) ?? ""}`;
}

function paramsFor(route: Route, values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(route.params.map((name) => [name, values[name] ?? "x"]));
}

async function first(sql: string, workspaceId: string): Promise<string | undefined> {
  const result = await client.query<{ id: string }>(sql, [workspaceId]);
  return result.rows[0]?.id;
}

beforeAll(async () => {
  await client.connect();
  await resetDb();
  const { workspaceId } = await createOwner();
  await seedDemo(client);
  ownerCookie = await signIn(OWNER.email, OWNER.password);
  await createOtherWorkspace();
  otherCookie = await signIn(OTHER.email, OTHER.password);

  await fillWorld(workspaceId);
  const lookups: Record<string, string> = {
    novelId: `SELECT id FROM "Novel" WHERE "workspaceId" = $1`,
    seriesId: `SELECT id FROM "Series" WHERE "workspaceId" = $1`,
    actId: `SELECT id FROM "Act" WHERE "workspaceId" = $1`,
    chapterId: `SELECT id FROM "Chapter" WHERE "workspaceId" = $1`,
    sceneId: `SELECT id FROM "Scene" WHERE "workspaceId" = $1`,
    entryId: `SELECT id FROM "CodexEntry" WHERE "workspaceId" = $1`,
    snippetId: `SELECT id FROM "Snippet" WHERE "workspaceId" = $1`,
    labelId: `SELECT id FROM "SceneLabel" WHERE "workspaceId" = $1`,
    tagId: `SELECT id FROM "CodexTag" WHERE "workspaceId" = $1`,
    fieldId: `SELECT id FROM "CodexFieldDefinition" WHERE "workspaceId" = $1`,
    calendarId: `SELECT id FROM "StoryCalendar" WHERE "workspaceId" = $1`,
    exportId: `SELECT id FROM "PdfExport" WHERE "workspaceId" = $1`,
    eventId: `SELECT id FROM "StoryEvent" WHERE "workspaceId" = $1`,
    relationId: `SELECT id FROM "CodexRelation" WHERE "workspaceId" = $1`,
    progressionId: `SELECT id FROM "CodexProgression" WHERE "workspaceId" = $1`,
    templateId: `SELECT id FROM "OutlineTemplate" WHERE "workspaceId" = $1`,
    promptId: `SELECT id FROM "Prompt" WHERE "workspaceId" = $1`,
    connectionId: `SELECT id FROM "ModelConnection" WHERE "workspaceId" = $1`,
    modelId: `SELECT id FROM "ModelDefinition" WHERE "workspaceId" = $1`,
    collectionId: `SELECT id FROM "ModelCollection" WHERE "workspaceId" = $1`,
    threadId: `SELECT id FROM "ChatThread" WHERE "workspaceId" = $1`,
    messageId: `SELECT m.id FROM "ChatMessage" m JOIN "ChatThread" t ON t.id = m."threadId" WHERE t."workspaceId" = $1`,
    runId: `SELECT id FROM "GenerationRun" WHERE "workspaceId" = $1`,
    importId: `SELECT id FROM "ImportRecord" WHERE "workspaceId" = $1`,
    assetId: `SELECT id FROM "Asset" WHERE "workspaceId" = $1`,
    libraryAssetId: `SELECT id FROM "LibraryAsset" WHERE "workspaceId" = $1`,
    mapId: `SELECT id FROM "LibraryAsset" WHERE "workspaceId" = $1 AND "isMap"`,
    layerId: `SELECT id FROM "MapLayer" WHERE "workspaceId" = $1`,
    featureId: `SELECT id FROM "MapFeature" WHERE "workspaceId" = $1`,
    researchDocumentId: `SELECT id FROM "ResearchDocument" WHERE "workspaceId" = $1`,
    revisionId: `SELECT id FROM "SceneRevision" WHERE "workspaceId" = $1`,
    checkId: `SELECT id FROM "StoryCheck" WHERE "workspaceId" = $1`,
    findingId: `SELECT id FROM "StoryFinding" WHERE "workspaceId" = $1`,
    changeId: `SELECT id FROM "SceneDetailChange" WHERE "workspaceId" = $1`,
  };
  for (const [name, sql] of Object.entries(lookups)) {
    const id = await first(sql, workspaceId);
    if (id) ids[name] = id;
    else missing.push(name);
  }
  ids.variant = "original";
  ids.rest = "anything";
}, 120_000);

afterAll(async () => {
  await client.end();
  await db.$disconnect();
});

/** Row counts and version sums of the owner's data: any change shows up here. */
async function fingerprint(): Promise<string> {
  const tables = [
    "Novel",
    "Series",
    "Act",
    "Chapter",
    "Scene",
    "SceneContent",
    "SceneLabel",
    "CodexEntry",
    "CodexFieldDefinition",
    "StoryCalendar",
    "StoryEvent",
    "Snippet",
    "OutlineTemplate",
    "Prompt",
    "ModelConnection",
    "ModelCollection",
    "ChatThread",
    "StoryFinding",
    "LibraryAsset",
    "MapLayer",
    "MapFeature",
    "ResearchDocument",
  ];
  const parts: string[] = [];
  for (const table of tables) {
    const result = await client.query<{ n: string; v: string | null }>(
      `SELECT count(*)::text AS n, sum(version)::text AS v FROM "${table}" WHERE "workspaceId" = (SELECT "workspaceId" FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u.email = $1)`,
      [OWNER.email],
    );
    parts.push(`${table}:${result.rows[0]?.n ?? ""}:${result.rows[0]?.v ?? ""}`);
  }
  const deleted = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM "Novel" WHERE "deletedAt" IS NOT NULL OR "archivedAt" IS NOT NULL`,
  );
  parts.push(`hidden:${deleted.rows[0]?.n ?? ""}`);
  return parts.join("|");
}

const isWrite = (method: string) => method !== "GET";

describe("authorization sweep", () => {
  it("finds every route and a real id for every parameter", () => {
    expect(ROUTES.length).toBeGreaterThan(100);
    expect(missing).toEqual([]);
    for (const route of ROUTES) for (const name of route.params) expect(ids[name]).toBeDefined();
  });

  it("refuses every route without a session (setup is the only public one)", async () => {
    const refused: string[] = [];
    for (const route of ROUTES) {
      for (const { method, handler } of route.methods) {
        const res = await call(
          handler,
          makeRequest(urlFor(route, ids), { method, ...(isWrite(method) ? { body: {} } : {}) }),
          paramsFor(route, ids),
        );
        const label = `${method} ${route.path}`;
        if (PUBLIC.has(route.path)) {
          // Setup only says whether it is done, and refuses once the owner exists.
          if (method === "GET") expect(await res.json(), label).toEqual({ complete: true });
          else expect(res.status, label).toBeGreaterThanOrEqual(400);
          continue;
        }
        // 401, or 415 when a file upload route refuses a JSON body first.
        expect([401, 415], label).toContain(res.status);
        expect(await res.text(), label).not.toContain(SECRET);
        refused.push(label);
      }
    }
    expect(refused.length).toBeGreaterThan(150);
  }, 120_000);

  it("refuses every write from another origin, even when signed in", async () => {
    const before = await fingerprint();
    for (const route of ROUTES) {
      for (const { method, handler } of route.methods) {
        if (!isWrite(method)) continue;
        const res = await call(
          handler,
          makeRequest(urlFor(route, ids), {
            method,
            body: {},
            cookie: ownerCookie,
            origin: "https://elsewhere.example",
          }),
          paramsFor(route, ids),
        );
        expect(res.status, `${method} ${route.path}`).toBe(403);
      }
    }
    expect(await fingerprint()).toBe(before);
  }, 120_000);

  it("refuses well-formed writes to this workspace's objects from another one", async () => {
    const before = await fingerprint();
    const v = (version: number) => ({ expectedVersion: version });
    const id = (name: string): string => {
      const value = ids[name];
      if (!value) throw new Error(`no ${name}`);
      return value;
    };
    const novel = await db.novel.findUniqueOrThrow({ where: { id: id("novelId") } });
    const scene = await db.scene.findUniqueOrThrow({ where: { id: id("sceneId") } });
    const entry = await db.codexEntry.findUniqueOrThrow({ where: { id: id("entryId") } });
    const snippet = await db.snippet.findUniqueOrThrow({ where: { id: id("snippetId") } });
    const label = await db.sceneLabel.findUniqueOrThrow({ where: { id: id("labelId") } });
    const content = await db.sceneContent.findUnique({ where: { sceneId: scene.id } });
    const writes: [string, (typeof METHODS)[number], unknown][] = [
      ["/novels/[novelId]", "PATCH", { ...v(novel.version), title: "Taken" }],
      ["/novels/[novelId]/lifecycle", "POST", { ...v(novel.version), action: "trash" }],
      ["/novels/[novelId]/acts", "POST", { title: "Intruder" }],
      ["/scenes/[sceneId]", "PATCH", { ...v(scene.version), title: "Taken" }],
      ["/scenes/[sceneId]/lifecycle", "POST", { ...v(scene.version), action: "archive" }],
      [
        "/scenes/[sceneId]/content",
        "PUT",
        {
          expectedVersion: content?.version ?? 0,
          clientId: "tab-bbbbbbbb",
          schemaVersion: 1,
          doc: doc("Overwritten"),
        },
      ],
      ["/codex/entries/[entryId]", "PATCH", { ...v(entry.version), name: "Taken" }],
      ["/codex/entries/[entryId]/lifecycle", "POST", { ...v(entry.version), action: "trash" }],
      ["/snippets/[snippetId]/lifecycle", "POST", { ...v(snippet.version), action: "trash" }],
      ["/labels/[labelId]", "DELETE", v(label.version)],
      ["/scene-detail-changes/[changeId]/restore", "POST", v(scene.version)],
      [
        "/purge",
        "POST",
        { kind: "scene", id: scene.id, expectedVersion: scene.version, confirm: true },
      ],
      ["/novels/[novelId]/chat/threads", "POST", { title: "Intruder" }],
      ["/templates", "POST", { name: "Stolen", fromNovelId: novel.id }],
    ];
    for (const [path, method, body] of writes) {
      const handler = routeOf(path)[method];
      if (!handler) throw new Error(`no ${method} ${path}`);
      const route = ROUTES.find((r) => r.path === path);
      if (!route) throw new Error(path);
      const res = await call(
        handler,
        makeRequest(urlFor(route, ids), { method, body, cookie: otherCookie }),
        paramsFor(route, ids),
      );
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(await fingerprint()).toBe(before);
  }, 120_000);

  it("never lets another workspace read or change this one's data", async () => {
    const before = await fingerprint();
    const outcomes = new Map<number, number>();
    const wrongGets: string[] = [];
    for (const route of ROUTES) {
      for (const { method, handler } of route.methods) {
        const label = `${method} ${route.path}`;
        const res = await call(
          handler,
          makeRequest(urlFor(route, ids), {
            method,
            cookie: otherCookie,
            ...(isWrite(method) ? { body: {} } : {}),
          }),
          paramsFor(route, ids),
        );
        outcomes.set(res.status, (outcomes.get(res.status) ?? 0) + 1);
        const text = await res.text();
        expect(text, label).not.toContain(SECRET);
        if (route.params.length > 0 && !route.path.startsWith("/[...rest]")) {
          // Naming this workspace's objects: not found, or refused before any lookup.
          expect([400, 404, 415], label).toContain(res.status);
          if (method === "GET" && res.status !== 404) wrongGets.push(`${label} ${text}`);
        } else {
          // Workspace-level routes act on the caller's own (empty) workspace.
          expect(res.status, label).not.toBe(500);
        }
      }
    }
    expect(wrongGets).toEqual([]);
    expect(await fingerprint()).toBe(before);
    // Only refusals, or answers about the caller's own empty workspace.
    expect([...outcomes.keys()].every((status) => [200, 400, 404, 415].includes(status))).toBe(
      true,
    );
  }, 180_000);

  it("Codex tags refuse a stale rename or delete (FND-019)", async () => {
    const tagRoute = routeOf("/codex/tags/[tagId]");
    const route = ROUTES.find((r) => r.path === "/codex/tags/[tagId]");
    if (!route || !tagRoute.PATCH || !tagRoute.DELETE) throw new Error("no tag route");
    const tag = await db.codexTag.findUniqueOrThrow({ where: { id: ids.tagId ?? "" } });
    const send = (method: "PATCH" | "DELETE", body: unknown) =>
      call(
        method === "PATCH" ? (tagRoute.PATCH as Handler) : (tagRoute.DELETE as Handler),
        makeRequest(urlFor(route, ids), { method, body, cookie: ownerCookie }),
        paramsFor(route, ids),
      );
    const renamed = await send("PATCH", { expectedVersion: tag.version, name: "Renamed" });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: "Renamed", version: tag.version + 1 });
    // The other tab still has the old version: refused, nothing overwritten.
    const stale = await send("PATCH", { expectedVersion: tag.version, color: "plum" });
    expect(stale.status).toBe(409);
    expect((await send("DELETE", { expectedVersion: tag.version })).status).toBe(409);
    expect(await db.codexTag.findUniqueOrThrow({ where: { id: tag.id } })).toMatchObject({
      name: "Renamed",
      color: tag.color,
    });
    expect((await send("DELETE", { expectedVersion: tag.version + 1 })).status).toBe(204);
  });
});

describe("optimistic concurrency coverage (FND-019)", () => {
  it("every table the author edits has a version column", async () => {
    // Tables without one, and why: sign-in and session records belong to the auth library;
    // jobs, throttles and mention bookkeeping are the server's own; assets are immutable
    // files; field values are saved with their entry's version; prompt defaults are a
    // per-task choice written whole; a story check is started and stopped, never edited, and
    // each step is conditional on its state; the index for search by meaning is the server's own.
    const exempt = new Set([
      "User",
      "Session",
      "Account",
      "Verification",
      "LoginThrottle",
      "Job",
      "Asset",
      "CodexFieldValue",
      "MentionSource",
      "PromptDefault",
      "StoryCheck",
      "MeaningIndex",
      "PassageIndex",
    ]);
    const result = await client.query<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.column_name = 'updatedAt'
          AND NOT EXISTS (SELECT 1 FROM information_schema.columns v
            WHERE v.table_schema = 'public' AND v.table_name = c.table_name
              AND v.column_name = 'version')`,
    );
    const missing = result.rows.map((row) => row.table_name).filter((t) => !exempt.has(t));
    expect(missing).toEqual([]);
  });
});
