-- P18-04 (ADR-144, WSH-009): whether names in the author's Workshop chats are listed on Codex
-- entries. Off for every novel until the author switches it on.

-- AlterTable
ALTER TABLE "Novel" ADD COLUMN "chatMentions" BOOLEAN NOT NULL DEFAULT false;
