import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelMatrix from "@/app/api/v1/novels/[novelId]/matrix/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as sceneItem from "@/app/api/v1/scenes/[sceneId]/route.ts";
import { db } from "@/server/db/client.ts";
import { runOnce } from "@/server/jobs/worker.ts";
import type { EntryDto, MatrixDto } from "@/shared/schemas/codex.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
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

// Matrix (PLN-008, ADR-074): presence of Codex entries per active scene.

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

async function ok<T>(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  options: { body?: unknown; method?: string; as?: string } = {},
  status = 200,
): Promise<T> {
  const res = await call(
    handler,
    makeRequest(path, {
      ...(options.body === undefined ? {} : { body: options.body }),
      ...(options.method ? { method: options.method } : {}),
      cookie: options.as ?? cookie,
    }),
    params,
  );
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

describe("novel matrix (PLN-008)", () => {
  it("reports POV, manual links and detected mentions per active scene", async () => {
    const novel = await ok<NovelDto>(
      novels.POST,
      "/api/v1/novels",
      {},
      { body: { title: "Grid" } },
      201,
    );
    const act = await ok<ActDto>(
      novelActs.POST,
      `/api/v1/novels/${novel.id}/acts`,
      { novelId: novel.id },
      { body: { title: "One" } },
      201,
    );
    const chapter = await ok<ChapterDto>(
      actChapters.POST,
      `/api/v1/acts/${act.id}/chapters`,
      { actId: act.id },
      { body: { title: "C" } },
      201,
    );
    const scene = (title: string) =>
      ok<SceneDto>(
        chapterScenes.POST,
        `/api/v1/chapters/${chapter.id}/scenes`,
        { chapterId: chapter.id },
        { body: { title } },
        201,
      );
    const s1 = await scene("First");
    const s2 = await scene("Second");
    const s3 = await scene("Archived");
    const entry = (body: Record<string, unknown>) =>
      ok<EntryDto>(
        novelCodex.POST,
        `/api/v1/novels/${novel.id}/codex`,
        { novelId: novel.id },
        { body },
        201,
      );
    const mira = await entry({ type: "character", name: "Mira" });
    const key = await entry({ type: "item", name: "Brine Key" });
    const hidden = await entry({ type: "character", name: "Ghost" });

    await ok(
      sceneContent.PUT,
      `/api/v1/scenes/${s2.id}/content`,
      { sceneId: s2.id },
      {
        method: "PUT",
        body: {
          expectedVersion: 0,
          clientId: "tab-matrix01",
          schemaVersion: 1,
          doc: { type: "doc", content: [p("Mira found the Brine Key. Mira smiled. Ghost waved.")] },
        },
      },
    );
    await ok(
      sceneItem.PATCH,
      `/api/v1/scenes/${s1.id}`,
      { sceneId: s1.id },
      {
        method: "PATCH",
        body: { expectedVersion: s1.version, povEntryId: mira.id, referenceIds: [key.id] },
      },
    );
    await db.scene.update({ where: { id: s3.id }, data: { archivedAt: new Date() } });
    await db.codexEntry.update({ where: { id: hidden.id }, data: { deletedAt: new Date() } });
    for (let i = 0; i < 100; i++) if ((await runOnce(db)) === null) break;

    const matrix = await ok<MatrixDto>(novelMatrix.GET, `/api/v1/novels/${novel.id}/matrix`, {
      novelId: novel.id,
    });
    expect(matrix.entries.map((e) => e.name)).toEqual(["Mira", "Brine Key"]);
    const at = (sceneId: string, entryId: string) =>
      matrix.cells.find((c) => c.sceneId === sceneId && c.entryId === entryId);
    expect(at(s1.id, mira.id)).toMatchObject({ pov: true, reference: false, mentions: 0 });
    expect(at(s1.id, key.id)).toMatchObject({ pov: false, reference: true });
    expect(at(s2.id, mira.id)).toMatchObject({ pov: false, mentions: 2 });
    expect(at(s2.id, key.id)?.mentions).toBe(1);
    expect(matrix.cells.some((c) => c.sceneId === s3.id || c.entryId === hidden.id)).toBe(false);

    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const res = await call(
      novelMatrix.GET,
      makeRequest(`/api/v1/novels/${novel.id}/matrix`, { cookie: other }),
      { novelId: novel.id },
    );
    expect(res.status).toBe(404);
  });
});
