import "server-only";
import type { Db } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { isVisibleFrom, novelContext } from "@/server/services/codex/common.ts";
import { loadEntry, ownerOf } from "@/server/services/codex/entries.ts";
import { matchRules } from "@/server/services/codex/mention-index.ts";
import { detectMentions, excerptAround } from "@/shared/codex/mentions.ts";
import type { ChatMentionDto, ChatMentionsDto } from "@/shared/schemas/chat.ts";

// Names found in the author's own Workshop chats (WSH-009, ADR-144). Off until the novel's
// switch is on. Looked up when an entry's Mentions tab asks and never stored: so nothing that
// reads the mention index (the graph, the matrix, reviews, AI context) can ever count a chat.

const MAX_MESSAGES = 5000;
const MAX_LISTED = 200;

export async function chatMentions(
  client: Db,
  actor: Actor,
  entryId: string,
  novelId: string,
): Promise<ChatMentionsDto> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const { row: entry } = await loadEntry(client, actor, entryId, "library.read");
  if (!isVisibleFrom(novel, ownerOf(entry))) throw notFound();
  const { chatMentions: enabled } = await client.novel.findUniqueOrThrow({
    where: { id: novel.id },
    select: { chatMentions: true },
  });
  if (!enabled) return { enabled, mentions: [], more: false };

  const rules = await matchRules(client, { novelId: novel.id, seriesId: null }, null);
  const own = rules.filter((rule) => rule.entryId === entry.id);
  if (own.length === 0) return { enabled, mentions: [], more: false };

  // The author's messages and the answers they chose, newest first.
  const messages = await client.chatMessage.findMany({
    where: {
      thread: { novelId: novel.id, workspaceId: novel.workspaceId, userId: actor.userId },
      OR: [{ role: "user" }, { role: "assistant", selected: true, run: { isNot: null } }],
    },
    orderBy: [{ createdAt: "desc" }, { seq: "desc" }],
    take: MAX_MESSAGES + 1,
    select: {
      id: true,
      role: true,
      content: true,
      replyToId: true,
      createdAt: true,
      thread: { select: { id: true, title: true, archivedAt: true } },
      run: { select: { output: true } },
    },
  });
  let more = messages.length > MAX_MESSAGES;
  const found: Omit<ChatMentionDto, "candidates">[] = [];
  const candidatesOf: string[][] = [];
  for (const message of messages.slice(0, MAX_MESSAGES)) {
    const text = message.role === "user" ? message.content : (message.run?.output ?? "");
    // This entry's names alone first (quick); only then all names, so a longer name of another
    // entry or a shared alias is treated as in the manuscript.
    if (detectMentions(text, own).length === 0) continue;
    for (const match of detectMentions(text, rules)) {
      if (!match.entryIds.includes(entry.id)) continue;
      if (found.length === MAX_LISTED) {
        more = true;
        break;
      }
      found.push({
        threadId: message.thread.id,
        threadTitle: message.thread.title,
        archived: message.thread.archivedAt !== null,
        messageId: message.role === "user" ? message.id : (message.replyToId ?? message.id),
        from: message.role === "user" ? "you" : "answer",
        at: message.createdAt.toISOString(),
        excerpt: excerptAround(text, match.start, match.end),
      });
      candidatesOf.push(match.entryIds.length > 1 ? match.entryIds : []);
    }
    if (found.length === MAX_LISTED && more) break;
  }
  const names = new Map(
    (
      await client.codexEntry.findMany({
        where: { id: { in: [...new Set(candidatesOf.flat())] } },
        select: { id: true, name: true },
      })
    ).map((row) => [row.id, row.name]),
  );
  return {
    enabled,
    mentions: found.map((mention, i) => ({
      ...mention,
      candidates: (candidatesOf[i] ?? []).map((id) => names.get(id) ?? "Untitled"),
    })),
    more,
  };
}
