import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelFields from "@/app/api/v1/novels/[novelId]/codex/fields/route.ts";
import * as novelLabels from "@/app/api/v1/novels/[novelId]/labels/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as templates from "@/app/api/v1/templates/route.ts";
import { db } from "@/server/db/client.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type {
  ActDto,
  ChapterDto,
  SceneDto,
  StructureDto,
  TemplateDto,
} from "@/shared/schemas/structure.ts";
import * as structureRoute from "@/app/api/v1/novels/[novelId]/structure/route.ts";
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

// Novel templates (ADR-117, LIB-008).

let cookie = "";

beforeEach(async () => {
  await resetDb();
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];
const send = (
  handler: Handler,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
  as = cookie,
) =>
  call(
    handler,
    makeRequest("/x", {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie: as,
    }),
    params,
  );

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

async function source() {
  const novel = await ok<NovelDto>(
    send(novels.POST, {}, { title: "Model", language: "en-GB" }),
    201,
  );
  const set = await ok<NovelDto>(
    send(
      novelItem.PATCH,
      { novelId: novel.id },
      {
        expectedVersion: novel.version,
        defaultPov: "first",
        defaultTense: "present",
        exportDefaults: { format: "docx", summaries: true },
      },
      "PATCH",
    ),
  );
  const act = await ok<ActDto>(
    send(novelActs.POST, { novelId: novel.id }, { title: "Setup" }),
    201,
  );
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, { actId: act.id }, { title: "Opening", summary: "Hook." }),
    201,
  );
  const scene = await ok<SceneDto>(
    send(chapterScenes.POST, { chapterId: chapter.id }, { title: "Dock", summary: "Arrive." }),
    201,
  );
  await ok(
    send(
      sceneContent.PUT,
      { sceneId: scene.id },
      {
        expectedVersion: 0,
        clientId: "tab-aaaaaaaa",
        schemaVersion: 1,
        doc: { type: "doc", content: [p("SECRET-PROSE never copied.")] },
      },
      "PUT",
    ),
  );
  await ok(send(novelLabels.POST, { novelId: novel.id }, { name: "Clue", color: "ochre" }), 201);
  await ok(send(novelLabels.POST, { novelId: novel.id }, { name: "Twist", color: "plum" }), 201);
  await ok(
    send(
      novelFields.POST,
      { novelId: novel.id },
      {
        label: "Role",
        kind: "choice",
        options: [{ id: "pilot", label: "Pilot" }],
        appliesTo: ["character"],
      },
    ),
    201,
  );
  await ok(
    send(novelCodex.POST, { novelId: novel.id }, { type: "character", name: "SECRET-ENTRY" }),
    201,
  );
  return set;
}

const create = (body: Record<string, unknown>, as = cookie) =>
  send(novels.POST, {}, { title: "From template", ...body }, "POST", as);

describe("novel templates", () => {
  it("saves a novel's setup and starts a new novel from it", async () => {
    const model = await source();
    const saved = await ok<TemplateDto>(
      send(templates.POST, {}, { name: "My setup", fromNovelId: model.id, includeSetup: true }),
      201,
    );
    expect(saved.setup).toEqual({ labels: 2, fields: 1, settings: true });
    const listed = await ok<TemplateDto[]>(send(templates.GET, {}, undefined, "GET"));
    expect(listed.find((t) => t.id === saved.id)?.setup).toEqual(saved.setup);

    const fresh = await ok<NovelDto>(create({ templateId: saved.id }), 201);
    expect(fresh).toMatchObject({
      language: "en-GB",
      defaultPov: "first",
      defaultTense: "present",
    });
    const row = await db.novel.findUniqueOrThrow({ where: { id: fresh.id } });
    expect(row.exportDefaults).toMatchObject({ format: "docx", summaries: true });
    const structure = await ok<StructureDto>(
      send(structureRoute.GET, { novelId: fresh.id }, undefined, "GET"),
    );
    expect(structure.acts.map((a) => a.title)).toEqual(["Setup"]);
    expect(structure.acts[0]?.chapters[0]?.scenes[0]).toMatchObject({
      title: "Dock",
      summary: "Arrive.",
      wordCount: 0,
    });
    expect(structure.labels.map((l) => [l.name, l.color])).toEqual([
      ["Clue", "ochre"],
      ["Twist", "plum"],
    ]);
    const fields = await db.codexFieldDefinition.findMany({ where: { novelId: fresh.id } });
    expect(fields.map((f) => [f.label, f.kind, f.appliesTo])).toEqual([
      ["Role", "choice", ["character"]],
    ]);
    // Never prose, Codex entries or anything else from the source novel.
    expect(await db.sceneContent.count({ where: { novelId: fresh.id } })).toBe(0);
    expect(await db.codexEntry.count({ where: { novelId: fresh.id } })).toBe(0);
    const stored = await db.outlineTemplate.findUniqueOrThrow({ where: { id: saved.id } });
    expect(JSON.stringify(stored)).not.toContain("SECRET");
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { action: "novel.create", objectId: fresh.id },
    });
    expect(audit.metadata).toMatchObject({ template: saved.id });
  });

  it("outline-only and built-in templates keep the defaults empty", async () => {
    const model = await source();
    const outline = await ok<TemplateDto>(
      send(templates.POST, {}, { name: "Outline only", fromNovelId: model.id }),
      201,
    );
    expect(outline.setup).toBeNull();
    const fromOutline = await ok<NovelDto>(create({ templateId: outline.id }), 201);
    expect(fromOutline).toMatchObject({ language: "en", defaultPov: null });
    expect(await db.sceneLabel.count({ where: { novelId: fromOutline.id } })).toBe(0);
    expect(await db.act.count({ where: { novelId: fromOutline.id } })).toBe(1);

    const builtIn = await ok<NovelDto>(create({ templateId: "builtin:three-act" }), 201);
    expect(await db.act.count({ where: { novelId: builtIn.id } })).toBe(3);
    // An unknown template creates nothing.
    const before = await db.novel.count();
    expect((await create({ templateId: "builtin:nope" })).status).toBe(404);
    expect(await db.novel.count()).toBe(before);
  });

  it("another workspace's template cannot be used", async () => {
    const model = await source();
    const saved = await ok<TemplateDto>(
      send(templates.POST, {}, { name: "Mine", fromNovelId: model.id, includeSetup: true }),
      201,
    );
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect((await create({ templateId: saved.id }, other)).status).toBe(404);
    const theirs = await ok<TemplateDto[]>(send(templates.GET, {}, undefined, "GET", other));
    expect(theirs.some((t) => t.id === saved.id)).toBe(false);
  });
});
