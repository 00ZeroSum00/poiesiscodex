import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryProgressions from "@/app/api/v1/codex/entries/[entryId]/progressions/route.ts";
import * as entryRelations from "@/app/api/v1/codex/entries/[entryId]/relations/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelBundle from "@/app/api/v1/novels/[novelId]/bundle/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelFields from "@/app/api/v1/novels/[novelId]/codex/fields/route.ts";
import * as projectData from "@/app/api/v1/novels/[novelId]/export/data/route.ts";
import * as novelExport from "@/app/api/v1/novels/[novelId]/export/route.ts";
import * as novelSnippets from "@/app/api/v1/novels/[novelId]/snippets/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { readZip } from "@/server/archive/zip.ts";
import { db } from "@/server/db/client.ts";
import type { EntryDto, FieldDto } from "@/shared/schemas/codex.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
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

// Phase 11 exports (IO-008, IO-009, IO-011, ADR-110): HTML manuscript, Codex, snippets,
// own chats and metadata, alone or as a ZIP with a manifest; never credentials, other
// people's chats or another novel's data.

const SECRET = "sk-SENTINEL-do-not-export-4242";
const SECRET_HOST = "sentinel-provider.example.invalid";

let cookie = "";
let ownerId = "";
let workspaceId = "";

beforeEach(async () => {
  await resetDb();
  ({ userId: ownerId, workspaceId } = await createOwner());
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
    makeRequest("/api/v1/x", {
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

const doc = (...texts: string[]) => ({
  type: "doc",
  content: texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

async function download(handler: Handler, novelId: string, query: string, as = cookie) {
  return call(handler, makeRequest(`/api/v1/novels/${novelId}/x?${query}`, { cookie: as }), {
    novelId,
  });
}

async function fixture() {
  const series = await ok<SeriesDto>(send(seriesList.POST, {}, { title: "Harbor Lights" }), 201);
  const a = await ok<NovelDto>(
    send(novels.POST, {}, { title: "Tidewater Oath", seriesId: series.id, authorName: "Ana Ruiz" }),
    201,
  );
  const b = await ok<NovelDto>(
    send(novels.POST, {}, { title: "Saltmarsh Crown", seriesId: series.id }),
    201,
  );
  const lone = await ok<NovelDto>(send(novels.POST, {}, { title: "Unrelated Book" }), 201);
  const act = await ok<ActDto>(send(novelActs.POST, { novelId: a.id }, { title: "Arrival" }), 201);
  const chapter = await ok<ChapterDto>(
    send(actChapters.POST, { actId: act.id }, { title: "Harbour" }),
    201,
  );
  const scene = await ok<SceneDto>(
    send(chapterScenes.POST, { chapterId: chapter.id }, { title: "Dock" }),
    201,
  );
  await ok(
    send(
      sceneContent.PUT,
      { sceneId: scene.id },
      {
        expectedVersion: 0,
        clientId: "tab-export0001",
        schemaVersion: 1,
        doc: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Mira saw " },
                { type: "text", text: "<script>alert(1)</script>", marks: [{ type: "italic" }] },
                { type: "text", text: " & the key.", marks: [{ type: "bold" }] },
              ],
            },
            { type: "horizontalRule" },
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Élodie" }] }],
                },
              ],
            },
          ],
        },
      },
      "PUT",
    ),
  );

  const mira = await ok<EntryDto>(
    send(
      novelCodex.POST,
      { novelId: a.id },
      { type: "character", name: "Mira", scope: "series", aliases: ["the pilot"] },
    ),
    201,
  );
  const key = await ok<EntryDto>(
    send(novelCodex.POST, { novelId: a.id }, { type: "item", name: "Brine Key" }),
    201,
  );
  await db.codexEntry.update({
    where: { id: key.id },
    data: { description: doc("A key of salt glass.") },
  });
  await ok(send(novelCodex.POST, { novelId: b.id }, { type: "location", name: "Fogwall" }), 201);
  await ok(
    send(novelCodex.POST, { novelId: lone.id }, { type: "lore", name: "UnrelatedLore" }),
    201,
  );
  const role = await ok<FieldDto>(
    send(
      novelFields.POST,
      { novelId: a.id },
      {
        scope: "series",
        label: "Role",
        kind: "choice",
        options: [
          { id: "pilot", label: "Pilot" },
          { id: "warden", label: "Warden" },
        ],
        appliesTo: ["character"],
      },
    ),
    201,
  );
  await db.codexFieldValue.create({
    data: { entryId: mira.id, fieldId: role.id, workspaceId, value: "pilot" },
  });
  await ok(
    send(entryRelations.POST, { entryId: key.id }, { targetId: mira.id, kind: "owned by" }),
    201,
  );
  await ok(
    send(
      entryProgressions.POST,
      { entryId: mira.id },
      { anchorSceneId: scene.id, operation: "field", fieldId: role.id, value: "warden" },
    ),
    201,
  );

  await ok(
    send(
      novelSnippets.POST,
      { novelId: a.id },
      { title: "Tide tables", category: "Research", doc: doc("High water at noon.") },
    ),
    201,
  );
  await ok(
    send(
      novelSnippets.POST,
      { novelId: b.id },
      { title: "BookTwoSnippet", doc: doc("Only in book two.") },
    ),
    201,
  );

  // The owner's chat, and someone else's chat in the same novel.
  const mine = await db.chatThread.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      novelId: a.id,
      userId: ownerId,
      title: "Plot help",
    },
  });
  const runFor = async (output: string) => {
    const id = crypto.randomUUID();
    await db.generationRun.create({
      data: {
        id,
        workspaceId,
        userId: ownerId,
        providerType: "ollama",
        providerName: "Local",
        providerLocation: "local",
        modelName: "tiny-model",
        task: "chat",
        status: "completed",
        output,
        novelId: a.id,
      },
    });
    return id;
  };
  const question = crypto.randomUUID();
  await db.chatMessage.create({
    data: {
      id: question,
      threadId: mine.id,
      seq: 1,
      role: "user",
      content: "# Who is Mira?\nTell me.",
    },
  });
  await db.chatMessage.createMany({
    data: [
      {
        id: crypto.randomUUID(),
        threadId: mine.id,
        seq: 2,
        role: "assistant",
        replyToId: question,
        runId: await runFor("First answer"),
        selected: false,
      },
      {
        id: crypto.randomUUID(),
        threadId: mine.id,
        seq: 3,
        role: "assistant",
        replyToId: question,
        runId: await runFor("Mira is the pilot."),
      },
    ],
  });
  const other = await createOtherWorkspace();
  const theirs = await db.chatThread.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      novelId: a.id,
      userId: other.userId,
      title: "SomeoneElsesChat",
    },
  });
  await db.chatMessage.create({
    data: {
      id: crypto.randomUUID(),
      threadId: theirs.id,
      seq: 1,
      role: "user",
      content: "Private words",
    },
  });

  // A cloud connection with a key: must never appear anywhere.
  await db.modelConnection.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      name: `Cloud ${SECRET}`,
      type: "openai_compatible",
      baseUrl: `https://${SECRET_HOST}/v1`,
      location: "cloud",
      secret: `v1.k1.aaaa.bbbb.${SECRET}`,
      cloudConsentAt: new Date(),
    },
  });
  return { a, b, lone, scene, mira };
}

function unzip(bytes: Buffer): Map<string, string> {
  const entries = readZip(bytes, {
    maxFiles: 50,
    maxTotalBytes: 10_000_000,
    maxFileBytes: 5_000_000,
  });
  return new Map([...entries].map(([name, data]) => [name, data.toString("utf8")]));
}

function assertNoLeaks(text: string) {
  for (const forbidden of [
    SECRET,
    SECRET_HOST,
    "Fogwall",
    "UnrelatedLore",
    "BookTwoSnippet",
    "SomeoneElsesChat",
    "Private words",
    "First answer",
  ]) {
    expect(text, `found ${forbidden}`).not.toContain(forbidden);
  }
}

describe("exports", () => {
  it("exports the manuscript as a safe, standalone HTML page", async () => {
    const { a } = await fixture();
    const res = await download(novelExport.GET, a.id, "format=html&scope=novel");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-disposition")).toContain('filename="Tidewater-Oath.html"');
    const html = await res.text();
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<h1>Tidewater Oath</h1>");
    expect(html).toContain('<p class="author">Ana Ruiz</p>');
    expect(html).toContain("<h3>Harbour</h3>");
    expect(html).toContain("<em>&lt;script&gt;alert(1)&lt;/script&gt;</em>");
    expect(html).toContain("<strong> &amp; the key.</strong>");
    expect(html).toContain("<ul><li><p>Élodie</p></li></ul>");
    expect(html).not.toMatch(/<script/i);
    assertNoLeaks(html);
  });

  it("exports the Codex, snippets, own chats and metadata as a ZIP with a manifest", async () => {
    const { a } = await fixture();
    const res = await download(projectData.GET, a.id, "parts=codex,snippets,chats,metadata");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toContain("Tidewater-Oath-project-data.zip");
    const bytes = Buffer.from(await res.arrayBuffer());
    const files = unzip(bytes);
    expect([...files.keys()]).toEqual([
      "manifest.json",
      "codex.md",
      "codex.json",
      "musings.md",
      "chats.md",
      "metadata.json",
    ]);
    const manifest = JSON.parse(files.get("manifest.json") ?? "{}") as {
      format: string;
      files: { name: string; bytes: number }[];
      counts: Record<string, number>;
    };
    expect(manifest.format).toBe("poiesis-project-data");
    expect(manifest.counts).toEqual({ codex: 2, snippets: 1, chats: 1, metadata: 1 });
    expect(manifest.files.map((f) => f.name)).toEqual([
      "codex.md",
      "codex.json",
      "musings.md",
      "chats.md",
      "metadata.json",
    ]);

    const codex = files.get("codex.md") ?? "";
    expect(codex).toContain("## Characters");
    expect(codex).toContain("### Mira");
    expect(codex).toContain("- Also called: the pilot");
    expect(codex).toContain("- Role: Pilot");
    expect(codex).toContain("A key of salt glass.");
    expect(codex).toContain("- owned by: Mira");
    expect(codex).toMatch(/From “Dock”: .*\(Role\) — Warden/);
    const codexJson = JSON.parse(files.get("codex.json") ?? "{}") as {
      entries: { name: string; scope: string }[];
    };
    expect(codexJson.entries.map((e) => [e.name, e.scope])).toEqual([
      ["Mira", "series"],
      ["Brine Key", "novel"],
    ]);
    expect(files.get("musings.md")).toContain("# Musings — ");
    expect(files.get("musings.md")).toContain("## Tide tables");
    const chats = files.get("chats.md") ?? "";
    expect(chats).toContain("## Plot help");
    expect(chats).toContain("> # Who is Mira?");
    expect(chats).toContain("> Mira is the pilot.");
    expect(chats).toContain("**Answer (tiny-model)**");
    const metadata = JSON.parse(files.get("metadata.json") ?? "{}") as {
      novel: { title: string; series: string };
      structure: unknown;
    };
    expect(metadata.novel).toMatchObject({ title: "Tidewater Oath", series: "Harbor Lights" });
    expect(metadata.structure).toEqual({ acts: 1, chapters: 1, scenes: 1, words: 9 });
    for (const text of files.values()) assertNoLeaks(text);

    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "project.export" } });
    expect(audit.metadata).toMatchObject({ parts: "codex,snippets,chats,metadata", codex: 2 });
  });

  it("downloads one part as one file and refuses empty or unknown choices", async () => {
    const { a } = await fixture();
    const res = await download(projectData.GET, a.id, "parts=snippets");
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("content-disposition")).toContain("Tidewater-Oath-musings.md");
    expect(await res.text()).toContain("High water at noon.");
    expect((await download(projectData.GET, a.id, "parts=")).status).toBe(400);
    expect((await download(projectData.GET, a.id, "parts=secrets")).status).toBe(400);
  });

  it("keeps every export to its own workspace and never includes credentials", async () => {
    const { a } = await fixture();
    const other = await signIn(OTHER.email, OTHER.password);
    expect((await download(projectData.GET, a.id, "parts=codex", other)).status).toBe(404);
    expect((await download(novelExport.GET, a.id, "format=html&scope=novel", other)).status).toBe(
      404,
    );
    // Every manuscript format and the full bundle are free of credentials and outside data.
    for (const format of ["markdown", "text", "docx"]) {
      const res = await download(novelExport.GET, a.id, `format=${format}&scope=novel`);
      expect(res.status).toBe(200);
      const bytes = Buffer.from(await res.arrayBuffer());
      const text =
        format === "docx" ? [...unzip(bytes).values()].join("\n") : bytes.toString("utf8");
      assertNoLeaks(text);
    }
    const bundle = await call(
      novelBundle.GET,
      makeRequest(`/api/v1/novels/${a.id}/bundle`, { cookie }),
      { novelId: a.id },
    );
    expect(bundle.status).toBe(200);
    const bundleFiles = unzip(Buffer.from(await bundle.arrayBuffer()));
    const all = [...bundleFiles.values()].join("\n");
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(SECRET_HOST);
    expect(all).not.toContain("SomeoneElsesChat");
    expect(all).not.toContain("UnrelatedLore");
  });
});
