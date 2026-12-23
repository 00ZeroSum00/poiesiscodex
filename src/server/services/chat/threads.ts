import "server-only";
import type { z } from "zod";
import type { ChatMessage, ChatThread, GenerationRun } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import { db, type Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { prepareRun, startRun } from "@/server/services/ai/context.ts";
import { aiWorkspace } from "@/server/services/ai/common.ts";
import { runDto } from "@/server/services/ai/runs.ts";
import { novelContext } from "@/server/services/codex/common.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import {
  threadCreateSchema,
  threadUpdateSchema,
  type ChatChoicesDto,
  type ChatMessageDto,
  type ChatSendResultDto,
  type ChatThreadDetailDto,
  type ChatThreadDto,
  type ThreadUpdate,
} from "@/shared/schemas/chat.ts";
import { contextRunSchema } from "@/shared/schemas/context.ts";

// Workshop chat threads (WSH-001…006, ADR-098). A thread belongs to one novel and to its
// author only. User messages keep the author's words; answers live on their runs.

type ThreadRow = ChatThread & { _count: { messages: number } };

function threadDto(row: ThreadRow): ChatThreadDto {
  return {
    id: row.id,
    novelId: row.novelId,
    title: row.title,
    pinned: row.pinned,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    version: row.version,
    messageCount: row._count.messages,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function choicesOf(value: unknown): ChatChoicesDto | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const ids = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    mode: raw.mode === "novel_end" ? "novel_end" : "scene",
    sceneId: str(raw.sceneId),
    modelId: str(raw.modelId) ?? "",
    promptId: str(raw.promptId),
    codex: ids(raw.codex),
    snippets: ids(raw.snippets),
    scenes: ids(raw.scenes),
    messages: ids(raw.messages),
    answerWords: typeof raw.answerWords === "number" ? raw.answerWords : null,
  };
}

function messageDto(row: ChatMessage & { run: GenerationRun | null }): ChatMessageDto {
  return {
    id: row.id,
    seq: row.seq,
    role: row.role,
    content: row.content,
    choices: choicesOf(row.context),
    run: row.run ? runDto(row.run) : null,
    replyToId: row.replyToId,
    selected: row.selected,
    createdAt: row.createdAt.toISOString(),
  };
}

const COUNT = { _count: { select: { messages: true } } } as const;

async function ownThread(actor: Actor, threadId: string): Promise<ThreadRow> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const row = await db.chatThread.findFirst({
    where: { id: threadId, workspaceId, userId: actor.userId },
    include: COUNT,
  });
  if (!row) throw notFound();
  // Losing access to the novel hides its conversations too.
  await novelContext(db, actor, row.novelId, "library.read");
  return row;
}

export async function listThreads(
  actor: Actor,
  novelId: string,
  options: { archived?: boolean } = {},
): Promise<ChatThreadDto[]> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  await novelContext(db, actor, novelId, "library.read");
  const rows = await db.chatThread.findMany({
    where: {
      workspaceId,
      novelId,
      userId: actor.userId,
      ...(options.archived ? {} : { archivedAt: null }),
    },
    include: COUNT,
    orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }, { id: "asc" }],
    take: 200,
  });
  return rows.map(threadDto);
}

export async function createThread(
  actor: Actor,
  novelId: string,
  raw: z.input<typeof threadCreateSchema>,
  ctx: ServiceContext = {},
): Promise<ChatThreadDto> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  await novelContext(db, actor, novelId, "library.read");
  const input = threadCreateSchema.parse(raw);
  const row = await db.$transaction(async (tx) => {
    const created = await tx.chatThread.create({
      data: { id: newId(), workspaceId, novelId, userId: actor.userId, title: input.title },
      include: COUNT,
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chat.thread_change",
      objectType: "chat_thread",
      objectId: created.id,
      requestId: ctx.requestId,
      metadata: { novelId, change: "create" },
    });
    return created;
  });
  return threadDto(row);
}

async function messagesOf(client: typeof db | Tx, threadId: string): Promise<ChatMessageDto[]> {
  const rows = await client.chatMessage.findMany({
    where: { threadId },
    orderBy: { seq: "asc" },
    include: { run: true },
  });
  return rows.map(messageDto);
}

export async function getThread(actor: Actor, threadId: string): Promise<ChatThreadDetailDto> {
  const thread = await ownThread(actor, threadId);
  return { thread: threadDto(thread), messages: await messagesOf(db, thread.id) };
}

export async function updateThread(
  actor: Actor,
  threadId: string,
  raw: ThreadUpdate,
  ctx: ServiceContext = {},
): Promise<ChatThreadDto> {
  const input = threadUpdateSchema.parse(raw);
  const thread = await ownThread(actor, threadId);
  const now = ctx.now ?? new Date();
  const row = await db.$transaction(async (tx) => {
    const changed = await tx.chatThread.updateMany({
      where: { id: thread.id, version: input.expectedVersion },
      data: {
        version: { increment: 1 },
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
        ...(input.archived === undefined ? {} : { archivedAt: input.archived ? now : null }),
      },
    });
    if (changed.count === 0) throw versionConflict(thread.version);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chat.thread_change",
      objectType: "chat_thread",
      objectId: thread.id,
      requestId: ctx.requestId,
      metadata: {
        novelId: thread.novelId,
        change:
          input.archived === true
            ? "archive"
            : input.archived === false
              ? "restore"
              : input.pinned !== undefined
                ? "pin"
                : "rename",
      },
    });
    return tx.chatThread.findUniqueOrThrow({ where: { id: thread.id }, include: COUNT });
  });
  return threadDto(row);
}

/** Deletes a conversation for good (ADR-098). Manuscript and Codex are never touched. */
export async function deleteThread(
  actor: Actor,
  threadId: string,
  expectedVersion: number,
  ctx: ServiceContext = {},
): Promise<void> {
  const thread = await ownThread(actor, threadId);
  await db.$transaction(async (tx) => {
    const removed = await tx.chatThread.deleteMany({
      where: { id: thread.id, version: expectedVersion },
    });
    if (removed.count === 0) throw versionConflict(thread.version);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chat.thread_delete",
      objectType: "chat_thread",
      objectId: thread.id,
      requestId: ctx.requestId,
      metadata: { novelId: thread.novelId, messages: thread._count.messages },
    });
  });
}

/** Locks the thread for appending and returns the next sequence number. */
async function nextSeq(tx: Tx, threadId: string): Promise<number> {
  await tx.$queryRaw`SELECT id FROM "ChatThread" WHERE id = ${threadId}::uuid FOR UPDATE`;
  const last = await tx.chatMessage.aggregate({ where: { threadId }, _max: { seq: true } });
  return (last._max.seq ?? 0) + 1;
}

const titleFrom = (text: string) => {
  const words = text.replace(/\s+/g, " ").trim();
  return words.length > 60 ? `${words.slice(0, 59)}…` : words;
};

/**
 * Sends a message (or answers the latest one again) from a preview the author saw. The
 * author's words are saved first, so they are kept even if the model can't be reached.
 */
export async function sendMessage(
  actor: Actor,
  threadId: string,
  raw: z.input<typeof contextRunSchema>,
  ctx: ServiceContext = {},
): Promise<ChatSendResultDto> {
  const thread = await ownThread(actor, threadId);
  if (thread.archivedAt)
    throw conflict("This conversation is archived. Restore it to continue.", "thread_archived");
  const input = contextRunSchema.parse(raw);
  if (input.context.task !== "chat" || input.context.thread?.id !== thread.id) {
    throw new ApiError("invalid_request", "This request is not for this conversation.");
  }
  const prepared = await prepareRun(actor, thread.novelId, input);
  const request = prepared.request;
  const replyTo = request.thread?.replyTo ?? null;
  const choices: ChatChoicesDto = {
    mode: request.mode,
    sceneId: request.sceneId,
    modelId: request.modelId,
    promptId: request.promptId,
    codex: request.codex,
    snippets: request.snippets,
    scenes: request.scenes,
    messages: request.thread?.messages ?? [],
    answerWords: request.answerWords,
  };
  const userId = await db.$transaction(async (tx) => {
    if (replyTo !== null) return replyTo;
    const seq = await nextSeq(tx, thread.id);
    const id = newId();
    await tx.chatMessage.create({
      data: {
        id,
        threadId: thread.id,
        seq,
        role: "user",
        content: request.request.trim(),
        context: { ...choices },
      },
    });
    await tx.chatThread.update({
      where: { id: thread.id },
      data: {
        version: { increment: 1 },
        ...(thread.title ? {} : { title: titleFrom(request.request) }),
      },
    });
    return id;
  });
  const run = await startRun(actor, thread.novelId, prepared, ctx);
  await db.$transaction(async (tx) => {
    const seq = await nextSeq(tx, thread.id);
    await tx.chatMessage.updateMany({
      where: { threadId: thread.id, replyToId: userId },
      data: { selected: false },
    });
    await tx.chatMessage.create({
      data: {
        id: newId(),
        threadId: thread.id,
        seq,
        role: "assistant",
        runId: run.id,
        replyToId: userId,
        selected: true,
      },
    });
    await tx.chatThread.update({ where: { id: thread.id }, data: { version: { increment: 1 } } });
  });
  const messages = await messagesOf(db, thread.id);
  const userMessage = messages.find((m) => m.id === userId);
  const assistantMessage = messages.find((m) => m.run?.id === run.id);
  if (!userMessage || !assistantMessage) throw notFound();
  return { userMessage, assistantMessage };
}

/** Chooses which answer to a message later turns use (ADR-098). */
export async function selectReply(
  actor: Actor,
  messageId: string,
  ctx: ServiceContext = {},
): Promise<ChatThreadDetailDto> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const message = await db.chatMessage.findFirst({
    where: { id: messageId, role: "assistant", thread: { workspaceId, userId: actor.userId } },
    select: { id: true, threadId: true, replyToId: true },
  });
  if (!message) throw notFound();
  const thread = await ownThread(actor, message.threadId);
  await db.$transaction(async (tx) => {
    await tx.chatMessage.updateMany({
      where: { threadId: thread.id, replyToId: message.replyToId },
      data: { selected: false },
    });
    await tx.chatMessage.update({ where: { id: message.id }, data: { selected: true } });
    await tx.chatThread.update({ where: { id: thread.id }, data: { version: { increment: 1 } } });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chat.thread_change",
      objectType: "chat_thread",
      objectId: thread.id,
      requestId: ctx.requestId,
      metadata: { novelId: thread.novelId, change: "select_answer" },
    });
  });
  return getThread(actor, thread.id);
}

/** The conversation as Markdown: the author's messages and the chosen answers (WSH-006). */
export async function exportThread(
  actor: Actor,
  threadId: string,
): Promise<{ title: string; markdown: string }> {
  const { thread, messages } = await getThread(actor, threadId);
  const title = thread.title || "Conversation";
  const out = [`# ${title}`, ""];
  for (const m of messages) {
    if (m.role === "user") {
      out.push("**You:**", "", m.content, "");
    } else if (m.selected && m.run?.output.trim()) {
      out.push(`**Answer (${m.run.modelName}):**`, "", m.run.output.trim(), "");
    }
  }
  return { title, markdown: `${out.join("\n").trim()}\n` };
}
