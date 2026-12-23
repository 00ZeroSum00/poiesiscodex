import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as connectionModels from "@/app/api/v1/ai/connections/[connectionId]/models/route.ts";
import * as connections from "@/app/api/v1/ai/connections/route.ts";
import * as runItem from "@/app/api/v1/ai/runs/[runId]/route.ts";
import * as threadSend from "@/app/api/v1/chat/threads/[threadId]/send/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelThreads from "@/app/api/v1/novels/[novelId]/chat/threads/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as contextPreview from "@/app/api/v1/novels/[novelId]/context/preview/route.ts";
import * as extractCommit from "@/app/api/v1/novels/[novelId]/extract/commit/route.ts";
import * as extractPreview from "@/app/api/v1/novels/[novelId]/extract/preview/route.ts";
import * as novelSnippets from "@/app/api/v1/novels/[novelId]/snippets/route.ts";
import * as structureRoute from "@/app/api/v1/novels/[novelId]/structure/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import { settled } from "@/server/ai/executor.ts";
import { db } from "@/server/db/client.ts";
import type { DiscoveryDto, ModelDto, RunDto } from "@/shared/schemas/ai.ts";
import { FINISHED_STATUSES } from "@/shared/schemas/ai.ts";
import type { ChatSendResultDto, ChatThreadDto } from "@/shared/schemas/chat.ts";
import type { EntryDto, EntrySummaryDto, SnippetDto } from "@/shared/schemas/codex.ts";
import type { ContextPreviewDto } from "@/shared/schemas/context.ts";
import type { ExtractCommitDto, ExtractPreviewDto } from "@/shared/schemas/extract.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";
import type { ActDto, ChapterDto, StructureDto } from "@/shared/schemas/structure.ts";
import { type FakeServer, startFakeOllama } from "../support/fake-providers.ts";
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

// Extraction without AI (EXT-001, EXT-003, EXT-004, ADR-100): a chat answer or snippet is read
// on the server, staged with problems, duplicates and existing matches, and committed in one
// transaction after existing content, with provenance in the audit log. Synthetic text only.

const FAKE_OLLAMA = "http://127.0.0.1:39412";
let ollama: FakeServer;
let cookie = "";

beforeAll(async () => {
  ollama = await startFakeOllama(39412);
});

beforeEach(async () => {
  await settled();
  await resetDb();
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await settled().catch(() => undefined);
  await ollama.close();
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];
interface Envelope {
  error: {
    code: string;
    details?: { reason?: string; issues?: { path: string; message: string }[] };
  };
}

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
      cookie: as,
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function fails(response: Promise<Response>, status: number): Promise<Envelope> {
  const res = await response;
  const body = (await res.json()) as Envelope;
  expect(res.status, JSON.stringify(body)).toBe(status);
  return body;
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

async function novel(title = "Lantern Coast"): Promise<NovelDto> {
  return ok<NovelDto>(send(novels.POST, "/api/v1/novels", {}, { title }), 201);
}

const preview = (novelId: string, body: unknown, as = cookie) =>
  send(
    extractPreview.POST,
    `/api/v1/novels/${novelId}/extract/preview`,
    { novelId },
    body,
    undefined,
    as,
  );
const commit = (novelId: string, body: unknown) =>
  send(extractCommit.POST, `/api/v1/novels/${novelId}/extract/commit`, { novelId }, body);
const entries = (novelId: string) =>
  ok<EntrySummaryDto[]>(send(novelCodex.GET, `/api/v1/novels/${novelId}/codex`, { novelId }));

/** A chat answer whose text is set to the given synthetic text. */
async function chatAnswer(novelId: string, text: string): Promise<string> {
  const connection = await ok<{ id: string }>(
    send(
      connections.POST,
      "/api/v1/ai/connections",
      {},
      {
        name: "Fake",
        type: "ollama",
        baseUrl: FAKE_OLLAMA,
      },
    ),
    201,
  );
  const found = await ok<DiscoveryDto>(
    send(
      connectionModels.POST,
      `/api/v1/ai/connections/${connection.id}/models`,
      { connectionId: connection.id },
      undefined,
      "POST",
    ),
  );
  const model = found.models.find((m) => m.modelId === "fake-small:1b") as ModelDto;
  const thread = await ok<ChatThreadDto>(
    send(novelThreads.POST, `/api/v1/novels/${novelId}/chat/threads`, { novelId }, {}),
    201,
  );
  const context = {
    task: "chat",
    mode: "novel_end",
    modelId: model.id,
    request: "List the characters.",
    thread: { id: thread.id },
  };
  const pv = await ok<ContextPreviewDto>(
    send(contextPreview.POST, `/api/v1/novels/${novelId}/context/preview`, { novelId }, context),
  );
  const result = await ok<ChatSendResultDto>(
    send(
      threadSend.POST,
      `/api/v1/chat/threads/${thread.id}/send`,
      { threadId: thread.id },
      {
        context,
        previewHash: pv.previewHash,
      },
    ),
    201,
  );
  const runId = result.assistantMessage.run?.id ?? "";
  const until = Date.now() + 10_000;
  for (;;) {
    const r = await ok<RunDto>(send(runItem.GET, `/api/v1/ai/runs/${runId}`, { runId }));
    if (FINISHED_STATUSES.includes(r.status)) break;
    if (Date.now() > until) throw new Error("run did not finish");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  // The fake model's words are replaced by a synthetic answer to extract from.
  await db.generationRun.update({ where: { id: runId }, data: { output: text } });
  return result.assistantMessage.id;
}

const ANSWER = [
  "Here are the people so far:",
  "",
  "- **Nell Ward** (character, aka the Keeper): Keeps the lighthouse.",
  "- Tom Pike (character): The ferryman.",
  "- Harbour Light (place): The lamp room.",
  "- Mirela (sorceress): Unknown type.",
  "- Nell Ward (character): Listed twice.",
  "- Old Gull (character): Already in the Codex.",
].join("\n");

describe("extraction", () => {
  it("stages a chat answer: problems, duplicates and existing matches; commits atomically", async () => {
    const n = await novel();
    await ok<EntryDto>(
      send(
        novelCodex.POST,
        `/api/v1/novels/${n.id}/codex`,
        { novelId: n.id },
        {
          type: "character",
          name: "Old Gull",
        },
      ),
      201,
    );
    const messageId = await chatAnswer(n.id, ANSWER);
    const source = { kind: "chat_message", id: messageId };

    const staged = await ok<ExtractPreviewDto>(preview(n.id, { kind: "entries", source }));
    expect(staged.text).toBe(ANSWER);
    expect(staged.sourceLabel).toMatch(/^Chat answer in/);
    expect(staged.items.map((i) => i.name)).toEqual([
      "Nell Ward",
      "Tom Pike",
      "Harbour Light",
      "Mirela",
      "Nell Ward",
      "Old Gull",
    ]);
    const [nell, tom, light, mirela, twice, gull] = staged.items;
    expect(nell).toMatchObject({ type: "character", aliases: ["the Keeper"], problems: [] });
    expect(tom?.problems).toEqual([]);
    expect(light?.type).toBe("location");
    expect(mirela?.type).toBeNull();
    expect(mirela?.problems[0]).toMatch(/“sorceress” is not one of/);
    expect(twice?.duplicateOf).toBe(0);
    expect(gull?.existing?.name).toBe("Old Gull");

    // Invalid records are refused by the schema; nothing is saved.
    await fails(
      commit(n.id, {
        kind: "entries",
        source,
        items: [{ name: "Mirela", type: "sorceress", description: "" }],
      }),
      400,
    );
    // A duplicate inside the batch is refused; nothing is saved.
    const dup = await fails(
      commit(n.id, {
        kind: "entries",
        source,
        items: [
          { name: "Nell Ward", type: "character", aliases: ["the Keeper"] },
          { name: "the keeper", type: "character" },
        ],
      }),
      400,
    );
    expect(dup.error.details?.issues?.[0]?.path).toBe("items.1.name");
    // One clash with an existing entry rolls back the whole batch.
    const clash = await fails(
      commit(n.id, {
        kind: "entries",
        source,
        items: [
          { name: "Tom Pike", type: "character" },
          { name: "old gull", type: "character" },
        ],
      }),
      409,
    );
    expect(clash.error.details?.reason).toBe("entry_exists");
    expect((await entries(n.id)).map((e) => e.name)).toEqual(["Old Gull"]);

    // The chosen, corrected items are added together.
    const done = await ok<ExtractCommitDto>(
      commit(n.id, {
        kind: "entries",
        source,
        items: [
          {
            name: "Nell Ward",
            type: "character",
            aliases: ["the Keeper"],
            description: "Keeps the lighthouse.\n\nSecond paragraph.",
          },
          { name: "Tom Pike", type: "character", description: "The ferryman." },
          { name: "Mirela", type: "lore", description: "Corrected type." },
        ],
      }),
      201,
    );
    expect(done.created).toBe(3);
    const after = await entries(n.id);
    expect(after.map((e) => e.name).sort()).toEqual([
      "Mirela",
      "Nell Ward",
      "Old Gull",
      "Tom Pike",
    ]);
    const nellRow = await db.codexEntry.findUniqueOrThrow({
      where: { id: done.entryIds[0] ?? "" },
      include: { aliases: true },
    });
    expect(nellRow.aliases.map((a) => a.value)).toEqual(["the Keeper"]);
    expect(JSON.stringify(nellRow.description)).toContain("Second paragraph.");
    expect(nellRow.wordCount).toBe(5);

    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "extract.commit" } });
    expect(audit.metadata).toMatchObject({
      kind: "entries",
      created: 3,
      sourceKind: "chat_message",
      sourceId: messageId,
    });
    expect(JSON.stringify(audit.metadata)).not.toContain("lighthouse");
  });

  it("appends an outline from a snippet, never replacing, and records whether it was edited", async () => {
    const n = await novel();
    const act = await ok<ActDto>(
      send(novelActs.POST, `/api/v1/novels/${n.id}/acts`, { novelId: n.id }, { title: "Existing" }),
      201,
    );
    await ok<ChapterDto>(
      send(
        actChapters.POST,
        `/api/v1/acts/${act.id}/chapters`,
        { actId: act.id },
        { title: "Old" },
      ),
      201,
    );
    const snippet = await ok<SnippetDto>(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${n.id}/snippets`,
        { novelId: n.id },
        {
          title: "Plan",
          doc: {
            type: "doc",
            content: [
              { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Storm" }] },
              { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Night" }] },
              {
                type: "bulletList",
                content: [
                  { type: "listItem", content: [p("Lamp fails")] },
                  { type: "listItem", content: [p("Boat lost")] },
                ],
              },
            ],
          },
        },
      ),
      201,
    );
    const source = { kind: "snippet", id: snippet.id };
    const staged = await ok<ExtractPreviewDto>(preview(n.id, { kind: "outline", source }));
    expect(staged.text).toBe("# Storm\n## Night\n- Lamp fails\n- Boat lost");
    expect(staged.outline?.counts).toEqual({ acts: 1, chapters: 1, scenes: 2 });

    const edited = `${staged.text}\n- Dawn`;
    const done = await ok<ExtractCommitDto>(
      commit(n.id, { kind: "outline", source, text: edited }),
      201,
    );
    expect(done.created).toBe(5);
    const structure = await ok<StructureDto>(
      send(structureRoute.GET, `/api/v1/novels/${n.id}/structure`, { novelId: n.id }),
    );
    expect(structure.acts.map((a) => a.title)).toEqual(["Existing", "Storm"]);
    expect(structure.acts[1]?.chapters[0]?.scenes.map((s) => s.title)).toEqual([
      "Lamp fails",
      "Boat lost",
      "Dawn",
    ]);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "extract.commit" } });
    expect(audit.metadata).toMatchObject({
      kind: "outline",
      sourceKind: "snippet",
      sourceId: snippet.id,
      edited: "true",
      scenes: 3,
    });
  });

  it("keeps sources private and validates pasted text", async () => {
    const n = await novel();
    const messageId = await chatAnswer(n.id, ANSWER);
    // Another novel cannot use this answer as a source.
    const other = await novel("Other book");
    await fails(
      preview(other.id, { kind: "entries", source: { kind: "chat_message", id: messageId } }),
      404,
    );
    // Someone outside the workspace sees nothing.
    await createOtherWorkspace();
    const outsider = await signIn(OTHER.email, OTHER.password);
    await fails(
      preview(n.id, { kind: "entries", source: { kind: "chat_message", id: messageId } }, outsider),
      404,
    );
    // Pasted text must be given; it is parsed but nothing is saved by a preview.
    await fails(preview(n.id, { kind: "entries", source: { kind: "pasted" } }), 400);
    const pasted = await ok<ExtractPreviewDto>(
      preview(n.id, {
        kind: "entries",
        source: { kind: "pasted" },
        text: "Cove (location): Calm.",
      }),
    );
    expect(pasted.items[0]).toMatchObject({ name: "Cove", type: "location" });
    expect(await entries(n.id)).toEqual([]);
    expect(await db.auditEvent.count({ where: { action: "extract.commit" } })).toBe(0);
  });
});
