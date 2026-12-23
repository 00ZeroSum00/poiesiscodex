import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as entryRelations from "@/app/api/v1/codex/entries/[entryId]/relations/route.ts";
import * as relationItem from "@/app/api/v1/codex/relations/[relationId]/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelEvents from "@/app/api/v1/novels/[novelId]/events/route.ts";
import * as novelFamily from "@/app/api/v1/novels/[novelId]/family/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import {
  FamilyIndex,
  buildTree,
  familyProblems,
  type FamilyDto,
} from "@/shared/genealogy/family.ts";
import type { EntryDto, RelationDto } from "@/shared/schemas/codex.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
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

// Family trees (P14-08, ADR-130, EXN-006): the family links between the entries a novel can
// see, with birth and death years from its Chronology; nothing of another book; a cycle in the
// data is identified (MP§11 P14 gate), also one that got past the checks (written straight to
// the database here, as old or imported data could be); a changed role shows at once; reading
// never writes. Synthetic names only.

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
      ...(as ? { cookie: as } : {}),
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

async function novel(title: string, seriesId?: string) {
  return ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title, ...(seriesId ? { seriesId } : {}) }),
    201,
  );
}

async function entry(novelId: string, name: string, scope?: "series") {
  return ok<EntryDto>(
    send(
      novelCodex.POST,
      `/api/v1/novels/${novelId}/codex`,
      { novelId },
      { type: "character", name, ...(scope ? { scope } : {}) },
    ),
    201,
  );
}

const family = (from: string, to: string, role: string) =>
  ok<RelationDto>(
    send(
      entryRelations.POST,
      `/api/v1/codex/entries/${from}/relations`,
      { entryId: from },
      { targetId: to, family: role },
    ),
    201,
  );

async function event(novelId: string, body: Record<string, unknown>) {
  return ok<{ id: string }>(
    send(novelEvents.POST, `/api/v1/novels/${novelId}/events`, { novelId }, body),
    201,
  );
}

const familyOf = (novelId: string, as = cookie) =>
  send(novelFamily.GET, `/api/v1/novels/${novelId}/family`, { novelId }, undefined, undefined, as);

describe("family trees", () => {
  it("shows the family links a novel can see, with life years from its Chronology", async () => {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Tide books" }),
      201,
    );
    const one = await novel("Book one", series.id);
    const two = await novel("Book two", series.id);
    const elder = await entry(one.id, "Elder", "series");
    const ada = await entry(one.id, "Ada");
    const ben = await entry(one.id, "Ben");
    const bea = await entry(two.id, "Bea");
    const shelved = await entry(one.id, "Shelved");
    await entry(one.id, "Loner");
    await family(ada.id, elder.id, "child_biological");
    await family(ada.id, ben.id, "partner");
    await family(bea.id, elder.id, "child_other");
    await family(shelved.id, ada.id, "child_biological");
    await db.codexEntry.update({ where: { id: shelved.id }, data: { archivedAt: new Date() } });

    await event(one.id, {
      title: "Ada is born",
      kind: "birth",
      start: { year: 1850, month: 3, day: 1 },
      entryIds: [ada.id],
    });
    await event(one.id, {
      title: "Ada dies",
      kind: "death",
      start: { year: 1910 },
      certainty: "approximate",
      entryIds: [ada.id],
    });
    // A second, later birth event does not replace the first.
    await event(one.id, {
      title: "Ada reborn?",
      kind: "birth",
      start: { year: 1860 },
      entryIds: [ada.id],
    });
    const gone = await event(one.id, {
      title: "Ben is born",
      kind: "birth",
      start: { year: 1849 },
      entryIds: [ben.id],
    });
    await db.storyEvent.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    // An ordinary event is not a birth.
    await event(one.id, {
      title: "Ben sails",
      kind: "event",
      start: { year: 1870 },
      entryIds: [ben.id],
    });
    // Book two's events about a series entry are not seen from book one.
    await event(two.id, {
      title: "Elder dies",
      kind: "death",
      start: { year: 1880 },
      entryIds: [elder.id],
    });

    const data = await ok<FamilyDto>(familyOf(one.id));
    expect(data.people.map((p) => [p.name, p.born, p.died])).toEqual([
      ["Ada", "1850", "c. 1910"],
      ["Ben", null, null],
      ["Elder", null, null],
    ]);
    expect(data.people.find((p) => p.name === "Elder")?.scope).toBe("series");
    expect(data.links.map((l) => l.family).sort()).toEqual(["parent_biological", "partner"]);
    expect(JSON.stringify(data)).not.toContain(bea.id);
    expect(JSON.stringify(data)).not.toContain(shelved.id);

    const index = new FamilyIndex(data);
    expect(buildTree(index, ada.id, "up", 3).next.map((n) => index.name(n.personId))).toEqual([
      "Elder",
    ]);
    expect(index.partners.get(ada.id)).toEqual([ben.id]);
    expect(familyProblems(index)).toEqual([]);

    const fromTwo = await ok<FamilyDto>(familyOf(two.id));
    expect(fromTwo.people.map((p) => [p.name, p.died])).toEqual([
      ["Bea", null],
      ["Elder", "1880"],
    ]);
  });

  it("identifies a biological cycle in the data and more than two biological parents", async () => {
    const book = await novel("Tidewater");
    const [ada, ben, cal, dee, eve] = [
      await entry(book.id, "Ada"),
      await entry(book.id, "Ben"),
      await entry(book.id, "Cal"),
      await entry(book.id, "Dee"),
      await entry(book.id, "Eve"),
    ];
    await family(ada.id, ben.id, "parent_biological");
    await family(ben.id, cal.id, "parent_biological");
    // The service refuses to close the loop, so write it as old or imported data would be.
    const workspaceId = (await db.novel.findUniqueOrThrow({ where: { id: book.id } })).workspaceId;
    await db.codexRelation.create({
      data: {
        id: newId(),
        workspaceId,
        sourceId: cal.id,
        targetId: ada.id,
        family: "parent_biological",
        directional: true,
      },
    });
    await family(dee.id, cal.id, "parent_biological");
    await family(eve.id, cal.id, "parent_biological");

    const index = new FamilyIndex(await ok<FamilyDto>(familyOf(book.id)));
    const problems = familyProblems(index);
    expect(problems.map((p) => [p.kind, p.severity, p.message])).toEqual([
      [
        "biological_cycle",
        "danger",
        "Impossible ancestry: Ada is their own biological ancestor (Ada → Ben → Cal → Ada, each a biological parent of the next).",
      ],
      ["too_many_parents", "notice", "Cal has 3 biological parents: Ben, Dee and Eve."],
    ]);
    // The tree still ends: each person once.
    const up = buildTree(index, ada.id, "up", 6);
    const names: string[] = [];
    const walk = (n: typeof up) => {
      names.push(index.name(n.personId) + (n.repeat ? " (again)" : ""));
      n.next.forEach(walk);
    };
    walk(up);
    expect(names).toEqual(["Ada", "Cal", "Ben", "Ada (again)", "Dee", "Eve"]);
  });

  it("shows a changed family role at once and writes nothing when read", async () => {
    const book = await novel("Tidewater");
    const ada = await entry(book.id, "Ada");
    const ben = await entry(book.id, "Ben");
    const link = await family(ada.id, ben.id, "parent_biological");
    const audits = await db.auditEvent.count();
    let data = await ok<FamilyDto>(familyOf(book.id));
    expect(await db.auditEvent.count()).toBe(audits);
    expect(data.links).toEqual([expect.objectContaining({ family: "parent_biological" })]);

    await ok(
      send(
        relationItem.PATCH,
        `/api/v1/codex/relations/${link.id}`,
        { relationId: link.id },
        { family: "parent_other", expectedVersion: link.version },
        "PATCH",
      ),
    );
    data = await ok<FamilyDto>(familyOf(book.id));
    const index = new FamilyIndex(data);
    expect(buildTree(index, ben.id, "up", 1).next).toEqual([
      expect.objectContaining({ personId: ada.id, role: "parent_other" }),
    ]);

    await ok(
      send(
        relationItem.PATCH,
        `/api/v1/codex/relations/${link.id}`,
        { relationId: link.id },
        { family: "none", expectedVersion: link.version + 1 },
        "PATCH",
      ),
    );
    data = await ok<FamilyDto>(familyOf(book.id));
    expect(data).toEqual({ people: [], links: [] });
  });

  it("needs a signed-in user who can read the novel", async () => {
    const book = await novel("Tidewater");
    expect((await familyOf(book.id, "")).status).toBe(401);
    await createOtherWorkspace();
    const stranger = await signIn(OTHER.email, OTHER.password);
    expect((await familyOf(book.id, stranger)).status).toBe(404);
    expect((await familyOf(crypto.randomUUID())).status).toBe(404);
  });
});
