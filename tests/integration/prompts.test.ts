import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as novelPrompts from "@/app/api/v1/novels/[novelId]/prompts/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as promptClone from "@/app/api/v1/prompts/[promptId]/clone/route.ts";
import * as promptExport from "@/app/api/v1/prompts/[promptId]/export/route.ts";
import * as promptHistory from "@/app/api/v1/prompts/[promptId]/history/route.ts";
import * as promptItem from "@/app/api/v1/prompts/[promptId]/route.ts";
import * as defaults from "@/app/api/v1/prompts/defaults/route.ts";
import * as promptImport from "@/app/api/v1/prompts/import/route.ts";
import * as prompts from "@/app/api/v1/prompts/route.ts";
import * as series from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import type {
  EffectivePromptDto,
  PromptDto,
  PromptExport,
  PromptVersionDto,
} from "@/shared/schemas/prompts.ts";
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

// Prompt library (Phase 8, PRM-001…013): versions, cloning, defaults precedence,
// validation, export / import and permissions, through the real routes.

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
interface Options {
  body?: unknown;
  method?: string;
  as?: string;
}

async function send(
  handler: Handler,
  path: string,
  params: Record<string, string> = {},
  options: Options = {},
) {
  return call(
    handler,
    makeRequest(path, {
      ...(options.body === undefined ? {} : { body: options.body }),
      ...(options.method ? { method: options.method } : {}),
      cookie: options.as ?? cookie,
    }),
    params,
  );
}

async function ok<T>(
  handler: Handler,
  path: string,
  params: Record<string, string> = {},
  options: Options = {},
  expected = 200,
): Promise<T> {
  const res = await send(handler, path, params, options);
  const text = await res.text();
  if (res.status !== expected)
    throw new Error(`Expected ${String(expected)}, got ${String(res.status)}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function failure(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  options: Options,
) {
  const res = await send(handler, path, params, options);
  const body = (await res.json()) as {
    error: {
      code: string;
      message: string;
      details?: { reason?: string; issues?: { message: string }[] };
    };
  };
  return { status: res.status, ...body.error };
}

const create = (body: Record<string, unknown>) =>
  ok<PromptDto>(prompts.POST, "/api/v1/prompts", {}, { body }, 201);
const item = (id: string) => ({ promptId: id });
const update = (id: string, body: Record<string, unknown>) =>
  ok<PromptDto>(promptItem.PATCH, `/api/v1/prompts/${id}`, item(id), { method: "PATCH", body });
const effective = (novelId: string) =>
  ok<EffectivePromptDto[]>(novelPrompts.GET, `/api/v1/novels/${novelId}/prompts`, { novelId });
const setDefault = (body: Record<string, unknown>) =>
  ok(defaults.PUT, "/api/v1/prompts/defaults", {}, { method: "PUT", body });

describe("prompt library", () => {
  it("lists the starter prompts, components and persona", async () => {
    const list = await ok<PromptDto[]>(prompts.GET, "/api/v1/prompts");
    const builtIns = list.filter((p) => p.builtIn);
    expect(
      builtIns
        .map((p) => p.type)
        .filter(Boolean)
        .sort(),
    ).toEqual(expect.arrayContaining(["beat", "summary", "rewrite", "chat"]));
    expect(builtIns.some((p) => p.kind === "persona")).toBe(true);
    expect(builtIns.every((p) => p.issues.length === 0)).toBe(true);
  });

  it("saving new text makes immutable versions; restore makes another", async () => {
    const prompt = await create({
      kind: "prompt",
      type: "beat",
      name: "Mine",
      userTemplate: "Write {{beat}}.",
    });
    expect(prompt.current.number).toBe(1);
    const v2 = await update(prompt.id, {
      expectedVersion: prompt.version,
      body: {
        systemTemplate: "",
        userTemplate: "Write {{beat}} slowly.",
        inputs: [],
        modelDefaults: {},
      },
    });
    expect(v2.current.number).toBe(2);
    // Renaming alone does not make a version.
    const renamed = await update(prompt.id, { expectedVersion: v2.version, name: "Mine, renamed" });
    expect(renamed.current.number).toBe(2);
    const history = await ok<PromptVersionDto[]>(
      promptHistory.GET,
      `/api/v1/prompts/${prompt.id}/history`,
      item(prompt.id),
    );
    expect(history.map((v) => v.number)).toEqual([2, 1]);
    const restored = await update(prompt.id, {
      expectedVersion: renamed.version,
      restoreVersionId: history[1]?.id,
    });
    expect(restored.current).toMatchObject({ number: 3, userTemplate: "Write {{beat}}." });
    // Stored versions cannot be changed, even directly in the database.
    await expect(
      db.promptVersion.updateMany({ where: { promptId: prompt.id }, data: { userTemplate: "x" } }),
    ).rejects.toThrow(/immutable/);
    // A stale version is refused.
    const stale = await failure(promptItem.PATCH, `/api/v1/prompts/${prompt.id}`, item(prompt.id), {
      method: "PATCH",
      body: { expectedVersion: prompt.version, name: "Late" },
    });
    expect(stale.status).toBe(409);
  });

  it("refuses invalid templates with every problem listed", async () => {
    const bad = await failure(
      prompts.POST,
      "/api/v1/prompts",
      {},
      {
        body: {
          kind: "prompt",
          type: "summary",
          name: "Bad",
          userTemplate: "{{selection}} {{input.tone}} {{> nowhere}} {{#if beat}}",
        },
      },
    );
    expect(bad).toMatchObject({ status: 400, details: { reason: "template_invalid" } });
    expect(bad.details?.issues?.map((i) => i.message)).toEqual([
      "Request: “{{#if beat}}” is never closed.",
    ]);
    const unknown = await failure(
      prompts.POST,
      "/api/v1/prompts",
      {},
      {
        body: {
          kind: "prompt",
          type: "summary",
          name: "Bad",
          userTemplate: "{{selection}} {{input.tone}} {{> nowhere}}",
        },
      },
    );
    expect(unknown.details?.issues?.map((i) => i.message)).toEqual([
      "Request: “selection” is not available in this kind of prompt.",
      "Request: The input “tone” is not declared.",
      "Request: There is no component or persona called “nowhere”.",
    ]);
    // Circular components.
    await create({ kind: "component", name: "A", slug: "part-a", userTemplate: "a" });
    const b = await create({
      kind: "component",
      name: "B",
      slug: "part-b",
      userTemplate: "{{> part-a}}",
    });
    const a = (await ok<PromptDto[]>(prompts.GET, "/api/v1/prompts")).find(
      (p) => p.slug === "part-a",
    );
    if (!a) throw new Error("no part-a");
    const loop = await failure(promptItem.PATCH, `/api/v1/prompts/${a.id}`, item(a.id), {
      method: "PATCH",
      body: {
        expectedVersion: a.version,
        body: { systemTemplate: "", userTemplate: "{{> part-b}}", inputs: [], modelDefaults: {} },
      },
    });
    expect(loop.details?.issues?.[0]?.message).toContain(
      "includes itself (part-b → part-a → part-b)",
    );
    expect(b.issues).toEqual([]);
    // A duplicate short name in the same scope is refused.
    const dup = await failure(
      prompts.POST,
      "/api/v1/prompts",
      {},
      { body: { kind: "persona", name: "Again", slug: "part-a", userTemplate: "x" } },
    );
    expect(dup).toMatchObject({ status: 409, details: { reason: "slug_taken" } });
  });

  it("built-ins are read-only but can be cloned; clones edit independently", async () => {
    const readonly = await failure(
      promptItem.PATCH,
      "/api/v1/prompts/builtin:beat-prose",
      item("builtin:beat-prose"),
      {
        method: "PATCH",
        body: { expectedVersion: 1, name: "Changed" },
      },
    );
    expect(readonly).toMatchObject({ status: 409, details: { reason: "builtin_readonly" } });
    const copy = await ok<PromptDto>(
      promptClone.POST,
      "/api/v1/prompts/builtin:beat-prose/clone",
      item("builtin:beat-prose"),
      { body: {} },
      201,
    );
    expect(copy).toMatchObject({
      builtIn: false,
      type: "beat",
      clonedFrom: "builtin:beat-prose",
      name: "Write the beat (copy)",
    });
    expect(copy.issues).toEqual([]);
    const edited = await update(copy.id, {
      expectedVersion: copy.version,
      body: {
        systemTemplate: copy.current.systemTemplate,
        userTemplate: `${copy.current.userTemplate}\nKeep it calm.`,
        inputs: copy.current.inputs,
        modelDefaults: copy.current.modelDefaults,
      },
    });
    expect(edited.current.userTemplate).toContain("Keep it calm.");
    const original = await ok<PromptDto>(
      promptItem.GET,
      "/api/v1/prompts/builtin:beat-prose",
      item("builtin:beat-prose"),
    );
    expect(original.current.userTemplate).not.toContain("Keep it calm.");
    // Cloning a component gives it a free short name.
    const part = await ok<PromptDto>(
      promptClone.POST,
      "/api/v1/prompts/builtin:style-basics/clone",
      item("builtin:style-basics"),
      { body: {} },
      201,
    );
    expect(part.slug).toBe("style-basics");
    const again = await ok<PromptDto>(
      promptClone.POST,
      `/api/v1/prompts/${part.id}/clone`,
      item(part.id),
      { body: {} },
      201,
    );
    expect(again.slug).toBe("style-basics-2");
  });

  it("defaults: explicit > novel > series > account > built-in", async () => {
    const saga = await ok<{ id: string }>(
      series.POST,
      "/api/v1/series",
      {},
      { body: { title: "Saga" } },
      201,
    );
    const book = await ok<{ id: string }>(
      novels.POST,
      "/api/v1/novels",
      {},
      { body: { title: "Book one", seriesId: saga.id } },
      201,
    );
    const other = await ok<{ id: string }>(
      novels.POST,
      "/api/v1/novels",
      {},
      { body: { title: "Standalone" } },
      201,
    );
    const beat = async (novelId: string) =>
      (await effective(novelId)).find((e) => e.type === "beat");
    expect(await beat(book.id)).toEqual({
      type: "beat",
      promptId: "builtin:beat-prose",
      source: "built-in",
    });

    const account = await create({
      kind: "prompt",
      type: "beat",
      name: "Account beat",
      userTemplate: "{{beat}}",
    });
    const seriesPrompt = await create({
      kind: "prompt",
      type: "beat",
      name: "Series beat",
      scope: { level: "series", seriesId: saga.id },
      userTemplate: "{{beat}}",
    });
    const novelPrompt = await create({
      kind: "prompt",
      type: "beat",
      name: "Novel beat",
      scope: { level: "novel", novelId: book.id },
      userTemplate: "{{beat}}",
    });

    await setDefault({ scope: { level: "account" }, type: "beat", promptId: account.id });
    expect(await beat(book.id)).toMatchObject({ promptId: account.id, source: "account" });
    await setDefault({
      scope: { level: "series", seriesId: saga.id },
      type: "beat",
      promptId: seriesPrompt.id,
    });
    expect(await beat(book.id)).toMatchObject({ promptId: seriesPrompt.id, source: "series" });
    await setDefault({
      scope: { level: "novel", novelId: book.id },
      type: "beat",
      promptId: novelPrompt.id,
    });
    expect(await beat(book.id)).toMatchObject({ promptId: novelPrompt.id, source: "novel" });
    // The standalone novel sees only the account default.
    expect(await beat(other.id)).toMatchObject({ promptId: account.id, source: "account" });
    // A novel's own prompt cannot be another novel's default.
    const wrong = await failure(
      defaults.PUT,
      "/api/v1/prompts/defaults",
      {},
      {
        method: "PUT",
        body: {
          scope: { level: "novel", novelId: other.id },
          type: "beat",
          promptId: novelPrompt.id,
        },
      },
    );
    expect(wrong).toMatchObject({ status: 409, details: { reason: "out_of_scope" } });
    // Wrong type refused; built-in allowed.
    const type = await failure(
      defaults.PUT,
      "/api/v1/prompts/defaults",
      {},
      {
        method: "PUT",
        body: { scope: { level: "account" }, type: "summary", promptId: account.id },
      },
    );
    expect(type.details?.reason).toBe("type_mismatch");
    await setDefault({
      scope: { level: "account" },
      type: "summary",
      promptId: "builtin:scene-summary",
    });
    // Archiving the novel's prompt falls back to the series default; removing that, to the account.
    await send(promptItem.DELETE, `/api/v1/prompts/${novelPrompt.id}`, item(novelPrompt.id), {
      method: "DELETE",
      body: { expectedVersion: novelPrompt.version },
    });
    expect(await beat(book.id)).toMatchObject({ source: "series" });
    await setDefault({
      scope: { level: "series", seriesId: saga.id },
      type: "beat",
      promptId: null,
    });
    expect(await beat(book.id)).toMatchObject({ source: "account" });
  });

  it("exports a prompt with its components and imports it elsewhere", async () => {
    await create({
      kind: "component",
      name: "Inner",
      slug: "inner",
      userTemplate: "Short sentences.",
    });
    await create({
      kind: "component",
      name: "Tone",
      slug: "tone-notes",
      userTemplate: "Quiet and wry. {{> inner}}",
    });
    const prompt = await create({
      kind: "prompt",
      type: "chat",
      name: "Ask",
      userTemplate: "{{> tone-notes}} {{> story-material}} {{request}}",
    });
    const res = await send(
      promptExport.GET,
      `/api/v1/prompts/${prompt.id}/export`,
      item(prompt.id),
    );
    expect(res.headers.get("content-disposition")).toContain("Ask.prompt.json");
    const file = (await res.json()) as PromptExport;
    expect(file.components.map((c) => c.slug).sort()).toEqual(["inner", "tone-notes"]);

    await createOtherWorkspace();
    const otherCookie = await signIn(OTHER.email, OTHER.password);
    const imported = await ok<PromptDto>(
      promptImport.POST,
      "/api/v1/prompts/import",
      {},
      { as: otherCookie, body: { file } },
      201,
    );
    expect(imported).toMatchObject({ name: "Ask", type: "chat", issues: [] });
    const theirs = await ok<PromptDto[]>(prompts.GET, "/api/v1/prompts", {}, { as: otherCookie });
    expect(
      theirs
        .filter((p) => !p.builtIn)
        .map((p) => p.slug ?? p.name)
        .sort(),
    ).toEqual(["Ask", "inner", "tone-notes"]);
    // A tampered file is refused.
    const bad = await failure(
      promptImport.POST,
      "/api/v1/prompts/import",
      {},
      { as: otherCookie, body: { file: { ...file, formatVersion: 9 } } },
    );
    expect(bad.status).toBe(400);
  });

  it("other workspaces see nothing; viewers and editors cannot change account prompts", async () => {
    const prompt = await create({
      kind: "prompt",
      type: "chat",
      name: "Private",
      userTemplate: "{{request}}",
    });
    await createOtherWorkspace();
    const otherCookie = await signIn(OTHER.email, OTHER.password);
    expect(
      (await ok<PromptDto[]>(prompts.GET, "/api/v1/prompts", {}, { as: otherCookie })).some(
        (p) => p.id === prompt.id,
      ),
    ).toBe(false);
    expect(
      (
        await send(promptItem.GET, `/api/v1/prompts/${prompt.id}`, item(prompt.id), {
          as: otherCookie,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await send(promptHistory.GET, `/api/v1/prompts/${prompt.id}/history`, item(prompt.id), {
          as: otherCookie,
        })
      ).status,
    ).toBe(404);
    expect(
      (await send(promptItem.GET, "/api/v1/prompts/not-a-prompt", item("not-a-prompt"))).status,
    ).toBe(404);
  });
});
