import { z } from "zod";
import type { RunDto } from "@/shared/schemas/ai.ts";

// Workshop chat (WSH-001…006, ADR-095, ADR-098).

export const CHAT_TITLE_MAX = 200;

export const threadCreateSchema = z.strictObject({
  title: z.string().trim().max(CHAT_TITLE_MAX).default(""),
});

export const threadUpdateSchema = z
  .strictObject({
    expectedVersion: z.int().min(1),
    title: z.string().trim().max(CHAT_TITLE_MAX).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine((r) => r.title !== undefined || r.pinned !== undefined || r.archived !== undefined, {
    error: "Nothing to change.",
  });
export type ThreadUpdate = z.input<typeof threadUpdateSchema>;

/** What a user message was sent with (ids and settings, no story text). */
export interface ChatChoicesDto {
  mode: "scene" | "novel_end";
  sceneId: string | null;
  modelId: string;
  promptId: string | null;
  codex: string[];
  snippets: string[];
  scenes: string[];
  messages: string[];
  /** The answer length asked for, in words; null for automatic. */
  answerWords: number | null;
}

/** A Codex entry's name in one of your chats (WSH-009); not a mention of the manuscript. */
export interface ChatMentionDto {
  threadId: string;
  threadTitle: string;
  archived: boolean;
  /** The message to show: yours, also when the name is in its answer. */
  messageId: string;
  from: "you" | "answer";
  at: string;
  /** Before / match / after, see `splitExcerpt`. */
  excerpt: string;
  /** For a name several entries share: all of them. */
  candidates: string[];
}

export interface ChatMentionsDto {
  /** The novel's switch; off means nothing was looked up. */
  enabled: boolean;
  /** Newest first. */
  mentions: ChatMentionDto[];
  /** There are more than are listed. */
  more: boolean;
}

export interface ChatThreadDto {
  id: string;
  novelId: string;
  title: string;
  pinned: boolean;
  archivedAt: string | null;
  version: number;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageDto {
  id: string;
  seq: number;
  role: "user" | "assistant";
  /** The author's words (user messages). */
  content: string;
  choices: ChatChoicesDto | null;
  /** Assistant messages: the run that holds the answer, or null if it is gone. */
  run: RunDto | null;
  replyToId: string | null;
  selected: boolean;
  createdAt: string;
}

export interface ChatThreadDetailDto {
  thread: ChatThreadDto;
  messages: ChatMessageDto[];
}

export interface ChatSendResultDto {
  userMessage: ChatMessageDto;
  assistantMessage: ChatMessageDto;
}
