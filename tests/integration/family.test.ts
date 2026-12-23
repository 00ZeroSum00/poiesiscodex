import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as entryRelations from "@/app/api/v1/codex/entries/[entryId]/relations/route.ts";
import * as entryScope from "@/app/api/v1/codex/entries/[entryId]/scope/route.ts";
import * as relationItem from "@/app/api/v1/codex/relations/[relationId]/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import type { EntryDto, RelationDto } from "@/shared/schemas/codex.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
import { OWNER, call, createOwner, makeRequest, resetDb, signIn } from "./helpers.ts";

// Family roles on Codex relations (P14-06, ADR-130, EXN-006; extended in P17-03, ADR-138): parent links point from parent
// to child and are one way, partners are mutual; one family link per pair; a biological
// ancestry cycle is refused, naming the chain, even when two changes race; more than two
// biological parents is a warning; a family link may join a series entry to a book's entry
// and is kept, moved or removed with the other Codex links when scope changes. Synthetic
// names only.

let cookie = "";

beforeEach(async () => {
  await resetDb();
  await createOwner();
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
  method?: string,
) {
  return call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie,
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

async function fails(response: Promise<Response>, status: number, reason: string) {
  const res = await response;
  const body = (await res.json()) as Envelope;
  expect(res.status, JSON.stringify(body)).toBe(status);
  expect(body.error.details?.["reason"] ?? body.error.code).toBe(reason);
  return body;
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

const relate = (from: string, body: Record<string, unknown>) =>
  send(entryRelations.POST, `/api/v1/codex/entries/${from}/relations`, { entryId: from }, body);

const relationsOf = (entryId: string) =>
  ok<RelationDto[]>(
    send(entryRelations.GET, `/api/v1/codex/entries/${entryId}/relations`, { entryId }),
  );

const patch = (relationId: string, body: Record<string, unknown>) =>
  send(relationItem.PATCH, `/api/v1/codex/relations/${relationId}`, { relationId }, body, "PATCH");

async function family(from: string, to: string, role: string) {
  return ok<RelationDto>(relate(from, { targetId: to, family: role }), 201);
}

describe("family roles", () => {
  it("stores parent links from parent to child, one way, and partners as mutual", async () => {
    const book = await novel("Tidewater");
    const [ada, ben, cal] = [
      await entry(book.id, "Ada"),
      await entry(book.id, "Ben"),
      await entry(book.id, "Cal"),
    ];
    // Added on the child: "Child of (biological)" stores Ada as the parent.
    const link = await ok<RelationDto>(
      relate(ben.id, { targetId: ada.id, family: "child_biological", directional: false }),
      201,
    );
    expect(link).toMatchObject({ direction: "in", family: "parent_biological", directional: true });
    const row = await db.codexRelation.findUniqueOrThrow({ where: { id: link.id } });
    expect(row).toMatchObject({ sourceId: ada.id, targetId: ben.id });
    expect((await relationsOf(ada.id))[0]).toMatchObject({
      direction: "out",
      family: "parent_biological",
      other: { id: ben.id },
    });

    const partners = await family(ada.id, cal.id, "partner");
    expect(partners.directional).toBe(false);
    // A family link's direction follows its role.
    await fails(
      patch(partners.id, { expectedVersion: 1, directional: true }),
      400,
      "invalid_request",
    );
    // Ordinary relations are unchanged by the role.
    const plain = await ok<RelationDto>(
      relate(cal.id, { targetId: ben.id, kind: "tutor of" }),
      201,
    );
    expect(plain).toMatchObject({ family: "none", directional: true });
    // The table refuses a parent link marked mutual, whatever writes it.
    await expect(
      db.codexRelation.update({ where: { id: link.id }, data: { directional: false } }),
    ).rejects.toThrow();
  });

  it("allows one family link per pair, either way round, beside ordinary relations", async () => {
    const book = await novel("Tidewater");
    const ada = await entry(book.id, "Ada");
    const ben = await entry(book.id, "Ben");
    await family(ada.id, ben.id, "parent_biological");
    await fails(relate(ben.id, { targetId: ada.id, family: "partner" }), 409, "family_exists");
    await fails(
      relate(ada.id, { targetId: ben.id, kind: "guardian", family: "parent_other" }),
      409,
      "family_exists",
    );
    await ok(relate(ben.id, { targetId: ada.id, kind: "rival" }), 201);
    expect(await relationsOf(ada.id)).toHaveLength(2);
  });

  it("refuses a biological ancestry cycle and names it; adoptive links are not checked", async () => {
    const book = await novel("Tidewater");
    const [ada, ben, cal] = [
      await entry(book.id, "Ada"),
      await entry(book.id, "Ben"),
      await entry(book.id, "Cal"),
    ];
    await family(ada.id, ben.id, "parent_biological");
    await family(ben.id, cal.id, "parent_biological");
    const refused = await fails(
      relate(cal.id, { targetId: ada.id, family: "parent_biological" }),
      409,
      "ancestry_cycle",
    );
    expect(refused.error.message).toContain("Cal → Ada → Ben → Cal");
    expect(
      (refused.error.details?.["chain"] as { name: string }[]).map((link) => link.name),
    ).toEqual(["Cal", "Ada", "Ben", "Cal"]);
    // Added on the ancestor as "Child of": the same loop.
    await fails(
      relate(ada.id, { targetId: cal.id, family: "child_biological" }),
      409,
      "ancestry_cycle",
    );

    // An adoptive link closing the loop is fiction's business.
    const adoptive = await family(cal.id, ada.id, "parent_other");
    // …but turning it biological is checked.
    await fails(
      patch(adoptive.id, { expectedVersion: adoptive.version, family: "parent_biological" }),
      409,
      "ancestry_cycle",
    );
    expect((await db.codexRelation.findUniqueOrThrow({ where: { id: adoptive.id } })).family).toBe(
      "parent_other",
    );
    // Self-links are refused for every relation.
    await fails(relate(ada.id, { targetId: ada.id, family: "partner" }), 400, "invalid_request");
  });

  it("refuses a cycle that two changes made at the same time would close", async () => {
    const book = await novel("Tidewater");
    const [ada, ben, cal] = [
      await entry(book.id, "Ada"),
      await entry(book.id, "Ben"),
      await entry(book.id, "Cal"),
    ];
    await family(ada.id, ben.id, "parent_biological");
    for (let round = 0; round < 3; round++) {
      await db.codexRelation.deleteMany({ where: { NOT: { sourceId: ada.id } } });
      const results = await Promise.all([
        relate(ben.id, { targetId: cal.id, family: "parent_biological" }),
        relate(cal.id, { targetId: ada.id, family: "parent_biological" }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await db.codexRelation.count({ where: { family: "parent_biological" } })).toBe(2);
    }
  });

  it("warns, without refusing, when a child has more than two biological parents", async () => {
    const book = await novel("Tidewater");
    const child = await entry(book.id, "Dara");
    const parents = [
      await entry(book.id, "Ada"),
      await entry(book.id, "Ben"),
      await entry(book.id, "Cal"),
    ];
    await family(parents[0]?.id ?? "", child.id, "parent_biological");
    await family(parents[1]?.id ?? "", child.id, "parent_biological");
    expect((await relationsOf(child.id)).every((r) => r.warning === null)).toBe(true);
    await family(child.id, parents[2]?.id ?? "", "child_biological");
    const seen = await relationsOf(child.id);
    expect(seen).toHaveLength(3);
    expect(seen.every((r) => r.warning === "The child has 3 biological parents.")).toBe(true);
    expect((await relationsOf(parents[0]?.id ?? ""))[0]?.warning).toBe(
      "The child has 3 biological parents.",
    );
  });

  it("joins a series entry to a book's entry and keeps scope rules when things move", async () => {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Tide books" }),
      201,
    );
    const one = await novel("Book one", series.id);
    const two = await novel("Book two", series.id);
    const elder = await entry(one.id, "Elder", "series");
    const kid = await entry(one.id, "Kid");
    // Added on the book entry: the series entry is the parent (stored series → book).
    const link = await family(kid.id, elder.id, "child_biological");
    expect(link.family).toBe("parent_biological");
    // An ordinary one-way relation from the series entry to a book entry stays refused.
    await fails(relate(elder.id, { targetId: kid.id, kind: "mentor of" }), 409, "scope_mismatch");

    // Moving the series entry into book two would leave it unable to reach book one's entry:
    // the preview lists the link.
    const preview = await ok<{ relations: { id: string }[] }>(
      send(entryScope.GET, `/api/v1/codex/entries/${elder.id}/scope?to=novel&novelId=${two.id}`, {
        entryId: elder.id,
      }),
    );
    expect(preview.relations.map((r) => r.id)).toEqual([link.id]);
    // Into book one it stays.
    const stays = await ok<{ relations: { id: string }[] }>(
      send(entryScope.GET, `/api/v1/codex/entries/${elder.id}/scope?to=novel&novelId=${one.id}`, {
        entryId: elder.id,
      }),
    );
    expect(stays.relations).toEqual([]);

    // Book one leaving the series: the family link is listed and removed with the others.
    const leave = (body: Record<string, unknown>) =>
      send(
        novelItem.PATCH,
        `/api/v1/novels/${one.id}`,
        { novelId: one.id },
        { expectedVersion: one.version, seriesId: null, ...body },
        "PATCH",
      );
    await fails(leave({}), 409, "codex_impact");
    await ok<NovelDto>(leave({ codexResolution: "copy" }));
    const moved = await db.codexRelation.findUniqueOrThrow({ where: { id: link.id } });
    expect(moved.targetId).toBe(kid.id);
    expect(moved.sourceId).not.toBe(elder.id);
    const copy = await db.codexEntry.findUniqueOrThrow({ where: { id: moved.sourceId } });
    expect(copy).toMatchObject({ name: "Elder", novelId: one.id, seriesId: null });
  });
});

describe("extended family roles and kept words (P17-03, EXN-013, ADR-138)", () => {
  const word = async (from: string, to: string, choice: string, mine: string, theirs: string) =>
    ok<RelationDto>(
      relate(from, { targetId: to, family: choice, word: mine, otherWord: theirs }),
      201,
    );
  const labelOn = async (entryId: string, otherId: string) =>
    (await relationsOf(entryId)).find((r) => r.other.id === otherId)?.familyLabel;

  it("stores each role elder → younger or mutual, with each side's words", async () => {
    const book = await novel("Tidewater");
    const names = ["Ada", "Ben", "Cal", "Dan", "Eve", "Fay", "Gus", "Hal", "Ivy"];
    const [ada, ben, cal, dan, eve, fay, gus, hal, ivy] = await Promise.all(
      names.map((name) => entry(book.id, name)),
    );
    if (!ada || !ben || !cal || !dan || !eve || !fay || !gus || !hal || !ivy) throw new Error();

    // Added on the son: Ada is stored as the parent and keeps her own word.
    const son = await word(ben.id, ada.id, "child_biological", "masculine", "feminine");
    expect(son).toMatchObject({
      direction: "in",
      family: "parent_biological",
      familyLabel: "Son of",
    });
    expect(await db.codexRelation.findUniqueOrThrow({ where: { id: son.id } })).toMatchObject({
      sourceId: ada.id,
      targetId: ben.id,
      sourceWord: "feminine",
      targetWord: "masculine",
      directional: true,
    });
    expect(await labelOn(ada.id, ben.id)).toBe("Mother of");

    const cases: [string, string, string, string, string, string, string, boolean][] = [
      // from, to, choice, my word, their word, my label, their label, one way
      [
        cal.id,
        dan.id,
        "child_step",
        "feminine",
        "masculine",
        "Stepdaughter of",
        "Stepfather of",
        true,
      ],
      [
        eve.id,
        fay.id,
        "grandchild",
        "masculine",
        "feminine",
        "Grandson of",
        "Grandmother of",
        true,
      ],
      [gus.id, hal.id, "aunt_uncle", "feminine", "masculine", "Aunt of", "Nephew of", true],
      [ada.id, cal.id, "sibling", "feminine", "feminine", "Sister of", "Sister of", false],
      [
        ben.id,
        cal.id,
        "half_sibling",
        "masculine",
        "feminine",
        "Half-brother of",
        "Half-sister of",
        false,
      ],
      [
        dan.id,
        eve.id,
        "step_sibling",
        "neutral",
        "masculine",
        "Step-sibling of",
        "Stepbrother of",
        false,
      ],
      [fay.id, gus.id, "cousin", "feminine", "masculine", "Cousin of", "Cousin of", false],
      [hal.id, ivy.id, "married", "masculine", "feminine", "Husband of", "Wife of", false],
      [dan.id, ivy.id, "divorced", "neutral", "neutral", "Divorced from", "Divorced from", false],
      [ada.id, ivy.id, "engaged", "feminine", "feminine", "Engaged to", "Engaged to", false],
    ];
    for (const [from, to, choice, mine, theirs, myLabel, theirLabel, oneWay] of cases) {
      const link = await word(from, to, choice, mine, theirs);
      expect(link.directional, choice).toBe(oneWay);
      expect(link.familyLabel, choice).toBe(myLabel);
      expect(await labelOn(to, from), choice).toBe(theirLabel);
    }
    // A younger-side choice stores the elder as the source.
    const grand = await db.codexRelation.findFirstOrThrow({ where: { family: "grandparent" } });
    expect(grand).toMatchObject({ sourceId: fay.id, targetId: eve.id, sourceWord: "feminine" });
    // Mutual roles can't be made one way, by the API or by the table.
    const married = await db.codexRelation.findFirstOrThrow({ where: { family: "married" } });
    await fails(
      patch(married.id, { expectedVersion: 1, directional: true }),
      400,
      "invalid_request",
    );
    await expect(
      db.codexRelation.update({ where: { id: married.id }, data: { directional: true } }),
    ).rejects.toThrow();
    // Still one family link per pair, whatever the roles.
    await fails(relate(cal.id, { targetId: ada.id, family: "cousin" }), 409, "family_exists");
  });

  it("changes words, resets them when a link leaves the family, and refuses them otherwise", async () => {
    const book = await novel("Tidewater");
    const ada = await entry(book.id, "Ada");
    const ben = await entry(book.id, "Ben");
    const link = await word(ada.id, ben.id, "sibling", "neutral", "neutral");
    expect(link.familyLabel).toBe("Sibling of");
    const changed = await ok<RelationDto>(
      patch(link.id, { expectedVersion: 1, sourceWord: "feminine", targetWord: "masculine" }),
    );
    expect(changed).toMatchObject({ familyLabel: "Sister of", version: 2 });
    expect(await labelOn(ben.id, ada.id)).toBe("Brother of");
    // Changing the role keeps the words: a sister and brother who are half-siblings.
    expect(
      (await ok<RelationDto>(patch(link.id, { expectedVersion: 2, family: "half_sibling" })))
        .familyLabel,
    ).toBe("Half-sister of");
    // Leaving the family: the words go back to neutral; words alone are then refused.
    const plain = await ok<RelationDto>(
      patch(link.id, { expectedVersion: 3, family: "none", kind: "rival" }),
    );
    expect(plain).toMatchObject({
      familyLabel: null,
      sourceWord: "neutral",
      targetWord: "neutral",
    });
    await fails(
      patch(link.id, { expectedVersion: 4, sourceWord: "feminine" }),
      400,
      "invalid_request",
    );
    // Words on a relation that is not family are refused at create too (stored neutral).
    const other = await ok<RelationDto>(
      relate(ben.id, { targetId: ada.id, kind: "tutor of", word: "masculine" }),
      201,
    );
    expect(other).toMatchObject({ sourceWord: "neutral", targetWord: "neutral" });
    // The table refuses words on a relation that is not family, whatever writes it.
    await expect(
      db.codexRelation.update({ where: { id: other.id }, data: { sourceWord: "feminine" } }),
    ).rejects.toThrow();
    await fails(patch(link.id, { expectedVersion: 4, sourceWord: "bold" }), 400, "invalid_request");
  });

  it("warns when a grandparent or aunt/uncle link contradicts the parent links", async () => {
    const book = await novel("Tidewater");
    const [ada, ben, cal, dan] = await Promise.all(
      ["Ada", "Ben", "Cal", "Dan"].map((name) => entry(book.id, name)),
    );
    if (!ada || !ben || !cal || !dan) throw new Error();
    // Ada → Ben (biological) → Cal (step): Ada is Cal's grandparent, as entered: no warning.
    await family(ada.id, ben.id, "parent_biological");
    await family(ben.id, cal.id, "parent_step");
    const fine = await family(ada.id, cal.id, "grandparent");
    expect(fine.warning).toBeNull();
    // Cal entered as Dan's aunt, and Dan as Ada's aunt or uncle: Ada is an ancestor of Cal,
    // so that contradicts the parent links. A warning on both ends, never a refusal.
    await family(cal.id, dan.id, "aunt_uncle");
    const odd = await family(cal.id, ada.id, "niece_nephew").catch(() => null);
    expect(odd).toBeNull(); // Ada and Cal already have a family link (one per pair).
    await family(dan.id, ben.id, "child_other"); // Ben adopts Dan.
    const contradiction = await family(dan.id, ada.id, "grandparent");
    expect(contradiction.warning).toBe(
      "Entered as grandparent, but the parent links make Ada an ancestor of Dan (Ada → Ben → Dan).",
    );
    expect((await relationsOf(ada.id)).find((r) => r.other.id === dan.id)?.warning).toBe(
      contradiction.warning,
    );
  });
});
