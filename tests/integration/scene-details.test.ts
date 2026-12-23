import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as labelRoute from "@/app/api/v1/labels/[labelId]/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelLabels from "@/app/api/v1/novels/[novelId]/labels/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as restore from "@/app/api/v1/scene-detail-changes/[changeId]/restore/route.ts";
import * as sceneRoute from "@/app/api/v1/scenes/[sceneId]/route.ts";
import * as detailsHistory from "@/app/api/v1/scenes/[sceneId]/details-history/route.ts";
import { db } from "@/server/db/client.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type {
  ActDto,
  ChapterDto,
  LabelDto,
  SceneDetailHistoryDto,
  SceneDetailRestoreDto,
  SceneDto,
} from "@/shared/schemas/structure.ts";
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

// Scene details history (ADR-114, PLN-015, RVN-001/002 for summaries).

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

async function setup() {
  const novel = await ok<NovelDto>(send(novels.POST, {}, { title: "Harbour" }), 201);
  const act = await ok<ActDto>(send(novelActs.POST, { novelId: novel.id }, { title: "A" }), 201);
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, { actId: act.id }, { title: "C" }),
    201,
  );
  const scene = await ok<SceneDto>(
    send(chapterScenes.POST, { chapterId: chapter.id }, { title: "Arrival", summary: "First." }),
    201,
  );
  return { novel, scene };
}

const patch = (scene: SceneDto, body: Record<string, unknown>) =>
  ok<SceneDto>(
    send(sceneRoute.PATCH, { sceneId: scene.id }, { expectedVersion: scene.version, ...body }),
  );

const history = (sceneId: string, as = cookie) =>
  send(detailsHistory.GET, { sceneId }, undefined, "GET", as);

describe("scene details history", () => {
  it("records each change with before and after, and undoes one as a new change", async () => {
    const { novel, scene } = await setup();
    const label = await ok<LabelDto>(
      send(novelLabels.POST, { novelId: novel.id }, { name: "Clue", color: "ochre" }),
      201,
    );
    const mira = await ok<EntryDto>(
      send(novelCodex.POST, { novelId: novel.id }, { type: "character", name: "Mira" }),
      201,
    );
    let current = await patch(scene, { summary: "Second.", status: "drafted" });
    current = await patch(current, { labelIds: [label.id], povEntryId: mira.id, aiExcluded: true });
    // Saving the same value again records nothing; references alone are not details.
    current = await patch(current, { summary: "Second." });
    current = await patch(current, { referenceIds: [mira.id] });

    const list = await ok<SceneDetailHistoryDto>(history(scene.id));
    expect(list.changes).toHaveLength(2);
    const [second, first] = list.changes;
    expect(first?.reason).toBe("changed");
    expect(first?.changes).toEqual([
      { field: "summary", from: "First.", to: "Second." },
      { field: "status", from: "Planned", to: "Drafted" },
    ]);
    expect(second?.changes).toEqual([
      { field: "povEntryId", from: "", to: "Mira" },
      { field: "aiExcluded", from: "No", to: "Yes" },
      { field: "labelIds", from: "", to: "Clue" },
    ]);
    const rows = await db.sceneDetailChange.findMany({ where: { sceneId: scene.id } });
    expect(rows.every((row) => row.createdById !== null)).toBe(true);

    // Undo the first change: summary and status go back; the later change stays.
    const undone = await ok<SceneDetailRestoreDto>(
      send(restore.POST, { changeId: first?.id ?? "" }, { expectedVersion: current.version }),
    );
    expect(undone.skipped).toEqual([]);
    expect(undone.scene.summary).toBe("First.");
    expect(undone.scene.status).toBe("planned");
    expect(undone.scene.labelIds).toEqual([label.id]);
    expect(undone.scene.povEntryId).toBe(mira.id);

    const after = await ok<SceneDetailHistoryDto>(history(scene.id));
    expect(after.changes).toHaveLength(3);
    expect(after.changes[0]).toMatchObject({
      reason: "restored",
      restoredFromId: first?.id,
      changes: [
        { field: "summary", from: "Second.", to: "First." },
        { field: "status", from: "Drafted", to: "Planned" },
      ],
    });
    // Rows are never edited: the first change still says what it said.
    expect(after.changes[2]).toEqual(first);
    const audit = await db.auditEvent.findMany({ where: { action: "scene.details_restore" } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0]?.metadata)).not.toContain("First.");
  });

  it("refuses a stale undo and skips a label that is gone", async () => {
    const { novel, scene } = await setup();
    const label = await ok<LabelDto>(
      send(novelLabels.POST, { novelId: novel.id }, { name: "Gone", color: "ochre" }),
      201,
    );
    let current = await patch(scene, { labelIds: [label.id], title: "Landing" });
    current = await patch(current, { labelIds: [], title: "Arrival again" });
    const [latest] = (await ok<SceneDetailHistoryDto>(history(scene.id))).changes;
    const stale = await send(
      restore.POST,
      { changeId: latest?.id ?? "" },
      { expectedVersion: current.version - 1 },
    );
    expect(stale.status).toBe(409);

    const fresh = await db.sceneLabel.findUniqueOrThrow({ where: { id: label.id } });
    const removed = await send(
      labelRoute.DELETE,
      { labelId: label.id },
      { expectedVersion: fresh.version },
      "DELETE",
    );
    expect(removed.status).toBe(204);
    const undone = await ok<SceneDetailRestoreDto>(
      send(restore.POST, { changeId: latest?.id ?? "" }, { expectedVersion: current.version }),
    );
    expect(undone.skipped).toEqual(["labelIds"]);
    expect(undone.scene.title).toBe("Landing");
    expect(undone.scene.labelIds).toEqual([]);
    const shown = await ok<SceneDetailHistoryDto>(history(scene.id));
    expect(shown.changes.at(-1)?.changes).toContainEqual({
      field: "labelIds",
      from: "",
      to: "(removed label)",
    });
  });

  it("is private to the workspace", async () => {
    const { scene } = await setup();
    const current = await patch(scene, { title: "Mine" });
    const [change] = (await ok<SceneDetailHistoryDto>(history(scene.id))).changes;
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect((await history(scene.id, other)).status).toBe(404);
    const undo = await send(
      restore.POST,
      { changeId: change?.id ?? "" },
      { expectedVersion: current.version },
      undefined,
      other,
    );
    expect(undo.status).toBe(404);
    expect((await history(scene.id, "")).status).toBe(401);
  });
});
