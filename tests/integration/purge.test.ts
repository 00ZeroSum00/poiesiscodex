import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as actLifecycle from "@/app/api/v1/acts/[actId]/lifecycle/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryLifecycle from "@/app/api/v1/codex/entries/[entryId]/lifecycle/route.ts";
import * as entryProgressions from "@/app/api/v1/codex/entries/[entryId]/progressions/route.ts";
import * as entryItem from "@/app/api/v1/codex/entries/[entryId]/route.ts";
import * as history from "@/app/api/v1/novels/[novelId]/history/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelFields from "@/app/api/v1/novels/[novelId]/codex/fields/route.ts";
import * as novelSnippets from "@/app/api/v1/novels/[novelId]/snippets/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as purge from "@/app/api/v1/purge/route.ts";
import * as purgePreview from "@/app/api/v1/purge/preview/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as sceneLifecycle from "@/app/api/v1/scenes/[sceneId]/lifecycle/route.ts";
import * as sceneRoute from "@/app/api/v1/scenes/[sceneId]/route.ts";
import * as snippetLifecycle from "@/app/api/v1/snippets/[snippetId]/lifecycle/route.ts";
import { db } from "@/server/db/client.ts";
import type { EntryDto, FieldDto, SnippetDto } from "@/shared/schemas/codex.ts";
import type { HistoryDto } from "@/shared/schemas/history.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { PurgePreviewDto, PurgeResultDto } from "@/shared/schemas/purge.ts";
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

// Permanent deletion of parts (ADR-115, FND-020).

let cookie = "";
let workspaceId = "";

beforeEach(async () => {
  await resetDb();
  ({ workspaceId } = await createOwner());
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
  path = "/x",
) =>
  call(
    handler,
    makeRequest(path, {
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

async function fails(response: Promise<Response>, status: number, reason?: string) {
  const res = await response;
  const body = (await res.json()) as { error: { code: string; details?: { reason?: string } } };
  expect(res.status).toBe(status);
  if (reason) expect(JSON.stringify(body)).toContain(reason);
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]) => ({ type: "doc", content });

const preview = (kind: string, id: string, as = cookie) =>
  send(purgePreview.GET, {}, undefined, "GET", as, `/api/v1/purge/preview?kind=${kind}&id=${id}`);
const remove = (body: Record<string, unknown>, as = cookie) =>
  send(purge.POST, {}, { confirm: true, ...body }, "POST", as);

async function book() {
  const novel = await ok<NovelDto>(send(novels.POST, {}, { title: "Harbour" }), 201);
  const act = await ok<ActDto>(send(novelActs.POST, { novelId: novel.id }, { title: "One" }), 201);
  const keep = await ok<ActDto>(send(novelActs.POST, { novelId: novel.id }, { title: "Two" }), 201);
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, { actId: act.id }, { title: "Ch" }),
    201,
  );
  const keepChapter = await ok<ChapterDto>(
    send(actChapters.POST, { actId: keep.id }, { title: "Kept" }),
    201,
  );
  const scenes: SceneDto[] = [];
  for (const [i, title] of ["Arrival", "Storm"].entries()) {
    const scene = await ok<SceneDto>(
      send(chapterScenes.POST, { chapterId: chapter.id }, { title, summary: `Mira ${title}.` }),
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
          doc: doc(p(`Mira walks ${"far ".repeat(i + 2)}`)),
        },
        "PUT",
      ),
    );
    scenes.push(scene);
  }
  const kept = await ok<SceneDto>(
    send(chapterScenes.POST, { chapterId: keepChapter.id }, { title: "Kept scene" }),
    201,
  );
  const mira = await ok<EntryDto>(
    send(novelCodex.POST, { novelId: novel.id }, { type: "character", name: "Mira" }),
    201,
  );
  return { novel, act, chapter, scenes, kept, mira };
}

async function archiveAct(act: ActDto) {
  const fresh = await db.act.findUniqueOrThrow({ where: { id: act.id } });
  await ok(
    send(
      actLifecycle.POST,
      { actId: act.id },
      { action: "archive", expectedVersion: fresh.version },
    ),
  );
  // Archiving answers with the outline; the act's own version is read back.
  return db.act.findUniqueOrThrow({ where: { id: act.id } });
}

describe("permanent deletion of parts", () => {
  it("deletes an archived act with everything in it, after a preview", async () => {
    const { novel, act, scenes, kept, mira } = await book();
    const first = scenes[0];
    if (!first) throw new Error("no scene");
    // A reference, a detail change and a text revision on scenes being deleted.
    await ok<SceneDto>(
      send(
        sceneRoute.PATCH,
        { sceneId: first.id },
        { expectedVersion: first.version, referenceIds: [mira.id], status: "drafted" },
      ),
    );
    await db.sceneRevision.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId,
        novelId: novel.id,
        sceneId: first.id,
        doc: { type: "doc", content: [p("old")] },
        schemaVersion: 1,
        contentVersion: 1,
        wordCount: 1,
        reason: "checkpoint",
        label: "Old",
      },
    });

    // Not archived: refused, and nothing changes.
    await fails(preview("act", act.id), 409, "not_archived");
    const archived = await archiveAct(act);

    const shown = await ok<PurgePreviewDto>(preview("act", act.id));
    expect(shown).toMatchObject({ kind: "act", name: "One", version: archived.version });
    const goes = Object.fromEntries(shown.goes.map((l) => [l.key, l.count]));
    const revisionCount = await db.sceneRevision.count({
      where: { sceneId: { in: scenes.map((s) => s.id) } },
    });
    expect(revisionCount).toBeGreaterThan(1);
    expect(goes).toMatchObject({
      chapters: 1,
      scenes: 2,
      revisions: revisionCount,
      detailChanges: 1,
    });
    expect(goes.words).toBeGreaterThan(0);
    expect(shown.clears.find((l) => l.key === "references")?.count).toBe(1);
    expect(shown.blocked).toEqual([]);

    // Without the confirmation, or with a stale version, nothing is deleted.
    const unconfirmed = await send(
      purge.POST,
      {},
      { kind: "act", id: act.id, expectedVersion: archived.version },
      "POST",
    );
    expect(unconfirmed.status).toBe(400);
    await fails(remove({ kind: "act", id: act.id, expectedVersion: archived.version - 1 }), 409);
    expect(await db.scene.count({ where: { chapterId: { not: kept.chapterId } } })).toBe(2);

    const result = await ok<PurgeResultDto>(
      remove({ kind: "act", id: act.id, expectedVersion: archived.version }),
    );
    expect(result.goes).toEqual(shown.goes);
    expect(await db.act.count({ where: { id: act.id } })).toBe(0);
    expect(await db.chapter.count({ where: { actId: act.id } })).toBe(0);
    const ids = scenes.map((s) => s.id);
    for (const count of await Promise.all([
      db.scene.count({ where: { id: { in: ids } } }),
      db.sceneContent.count({ where: { sceneId: { in: ids } } }),
      db.sceneRevision.count({ where: { sceneId: { in: ids } } }),
      db.sceneDetailChange.count({ where: { sceneId: { in: ids } } }),
      db.sceneReference.count({ where: { sceneId: { in: ids } } }),
      db.mentionSource.count({ where: { sourceId: { in: ids } } }),
      db.mention.count({ where: { sourceId: { in: ids } } }),
    ])) {
      expect(count).toBe(0);
    }
    // The rest of the novel and the entry are untouched.
    expect(await db.scene.count({ where: { id: kept.id } })).toBe(1);
    expect(await db.codexEntry.count({ where: { id: mira.id } })).toBe(1);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "part.purge" } });
    expect(audit.metadata).toMatchObject({ chapters: 1, scenes: 2, references: 1 });
    expect(JSON.stringify(audit.metadata)).not.toContain("Mira");
    // Gone means gone: preview and purge again are 404.
    expect((await preview("act", act.id)).status).toBe(404);
  });

  it("refuses while a Codex change is placed at a scene being deleted", async () => {
    const { scenes, mira } = await book();
    const scene = scenes[1];
    if (!scene) throw new Error("no scene");
    await ok(
      send(
        entryProgressions.POST,
        { entryId: mira.id },
        { anchorSceneId: scene.id, operation: "replace", value: doc(p("Warden.")) },
      ),
      201,
    );
    const fresh = await db.scene.findUniqueOrThrow({ where: { id: scene.id } });
    await ok(
      send(
        sceneLifecycle.POST,
        { sceneId: scene.id },
        { action: "archive", expectedVersion: fresh.version },
      ),
    );
    const archived = await db.scene.findUniqueOrThrow({ where: { id: scene.id } });
    const shown = await ok<PurgePreviewDto>(preview("scene", scene.id));
    expect(shown.blocked).toEqual([{ entry: "Mira", scene: "Storm" }]);
    await fails(
      remove({ kind: "scene", id: scene.id, expectedVersion: archived.version }),
      409,
      "progressions_anchored",
    );
    expect(await db.scene.count({ where: { id: scene.id } })).toBe(1);
  });

  it("deletes a trashed entry and clears every link to it", async () => {
    const { novel, scenes, mira } = await book();
    const scene = scenes[0];
    if (!scene) throw new Error("no scene");
    const ally = await ok<EntryDto>(
      send(novelCodex.POST, { novelId: novel.id }, { type: "character", name: "Oren" }),
      201,
    );
    const field = await ok<FieldDto>(
      send(novelFields.POST, { novelId: novel.id }, { label: "Mentor", kind: "entry_ref" }),
      201,
    );
    const allyNow = await ok<EntryDto>(
      send(
        entryItem.PATCH,
        { entryId: ally.id },
        { expectedVersion: ally.version, fields: { [field.id]: mira.id } },
        "PATCH",
      ),
    );
    await ok<SceneDto>(
      send(
        sceneRoute.PATCH,
        { sceneId: scene.id },
        { expectedVersion: scene.version, povEntryId: mira.id, referenceIds: [mira.id] },
      ),
    );
    const fresh = await db.codexEntry.findUniqueOrThrow({ where: { id: mira.id } });
    // Still active: refused.
    await fails(preview("entry", mira.id), 409, "not_in_trash");
    const trashed = await ok<EntryDto>(
      send(
        entryLifecycle.POST,
        { entryId: mira.id },
        { action: "trash", expectedVersion: fresh.version },
      ),
    );
    const shown = await ok<PurgePreviewDto>(preview("entry", mira.id));
    const clears = Object.fromEntries(shown.clears.map((l) => [l.key, l.count]));
    expect(clears).toMatchObject({ references: 1, povScenes: 1, fieldValues: 1 });

    const listed = await ok<HistoryDto>(send(history.GET, { novelId: novel.id }));
    expect(listed.trash.entries.map((e) => e.id)).toEqual([mira.id]);
    expect(listed.canPurge).toBe(true);

    await ok<PurgeResultDto>(
      remove({ kind: "entry", id: mira.id, expectedVersion: trashed.version }),
    );
    expect(await db.codexEntry.count({ where: { id: mira.id } })).toBe(0);
    const after = await db.scene.findUniqueOrThrow({ where: { id: scene.id } });
    expect(after.povEntryId).toBeNull();
    expect(await db.codexFieldValue.count({ where: { entryId: ally.id } })).toBe(0);
    // Oren keeps a revision of the field it lost; the scene records the cleared POV.
    const revision = await db.codexEntryRevision.findFirst({
      where: { entryId: ally.id, reason: "before_destructive" },
    });
    expect(revision).not.toBeNull();
    expect(allyNow.id).toBe(ally.id);
    const change = await db.sceneDetailChange.findFirstOrThrow({
      where: { sceneId: scene.id },
      orderBy: { createdAt: "desc" },
    });
    expect(change.changes).toEqual({ povEntryId: { from: mira.id, to: null } });
  });

  it("deletes a trashed snippet; refuses others' and non-owners", async () => {
    const { novel } = await book();
    const snippet = await ok<SnippetDto>(
      send(novelSnippets.POST, { novelId: novel.id }, { title: "Notes", doc: doc(p("Tide.")) }),
      201,
    );
    const trashed = await ok<SnippetDto>(
      send(
        snippetLifecycle.POST,
        { snippetId: snippet.id },
        { action: "trash", expectedVersion: snippet.version },
      ),
    );
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect((await preview("snippet", snippet.id, other)).status).toBe(404);
    expect(
      (await remove({ kind: "snippet", id: snippet.id, expectedVersion: trashed.version }, other))
        .status,
    ).toBe(404);
    expect((await preview("snippet", snippet.id, "")).status).toBe(401);

    // An editor of this workspace may write but never delete permanently.
    const editor = await db.user.findFirstOrThrow({ where: { email: OTHER.email } });
    await db.membership.create({
      data: { id: crypto.randomUUID(), workspaceId, userId: editor.id, role: "editor" },
    });
    expect((await preview("snippet", snippet.id, other)).status).toBe(404);

    await ok<PurgeResultDto>(
      remove({ kind: "snippet", id: snippet.id, expectedVersion: trashed.version }),
    );
    expect(await db.snippet.count({ where: { id: snippet.id } })).toBe(0);
    expect(await db.snippetRevision.count({ where: { snippetId: snippet.id } })).toBe(0);
  });
});
