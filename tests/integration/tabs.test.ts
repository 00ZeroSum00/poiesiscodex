import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as tabsRoute from "@/app/api/v1/novels/[novelId]/tabs/route.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import type { TabInfoDto, TabKind } from "@/shared/tabs.ts";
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

// Looking working tabs up (UI-016, ADR-151): titles for what this author may open from this
// novel, a reason for what can't stay open, and nothing about anything else.

let cookie = "";
let userId = "";
let workspaceId = "";
let rank = 0;
const next = () => `a${String(++rank).padStart(4, "0")}`;

function ask(novelId: string, items: [TabKind, string][] | string, as = cookie) {
  const list = typeof items === "string" ? items : items.map((item) => item.join(":")).join(",");
  return call(
    tabsRoute.GET,
    makeRequest(`/api/v1/novels/${novelId}/tabs?items=${encodeURIComponent(list)}`, { cookie: as }),
    { novelId },
  );
}

async function look(novelId: string, items: [TabKind, string][]): Promise<TabInfoDto[]> {
  const response = await ask(novelId, items);
  expect(response.status).toBe(200);
  return (await response.json()) as TabInfoDto[];
}

async function book(title: string, seriesId: string | null = null, workspace = workspaceId) {
  const [id, actId, chapterId] = [newId(), newId(), newId()];
  await db.novel.create({
    data: {
      id,
      workspaceId: workspace,
      title,
      libraryRank: next(),
      seriesId,
      ...(seriesId ? { seriesRank: next() } : {}),
    },
  });
  await db.act.create({
    data: { id: actId, workspaceId: workspace, novelId: id, rank: "a", title: "I" },
  });
  await db.chapter.create({
    data: { id: chapterId, workspaceId: workspace, novelId: id, actId, rank: "a", title: "Tide" },
  });
  const sceneId = newId();
  await db.scene.create({
    data: {
      id: sceneId,
      workspaceId: workspace,
      novelId: id,
      chapterId,
      rank: "a",
      title: `Scene of ${title}`,
    },
  });
  return { id, actId, chapterId, sceneId };
}

async function entry(name: string, owner: { novelId: string } | { seriesId: string }) {
  const id = newId();
  await db.codexEntry.create({
    data: {
      id,
      workspaceId,
      ...owner,
      type: "character",
      name,
      description: { type: "doc", content: [] },
      research: { type: "doc", content: [] },
    },
  });
  return id;
}

async function musing(title: string, novelId: string) {
  const id = newId();
  await db.snippet.create({
    data: { id, workspaceId, novelId, title, doc: { type: "doc", content: [] } },
  });
  return id;
}

async function chat(title: string, novelId: string, by = userId) {
  const id = newId();
  await db.chatThread.create({ data: { id, workspaceId, novelId, userId: by, title } });
  return id;
}

beforeAll(async () => {
  await resetDb();
});
beforeEach(async () => {
  await resetDb();
  const owner = await createOwner();
  userId = owner.userId;
  workspaceId = owner.workspaceId;
  cookie = await signIn(OWNER.email, OWNER.password);
});
afterAll(async () => {
  await db.$disconnect();
});

describe("working tabs", () => {
  it("names what is open, in the order asked", async () => {
    const a = await book("A");
    const mira = await entry("Mira", { novelId: a.id });
    const note = await musing("Knots", a.id);
    const talk = await chat("Who is the pilot?", a.id);
    const found = await look(a.id, [
      ["chat", talk],
      ["scene", a.sceneId],
      ["musing", note],
      ["entry", mira],
    ]);
    expect(found.map(({ title, detail, closed }) => [title, detail, closed])).toEqual([
      ["Who is the pilot?", "", null],
      ["Scene of A", "Tide", null],
      ["Knots", "", null],
      ["Mira", "", null],
    ]);
  });

  it("gives the reason when an item can't stay open", async () => {
    const a = await book("A");
    const mira = await entry("Mira", { novelId: a.id });
    const old = await entry("Old", { novelId: a.id });
    const now = new Date();
    await db.codexEntry.update({ where: { id: mira }, data: { deletedAt: now } });
    await db.codexEntry.update({ where: { id: old }, data: { archivedAt: now } });
    await db.chapter.update({ where: { id: a.chapterId }, data: { archivedAt: now } });
    const found = await look(a.id, [
      ["entry", mira],
      ["entry", old],
      ["scene", a.sceneId],
      ["musing", newId()],
    ]);
    // An archived entry can still be read; a scene in an archived chapter isn't in Write.
    expect(found.map((item) => item.closed)).toEqual(["trash", null, "archived", "gone"]);
    expect(found[1]?.archived).toBe(true);
  });

  it("shares what belongs to the series and hides other books, people and workspaces", async () => {
    const seriesId = newId();
    await db.series.create({
      data: { id: seriesId, workspaceId, title: "S", libraryRank: next() },
    });
    const a = await book("A", seriesId);
    const b = await book("B", seriesId);
    const shared = await entry("Shared", { seriesId });
    const secret = await entry("Secret of B", { novelId: b.id });
    const other = await createOtherWorkspace();
    const foreign = await book("Foreign", null, other.workspaceId);
    const theirs = await chat("Private", a.id, other.userId);
    const found = await look(a.id, [
      ["entry", shared],
      ["entry", secret],
      ["scene", b.sceneId],
      ["scene", foreign.sceneId],
      ["chat", theirs],
    ]);
    expect(found[0]).toMatchObject({ title: "Shared", closed: null });
    for (const hidden of found.slice(1))
      expect(hidden).toMatchObject({ title: "", detail: "", archived: false, closed: "gone" });

    const stranger = await signIn(OTHER.email, OTHER.password);
    expect((await ask(a.id, [["scene", a.sceneId]], stranger)).status).toBe(404);
  });

  it("refuses a list that isn't one", async () => {
    const a = await book("A");
    expect((await ask(a.id, "scene:1")).status).toBe(400);
    expect((await ask(a.id, `novel:${a.id}`)).status).toBe(400);
  });
});
