import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelExport from "@/app/api/v1/novels/[novelId]/export/route.ts";
import * as novelLifecycle from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as structureRoute from "@/app/api/v1/novels/[novelId]/structure/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as revisionRestore from "@/app/api/v1/revisions/[revisionId]/restore/route.ts";
import * as revisionItem from "@/app/api/v1/revisions/[revisionId]/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as sceneDuplicate from "@/app/api/v1/scenes/[sceneId]/duplicate/route.ts";
import * as sceneLifecycle from "@/app/api/v1/scenes/[sceneId]/lifecycle/route.ts";
import * as sceneRevisions from "@/app/api/v1/scenes/[sceneId]/revisions/route.ts";
import * as sceneSplit from "@/app/api/v1/scenes/[sceneId]/split/route.ts";
import { readZip } from "@/server/archive/zip.ts";
import { db } from "@/server/db/client.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { newId } from "@/server/ids.ts";
import { PERIODIC_REVISION_MS, saveContent } from "@/server/services/manuscript/content.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type {
  ContentDto,
  RevisionDetailDto,
  RevisionDto,
  SaveResultDto,
  SplitContentResultDto,
} from "@/shared/schemas/manuscript.ts";
import type { ActDto, ChapterDto, SceneDto, StructureDto } from "@/shared/schemas/structure.ts";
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
import { runOnce } from "@/server/jobs/worker.ts";
import * as novelPdf from "@/app/api/v1/novels/[novelId]/pdf/route.ts";
import * as pdfItem from "@/app/api/v1/novels/[novelId]/pdf/[exportId]/route.ts";
import * as pdfFile from "@/app/api/v1/novels/[novelId]/pdf/[exportId]/file/route.ts";
import {
  PDF_KEPT_MS,
  getPdf,
  readPdfFile,
  removeExpiredPdfs,
  requestPdf,
  runPdfExport,
} from "@/server/services/manuscript/pdf-export.ts";
import type { PdfExportDto } from "@/shared/schemas/export.ts";
import { readPdf } from "../support/read-pdf.ts";
import { checkEpub } from "../support/epub-check.ts";

// Scene prose, revisions, splitting and export through the real route handlers and
// PostgreSQL (MAN-001/018/020-024, RVN-001…005, MP§11 Phase 4 gate). Synthetic text only.

let cookie = "";
let owner: { userId: string; workspaceId: string };

beforeEach(async () => {
  await resetDb();
  owner = await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

interface Envelope {
  error: { code: string; message: string; details?: Record<string, unknown> };
}
type Handler = Parameters<typeof call>[0];

function send(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  body?: unknown,
  options: { method?: string; as?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  return call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(options.method ? { method: options.method } : {}),
      cookie: options.as ?? cookie,
      ...(options.headers ? { headers: options.headers } : {}),
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${status}, got ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function fails(response: Promise<Response>, status: number, reasonOrCode: string) {
  const res = await response;
  const body = (await res.json()) as Envelope;
  expect(res.status, JSON.stringify(body)).toBe(status);
  const reason = (body.error.details?.reason as string | undefined) ?? body.error.code;
  expect(reason).toBe(reasonOrCode);
  return body;
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]): DocJson => ({ type: "doc", content });
const CLIENT = "tab-aaaaaaaa";

async function setup(as = cookie) {
  const novel = await ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title: "Tidewater Oath" }, { as }),
    201,
  );
  const act = await ok<ActDto>(
    send(
      novelActs.POST,
      `/api/v1/novels/${novel.id}/acts`,
      { novelId: novel.id },
      { title: "One" },
      { as },
    ),
    201,
  );
  const chapter = await ok<ChapterDto>(
    send(
      actChapters.POST,
      `/api/v1/acts/${act.id}/chapters`,
      { actId: act.id },
      { title: "Low Tide" },
      { as },
    ),
    201,
  );
  const scene = await ok<SceneDto>(
    send(
      chapterScenes.POST,
      `/api/v1/chapters/${chapter.id}/scenes`,
      { chapterId: chapter.id },
      { title: "Harbour" },
      { as },
    ),
    201,
  );
  return { novel, act, chapter, scene };
}

const getContent = (sceneId: string, as = cookie) =>
  send(sceneContent.GET, `/api/v1/scenes/${sceneId}/content`, { sceneId }, undefined, { as });

const put = (sceneId: string, body: Record<string, unknown>, as = cookie) =>
  send(sceneContent.PUT, `/api/v1/scenes/${sceneId}/content`, { sceneId }, body, {
    method: "PUT",
    as,
  });

const save = (sceneId: string, d: DocJson, expectedVersion: number, clientId = CLIENT) =>
  put(sceneId, { expectedVersion, clientId, schemaVersion: 1, doc: d });

const revisions = (sceneId: string) =>
  ok<RevisionDto[]>(send(sceneRevisions.GET, `/api/v1/scenes/${sceneId}/revisions`, { sceneId }));

describe("scene content", () => {
  it("starts empty at version 0, saves, and reads back exactly (reopen without loss)", async () => {
    const { scene } = await setup();
    expect(await ok<ContentDto>(getContent(scene.id))).toMatchObject({
      version: 0,
      doc: null,
      state: "ok",
      wordCount: 0,
    });
    const d = doc(
      p("Mira kept the watch."),
      { type: "sceneBeat", attrs: { id: "b1", instruction: "She hears the bell" } },
      {
        type: "manuscriptSection",
        attrs: {
          id: "s1",
          title: "Alt",
          color: "plum",
          countWords: false,
          export: false,
          aiVisible: false,
        },
        content: [p("Cut words")],
      },
    );
    const first = await ok<SaveResultDto>(save(scene.id, d, 0));
    expect(first).toMatchObject({ version: 1, wordCount: 4, replayed: false });
    const read = await ok<ContentDto>(getContent(scene.id));
    expect(read.version).toBe(1);
    expect(read.doc?.content).toHaveLength(3);
    expect(read.doc?.content?.[1]).toMatchObject({
      type: "sceneBeat",
      attrs: { instruction: "She hears the bell", countWords: false },
    });
    expect(read.doc?.content?.[2]).toMatchObject({
      type: "manuscriptSection",
      attrs: { title: "Alt", aiVisible: false },
    });
    const second = await ok<SaveResultDto>(save(scene.id, doc(p("Mira kept the long watch.")), 1));
    expect(second.version).toBe(2);
    const { novelId } = await db.scene.findUniqueOrThrow({ where: { id: scene.id } });
    const s = await ok<StructureDto>(send(structureRoute.GET, "", { novelId }));
    expect(s.acts[0]?.chapters[0]?.scenes[0]?.wordCount).toBe(5);
  });

  it("rejects a stale version with 409 and the current version (two tabs)", async () => {
    const { scene } = await setup();
    await ok(save(scene.id, doc(p("Tab A first")), 0, "tab-aaaaaaaa"));
    const body = await fails(
      save(scene.id, doc(p("Tab B stale")), 0, "tab-bbbbbbbb"),
      409,
      "version_conflict",
    );
    expect(body.error.details?.currentVersion).toBe(1);
    const read = await ok<ContentDto>(getContent(scene.id));
    expect(JSON.stringify(read.doc)).toContain("Tab A first");
  });

  it("treats a retried save as applied, not as a conflict (idempotent replay)", async () => {
    const { scene } = await setup();
    const d = doc(p("Saved once"));
    const first = await ok<SaveResultDto>(save(scene.id, d, 0));
    const again = await ok<SaveResultDto>(save(scene.id, d, 0));
    expect(again).toMatchObject({ version: first.version, replayed: true });
    // Same base, different content or different tab: a real conflict.
    await fails(save(scene.id, doc(p("Something else")), 0), 409, "version_conflict");
    await fails(save(scene.id, d, 0, "tab-cccccccc"), 409, "version_conflict");
  });

  it("serialises concurrent saves: exactly one wins per version", async () => {
    const { scene } = await setup();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        save(scene.id, doc(p(`Writer ${String(i)}`)), 0, `tab-writer-${String(i)}`),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(5);
    expect(
      (await db.sceneContent.findUniqueOrThrow({ where: { sceneId: scene.id } })).version,
    ).toBe(1);
  });

  it.each([
    ["an unknown node", doc({ type: "codeBlock", content: [{ type: "text", text: "x" }] })],
    [
      "a script link",
      doc({
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "x",
            marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
          },
        ],
      }),
    ],
    ["raw HTML-ish attributes", doc({ type: "paragraph", attrs: { onclick: "x" }, content: [] })],
  ])("refuses %s without changing anything", async (_name, d) => {
    const { scene } = await setup();
    const res = await save(scene.id, d, 0);
    if (_name === "raw HTML-ish attributes") {
      // Unknown attributes are dropped by the schema, not stored.
      expect(res.status).toBe(200);
      const stored = await db.sceneContent.findUniqueOrThrow({ where: { sceneId: scene.id } });
      expect(JSON.stringify(stored.doc)).not.toContain("onclick");
      return;
    }
    await fails(Promise.resolve(res), 400, "invalid_document");
    expect(await db.sceneContent.count()).toBe(0);
  });

  it("validates the request shape", async () => {
    const { scene } = await setup();
    await fails(
      put(scene.id, { expectedVersion: 0, clientId: CLIENT, schemaVersion: 2, doc: doc() }),
      400,
      "invalid_request",
    );
    await fails(
      put(scene.id, { expectedVersion: 0, clientId: "bad id!", schemaVersion: 1, doc: doc() }),
      400,
      "invalid_request",
    );
    await fails(
      put(scene.id, { expectedVersion: -1, clientId: CLIENT, schemaVersion: 1, doc: doc() }),
      400,
      "invalid_request",
    );
    await fails(save(newId(), doc(), 0), 404, "not_found");
  });

  it("accepts a long chapter-sized scene (about 10,000 words) under the body limit", async () => {
    const { scene } = await setup();
    const paragraphs = Array.from({ length: 400 }, (_, i) =>
      p(
        `Paragraph ${String(i)} of the long harbour scene, where the tide turns slowly and Mira counts ships.`,
      ),
    );
    const result = await ok<SaveResultDto>(save(scene.id, doc(...paragraphs), 0));
    expect(result.wordCount).toBe(400 * 16);
  });

  it("keeps archived scenes read-only and hides other workspaces' scenes", async () => {
    const { scene } = await setup();
    await ok(save(scene.id, doc(p("Before archiving")), 0));
    await ok(
      send(
        sceneLifecycle.POST,
        "",
        { sceneId: scene.id },
        { action: "archive", expectedVersion: scene.version },
      ),
    );
    expect((await ok<ContentDto>(getContent(scene.id))).version).toBe(1);
    await fails(save(scene.id, doc(p("After")), 1), 409, "archived");

    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    await fails(getContent(scene.id, other), 404, "not_found");
    await fails(
      put(scene.id, { expectedVersion: 1, clientId: CLIENT, schemaVersion: 1, doc: doc() }, other),
      404,
      "not_found",
    );
  });

  it("quarantines unreadable stored data: shown as-is, kept as a revision before any overwrite", async () => {
    const { scene, novel } = await setup();
    await db.sceneContent.create({
      data: {
        sceneId: scene.id,
        workspaceId: owner.workspaceId,
        novelId: novel.id,
        doc: { type: "doc", content: [{ type: "mysteryWidget", text: "Recovered words" }] },
        schemaVersion: 1,
        version: 3,
        wordCount: 2,
      },
    });
    const read = await ok<ContentDto>(getContent(scene.id));
    expect(read).toMatchObject({ state: "quarantined", doc: null, version: 3 });
    expect(JSON.stringify(read.raw)).toContain("Recovered words");
    await ok(save(scene.id, doc(p("Rewritten")), 3));
    const kept = await revisions(scene.id);
    const quarantine = kept.find((r) => r.reason === "quarantine");
    expect(quarantine?.contentVersion).toBe(3);
    const detail = await ok<RevisionDetailDto>(
      send(revisionItem.GET, "", { revisionId: quarantine?.id ?? "" }),
    );
    expect(detail.readable).toBe(false);
    expect(JSON.stringify(detail.raw)).toContain("Recovered words");
    await fails(
      send(revisionRestore.POST, "", { revisionId: detail.id }, { expectedVersion: 4 }),
      409,
      "revision_unreadable",
    );
  });
});

describe("revisions", () => {
  it("takes a periodic revision on the first save and then at most every 10 minutes", async () => {
    const { scene } = await setup();
    const t0 = new Date("2026-12-12T10:00:00Z");
    const actor: Actor = {
      userId: owner.userId,
      role: "owner",
      sessionId: "test-session",
      workspace: { id: owner.workspaceId, role: "owner" },
    };
    const at = (ms: number) => ({ now: new Date(t0.getTime() + ms) });
    const input = (v: number, text: string) => ({
      expectedVersion: v,
      clientId: CLIENT,
      schemaVersion: 1 as const,
      doc: doc(p(text)),
    });
    await saveContent(db, actor, scene.id, input(0, "one"), at(0));
    await saveContent(db, actor, scene.id, input(1, "two"), at(60_000));
    await saveContent(db, actor, scene.id, input(2, "three"), at(PERIODIC_REVISION_MS - 1));
    expect(await revisions(scene.id)).toHaveLength(1);
    await saveContent(db, actor, scene.id, input(3, "four"), at(PERIODIC_REVISION_MS));
    const list = await revisions(scene.id);
    expect(list.map((r) => [r.reason, r.contentVersion])).toEqual([
      ["periodic", 4],
      ["periodic", 1],
    ]);
  });

  it("creates labelled checkpoints and restores one after keeping the current text", async () => {
    const { scene } = await setup();
    await ok(save(scene.id, doc(p("First draft words")), 0));
    const checkpoint = await ok<RevisionDto>(
      send(
        sceneRevisions.POST,
        "",
        { sceneId: scene.id },
        { expectedVersion: 1, label: "Before the rewrite" },
      ),
      201,
    );
    expect(checkpoint).toMatchObject({
      reason: "checkpoint",
      label: "Before the rewrite",
      contentVersion: 1,
      wordCount: 3,
    });
    await fails(
      send(sceneRevisions.POST, "", { sceneId: scene.id }, { expectedVersion: 7 }),
      409,
      "version_conflict",
    );
    await ok(save(scene.id, doc(p("A rewrite that went wrong")), 1));

    await fails(
      send(revisionRestore.POST, "", { revisionId: checkpoint.id }, { expectedVersion: 1 }),
      409,
      "version_conflict",
    );
    const restored = await ok<ContentDto>(
      send(revisionRestore.POST, "", { revisionId: checkpoint.id }, { expectedVersion: 2 }),
    );
    expect(restored.version).toBe(3);
    expect(JSON.stringify(restored.doc)).toContain("First draft words");
    const list = await revisions(scene.id);
    const before = list.find((r) => r.reason === "before_restore");
    expect(before?.contentVersion).toBe(2);
    const detail = await ok<RevisionDetailDto>(
      send(revisionItem.GET, "", { revisionId: before?.id ?? "" }),
    );
    expect(JSON.stringify(detail.doc)).toContain("went wrong");
    const audit = await db.auditEvent.findMany({
      where: { action: { in: ["manuscript.restore", "manuscript.checkpoint"] } },
    });
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain("First draft");
  });

  it("revisions cannot be changed, even directly in the database", async () => {
    const { scene } = await setup();
    await ok(save(scene.id, doc(p("Kept forever")), 0));
    const [revision] = await revisions(scene.id);
    await expect(
      db.sceneRevision.update({ where: { id: revision?.id ?? "" }, data: { label: "tampered" } }),
    ).rejects.toThrow(/immutable/);
  });

  it("does not show another workspace's revisions", async () => {
    const { scene } = await setup();
    await ok(save(scene.id, doc(p("Private")), 0));
    const [revision] = await revisions(scene.id);
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    await fails(
      send(revisionItem.GET, "", { revisionId: revision?.id ?? "" }, undefined, { as: other }),
      404,
      "not_found",
    );
    await fails(
      send(sceneRevisions.GET, "", { sceneId: scene.id }, undefined, { as: other }),
      404,
      "not_found",
    );
    await fails(
      send(
        revisionRestore.POST,
        "",
        { revisionId: revision?.id ?? "" },
        { expectedVersion: 1 },
        { as: other },
      ),
      404,
      "not_found",
    );
  });
});

describe("splitting and duplicating scenes", () => {
  it("splits at a block boundary into a new scene right after, keeping the original as a revision", async () => {
    const { scene, novel } = await setup();
    await ok(
      save(
        scene.id,
        doc(
          p("One two."),
          p("Three four."),
          { type: "sceneBeat", attrs: { instruction: "b" } },
          p("Five six."),
        ),
        0,
      ),
    );
    const result = await ok<SplitContentResultDto>(
      send(
        sceneSplit.POST,
        "",
        { sceneId: scene.id },
        { expectedVersion: 1, expectedContentVersion: 1, atBlock: 1, title: "Harbour, part two" },
      ),
    );
    expect(result.original).toMatchObject({ version: 2, wordCount: 2 });
    const s = await ok<StructureDto>(send(structureRoute.GET, "", { novelId: novel.id }));
    const scenes = s.acts[0]?.chapters[0]?.scenes ?? [];
    expect(scenes.map((x) => [x.title, x.wordCount])).toEqual([
      ["Harbour", 2],
      ["Harbour, part two", 4],
    ]);
    const tail = await ok<ContentDto>(getContent(result.newSceneId));
    expect(tail.doc?.content).toHaveLength(3);
    expect(
      (await revisions(scene.id)).some(
        (r) => r.reason === "before_split" && r.contentVersion === 1,
      ),
    ).toBe(true);

    await fails(
      send(
        sceneSplit.POST,
        "",
        { sceneId: scene.id },
        { expectedVersion: 1, expectedContentVersion: 1, atBlock: 1 },
      ),
      409,
      "version_conflict",
    );
    await fails(
      send(
        sceneSplit.POST,
        "",
        { sceneId: scene.id },
        { expectedVersion: 9, expectedContentVersion: 2, atBlock: 1 },
      ),
      409,
      "version_conflict",
    );
    await fails(
      send(
        sceneSplit.POST,
        "",
        { sceneId: scene.id },
        { expectedVersion: 1, expectedContentVersion: 2, atBlock: 5 },
      ),
      400,
      "invalid_request",
    );
  });

  it("duplicating a scene copies its prose as a new first version", async () => {
    const { scene, novel } = await setup();
    await ok(save(scene.id, doc(p("Copied prose here")), 0));
    await ok(
      send(sceneDuplicate.POST, "", { sceneId: scene.id }, { expectedVersion: scene.version }),
      201,
    );
    const s = await ok<StructureDto>(send(structureRoute.GET, "", { novelId: novel.id }));
    const copy = s.acts[0]?.chapters[0]?.scenes[1];
    expect(copy?.wordCount).toBe(3);
    const content = await ok<ContentDto>(getContent(copy?.id ?? ""));
    expect(content.version).toBe(1);
    expect(await revisions(copy?.id ?? "")).toHaveLength(0);
  });
});

describe("export", () => {
  async function file(novelId: string, query = "") {
    const res = await send(novelExport.GET, `/api/v1/novels/${novelId}/export${query}`, {
      novelId,
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return { res, text: await res.text() };
  }

  it("exports prose in story order and excludes non-prose by default", async () => {
    const { novel, chapter, scene } = await setup();
    const second = await ok<SceneDto>(
      send(
        chapterScenes.POST,
        "",
        { chapterId: chapter.id },
        { title: "Second", afterId: scene.id },
      ),
      201,
    );
    await ok(
      save(
        scene.id,
        doc(p("First scene prose."), { type: "sceneBeat", attrs: { instruction: "Secret beat" } }),
        0,
      ),
    );
    await ok(
      save(
        second.id,
        doc(p("Second scene prose."), {
          type: "manuscriptSection",
          attrs: { export: false },
          content: [p("Hidden draft")],
        }),
        0,
      ),
    );
    const { res, text } = await file(novel.id);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(res.headers.get("content-disposition")).toContain("Tidewater-Oath.md");
    expect(text).toBe(
      "# Tidewater Oath\n\n## One\n\n### Low Tide\n\nFirst scene prose.\n\n* * *\n\nSecond scene prose.\n",
    );
    expect(text).not.toContain("Harbour");

    const all = await file(novel.id, "?format=text&beats=1&excluded=1");
    expect(all.text).toContain("[Beat: Secret beat]");
    expect(all.text).toContain("Hidden draft");
    expect(all.res.headers.get("content-type")).toContain("text/plain");

    const one = await file(novel.id, `?scope=scene&id=${second.id}`);
    expect(one.text).toBe("## One\n\n### Low Tide\n\nSecond scene prose.\n");

    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "manuscript.export" } });
    expect(JSON.stringify(audit.metadata)).not.toContain("prose");
  });

  it("exports a Word document of the whole novel or one chapter (IO-002)", async () => {
    const { novel, chapter, scene } = await setup();
    await ok(save(scene.id, doc(p("First scene prose.")), 0));
    const res = await send(novelExport.GET, `/api/v1/novels/${novel.id}/export?format=docx`, {
      novelId: novel.id,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(res.headers.get("content-disposition")).toContain("Tidewater-Oath.docx");
    const parts = readZip(Buffer.from(await res.arrayBuffer()));
    const document = parts.get("word/document.xml")?.toString("utf8") ?? "";
    expect(document).toContain("Tidewater Oath");
    expect(document).toContain("First scene prose.");
    expect(document).toContain(">One<");

    const part = await send(
      novelExport.GET,
      `/api/v1/novels/${novel.id}/export?format=docx&scope=chapter&id=${chapter.id}&acts=0`,
      { novelId: novel.id },
    );
    const partDoc =
      readZip(Buffer.from(await part.arrayBuffer()))
        .get("word/document.xml")
        ?.toString("utf8") ?? "";
    expect(partDoc).not.toContain("Tidewater Oath");
    expect(partDoc).not.toContain(">One<");
    expect(partDoc).toContain("First scene prose.");
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "manuscript.export" },
      orderBy: { at: "desc" },
    });
    expect(audit.metadata).toMatchObject({ format: "docx", acts: false, scope: "chapter" });
  });

  it("exports an e-book of the whole novel or one chapter, without what is left out (IO-009)", async () => {
    const { novel, chapter, scene } = await setup();
    await ok(
      save(
        scene.id,
        doc(p("First scene prose."), {
          type: "manuscriptSection",
          attrs: { export: false },
          content: [p("Hidden draft")],
        }),
        0,
      ),
    );
    const book = async (query: string) => {
      const res = await send(
        novelExport.GET,
        `/api/v1/novels/${novel.id}/export?format=epub${query}`,
        { novelId: novel.id },
      );
      expect(res.status).toBe(200);
      const checked = checkEpub(Buffer.from(await res.arrayBuffer()));
      expect(checked.problems).toEqual([]);
      return checked.pages.map((page) => page.xml).join("\n");
    };
    const whole = await book("");
    expect(whole).toContain("Tidewater Oath");
    expect(whole).toContain("First scene prose.");
    expect(whole).not.toContain("Hidden draft");
    expect(await book("&excluded=1")).toContain("Hidden draft");
    const part = await book(`&scope=chapter&id=${chapter.id}&acts=0`);
    expect(part).toContain("First scene prose.");
    expect(part).not.toContain("Tidewater Oath");
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "manuscript.export" },
      orderBy: { at: "desc" },
    });
    expect(audit.metadata).toMatchObject({ format: "epub", acts: false, scope: "chapter" });
  });

  it("makes a PDF in the background, for the person who asked only (IO-009, ADR-146)", async () => {
    const { novel, chapter, scene } = await setup();
    await ok(
      save(
        scene.id,
        doc(p("First scene prose 漢."), {
          type: "manuscriptSection",
          attrs: { export: false },
          content: [p("Hidden draft")],
        }),
        0,
      ),
    );
    const choices = {
      scope: "novel",
      beats: false,
      excluded: false,
      acts: true,
      subtitles: true,
      summaries: false,
      layout: "book",
      paper: "a4", // Not a book size: the layout's own is used.
    };
    const ask = (body: object = {}) =>
      ok<PdfExportDto>(send(novelPdf.POST, "", { novelId: novel.id }, { ...choices, ...body }));
    const look = (exportId: string, options = {}) =>
      send(pdfItem.GET, "", { novelId: novel.id, exportId }, undefined, options);
    const fetchFile = (exportId: string, options = {}) =>
      send(pdfFile.GET, "", { novelId: novel.id, exportId }, undefined, options);
    const work = async () => {
      while ((await runOnce(db)) !== null);
    };

    const asked = await ask();
    expect(asked).toMatchObject({ state: "waiting", progress: 0, fileName: "Tidewater-Oath.pdf" });
    expect((await fetchFile(asked.id)).status).toBe(409);
    await work();
    const ready = await ok<PdfExportDto>(look(asked.id));
    expect(ready).toMatchObject({ state: "ready", progress: 100, missing: ["漢"] });
    const res = await fetchFile(asked.id);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toContain("Tidewater-Oath.pdf");
    const data = Buffer.from(await res.arrayBuffer());
    expect(data).toHaveLength(ready.bytes ?? 0);
    const pdf = await readPdf(data);
    expect(pdf.pages).toHaveLength(ready.pages ?? 0);
    expect(pdf.pages[0]?.width).toBeCloseTo(419.5, 0); // A5
    const text = pdf.pages.map((page) => page.text).join(" ");
    expect(text).toContain("First scene prose");
    expect(text).not.toContain("Hidden draft");

    // Nobody else sees it, not even that it exists.
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect((await look(asked.id, { as: other })).status).toBe(404);
    expect((await fetchFile(asked.id, { as: other })).status).toBe(404);
    // Nor does an editor of this very workspace.
    const editor = await db.user.findFirstOrThrow({ where: { email: OTHER.email } });
    const colleague: Actor = {
      userId: editor.id,
      role: editor.role,
      sessionId: "test",
      workspace: { id: owner.workspaceId, role: "editor" },
    };
    await expect(getPdf(db, colleague, novel.id, asked.id)).rejects.toThrow();
    await expect(readPdfFile(db, colleague, novel.id, asked.id)).rejects.toThrow();
    const refused = await send(novelPdf.POST, "", { novelId: novel.id }, choices, { as: other });
    expect(refused.status).toBe(404);

    // Asking again drops the earlier one; cancelling stops the new one before it is made.
    const second = await ask({ scope: "chapter", id: chapter.id, excluded: true });
    expect((await look(asked.id)).status).toBe(404);
    await ok(
      send(pdfItem.DELETE, "", { novelId: novel.id, exportId: second.id }, undefined, {
        method: "DELETE",
      }),
    );
    await work();
    expect((await look(second.id)).status).toBe(404);
    expect(await db.pdfExport.count()).toBe(0);
    const failed = await db.job.count({
      where: { type: "manuscript.pdf", state: { not: "succeeded" } },
    });
    expect(failed).toBe(0);

    // The file is gone after a day.
    const third = await ask({ layout: "manuscript", paper: "letter" });
    await work();
    expect((await look(third.id)).status).toBe(200);
    const removed = await removeExpiredPdfs(db, new Date(Date.now() + PDF_KEPT_MS + 1000));
    expect(removed).toBe(1);

    const missing = await send(
      novelPdf.POST,
      "",
      { novelId: novel.id },
      { ...choices, scope: "chapter", id: newId() },
    );
    expect(missing.status).toBe(404);
    expect(
      (
        await send(novelExport.GET, `/api/v1/novels/${novel.id}/export?format=pdf`, {
          novelId: novel.id,
        })
      ).status,
    ).toBe(400);
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "manuscript.export" },
      orderBy: { at: "desc" },
    });
    expect(audit.metadata).toMatchObject({ format: "pdf", layout: "manuscript", paper: "letter" });
  });

  it("a PDF that cannot be made says so and leaves nothing half done", async () => {
    const { novel } = await setup();
    const asked = await requestPdf(
      db,
      {
        userId: (await db.user.findFirstOrThrow({ where: { email: OWNER.email } })).id,
        role: "owner",
        sessionId: "test",
        workspace: { id: (await db.workspace.findFirstOrThrow()).id, role: "owner" },
      },
      novel.id,
      {
        scope: "novel",
        beats: false,
        excluded: false,
        acts: true,
        subtitles: true,
        summaries: false,
        layout: "book",
        paper: "a5",
      },
    );
    await db.pdfExport.update({ where: { id: asked.id }, data: { request: { broken: true } } });
    await expect(runPdfExport(db, asked.id, false)).rejects.toThrow();
    expect((await db.pdfExport.findUniqueOrThrow({ where: { id: asked.id } })).state).toBe(
      "waiting",
    );
    await expect(runPdfExport(db, asked.id, true)).rejects.toThrow();
    const row = await db.pdfExport.findUniqueOrThrow({ where: { id: asked.id } });
    expect(row).toMatchObject({ state: "failed", data: null });
  });

  it("works with no prose at all and refuses bad scopes and other workspaces", async () => {
    const { novel } = await setup();
    expect((await file(novel.id)).text).toBe("# Tidewater Oath\n\n## One\n\n### Low Tide\n");
    const bad = await send(
      novelExport.GET,
      `/api/v1/novels/${novel.id}/export?scope=chapter&id=${newId()}`,
      { novelId: novel.id },
    );
    expect(bad.status).toBe(404);
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const res = await send(
      novelExport.GET,
      `/api/v1/novels/${novel.id}/export`,
      { novelId: novel.id },
      undefined,
      { as: other },
    );
    expect(res.status).toBe(404);
  });
});

describe("purge", () => {
  it("purging a novel removes its prose and revisions", async () => {
    const { novel, scene } = await setup();
    await ok(save(scene.id, doc(p("Gone with the novel")), 0));
    const current = await ok<NovelDto>(send(novelItem.GET, "", { novelId: novel.id }));
    const trashed = await ok<NovelDto>(
      send(
        novelLifecycle.POST,
        "",
        { novelId: novel.id },
        { action: "trash", expectedVersion: current.version },
      ),
    );
    const res = await send(
      novelItem.DELETE,
      "",
      { novelId: novel.id },
      { expectedVersion: trashed.version, confirmTitle: "Tidewater Oath" },
      { method: "DELETE" },
    );
    expect(res.status).toBe(204);
    expect(await db.sceneContent.count()).toBe(0);
    expect(await db.sceneRevision.count()).toBe(0);
  });
});
