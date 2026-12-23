import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import { enqueueJob } from "@/server/jobs/queue.ts";
import { assertCan, type Action, type Actor } from "@/server/permissions/index.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { ScopeDto } from "@/shared/schemas/codex.ts";

// Scope rules shared by the Codex and snippet services (ADR-057, ADR-059).
// - An entry, field or snippet belongs to exactly one novel or one series.
// - From a novel you see its own items and those of its series (if any). A series item is
//   one row seen by every member book; nothing of one book is visible from another.

export interface NovelContext {
  id: string;
  workspaceId: string;
  title: string;
  seriesId: string | null;
  seriesTitle: string | null;
}

export interface OwnerScope {
  novelId: string | null;
  seriesId: string | null;
}

/** A novel the actor may act on, with its (live) series. Trashed novels are 404. */
export async function novelContext(
  client: Db | Tx,
  actor: Actor,
  novelId: string,
  action: Action,
): Promise<NovelContext> {
  const novel = await client.novel.findUnique({
    where: { id: novelId },
    select: {
      id: true,
      workspaceId: true,
      title: true,
      deletedAt: true,
      series: { select: { id: true, title: true, deletedAt: true } },
    },
  });
  if (!novel || novel.deletedAt) throw notFound();
  assertCan(actor, action, { type: "novel", id: novel.id, workspaceId: novel.workspaceId });
  const series = novel.series && !novel.series.deletedAt ? novel.series : null;
  return {
    id: novel.id,
    workspaceId: novel.workspaceId,
    title: novel.title,
    seriesId: series?.id ?? null,
    seriesTitle: series?.title ?? null,
  };
}

/** Rows visible from a novel: its own and its series'. */
export function visibleFrom(novel: NovelContext): { OR: OwnerScope[] } {
  const scopes: OwnerScope[] = [{ novelId: novel.id, seriesId: null }];
  if (novel.seriesId) scopes.push({ novelId: null, seriesId: novel.seriesId });
  return { OR: scopes };
}

export function isVisibleFrom(novel: NovelContext, owner: OwnerScope): boolean {
  return (
    owner.novelId === novel.id || (owner.seriesId !== null && owner.seriesId === novel.seriesId)
  );
}

/** Where a new item goes: the novel itself, or its series (409 if it has none). */
export function ownerFor(novel: NovelContext, scope: "novel" | "series"): OwnerScope {
  if (scope === "novel") return { novelId: novel.id, seriesId: null };
  if (!novel.seriesId) throw conflict("This novel is not part of a series.", "no_series");
  return { novelId: null, seriesId: novel.seriesId };
}

/**
 * Checks access to an item by its owner scope and returns a display scope. Items of a
 * trashed novel or series are 404 (they come back when it is restored).
 */
export async function ownerAccess(
  client: Db | Tx,
  actor: Actor,
  workspaceId: string,
  owner: OwnerScope,
  action: Action,
): Promise<ScopeDto> {
  if (owner.novelId) {
    const novel = await client.novel.findUnique({
      where: { id: owner.novelId },
      select: { title: true, deletedAt: true },
    });
    if (!novel || novel.deletedAt) throw notFound();
    assertCan(actor, action, { type: "novel", id: owner.novelId, workspaceId });
    return { kind: "novel", id: owner.novelId, title: novel.title };
  }
  if (owner.seriesId) {
    const series = await client.series.findUnique({
      where: { id: owner.seriesId },
      select: { title: true, deletedAt: true },
    });
    if (!series || series.deletedAt) throw notFound();
    assertCan(actor, action, { type: "series", id: owner.seriesId, workspaceId });
    return { kind: "series", id: owner.seriesId, title: series.title };
  }
  throw notFound();
}

export function scopeDto(novel: NovelContext, owner: OwnerScope): ScopeDto {
  return owner.novelId
    ? { kind: "novel", id: owner.novelId, title: novel.title }
    : { kind: "series", id: owner.seriesId ?? "", title: novel.seriesTitle ?? "" };
}

/** Serialises Codex changes that affect matching or scope within one novel or series. */
export async function lockCodex(tx: Tx, owner: OwnerScope): Promise<void> {
  const key = owner.novelId ? `novel:${owner.novelId}` : `series:${owner.seriesId ?? ""}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.codex:${key}`}))`;
}

/** Per-entry lock for entry updates (versions are checked under it). */
export async function lockEntry(tx: Tx, entryId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.entry:${entryId}`}))`;
}

/**
 * Matching rules changed in this scope (aliases, tracking, archive, scope moves): raise its
 * rules version and queue a re-index of everything that can see it (ADR-061). The job
 * records the version it was queued for: when the version has moved on, a newer job (queued
 * in the same transaction that raised it) does the work, so this one is skipped (P16-06).
 */
export async function rulesChanged(tx: Tx, workspaceId: string, owner: OwnerScope): Promise<void> {
  if (owner.novelId) {
    const novel = await tx.novel.update({
      where: { id: owner.novelId },
      data: { codexRulesVersion: { increment: 1 } },
      select: { codexRulesVersion: true },
    });
    await enqueueJob(tx, {
      type: "mentions.reindex_scope",
      workspaceId,
      scope: { novelId: owner.novelId, rulesVersion: novel.codexRulesVersion },
      idempotencyKey: `mentions.reindex:novel:${owner.novelId}:${String(novel.codexRulesVersion)}`,
    });
  } else if (owner.seriesId) {
    const series = await tx.series.update({
      where: { id: owner.seriesId },
      data: { codexRulesVersion: { increment: 1 } },
      select: { codexRulesVersion: true },
    });
    await enqueueJob(tx, {
      type: "mentions.reindex_scope",
      workspaceId,
      scope: { seriesId: owner.seriesId, rulesVersion: series.codexRulesVersion },
      idempotencyKey: `mentions.reindex:series:${owner.seriesId}:${String(series.codexRulesVersion)}`,
    });
  }
}

export type JsonInput = Prisma.InputJsonValue;
