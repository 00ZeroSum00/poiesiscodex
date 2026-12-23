"use client";

import { useCallback } from "react";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, conflictReason, errorMessage } from "@/features/api/client.ts";
import type { LifecycleRequest, NovelDto, SeriesDto } from "@/shared/schemas/library.ts";

// Client-side library actions shared by the library, series page and novel settings.
// Every write sends the version the screen was showing; a 409 means someone (another tab)
// changed it first, so the caller reloads instead of overwriting (FND-019).

export type LifecycleAction = LifecycleRequest["action"];

export const LIFECYCLE_COPY: Record<LifecycleAction, { done: string; verb: string }> = {
  archive: { done: "Archived", verb: "Archive" },
  unarchive: { done: "Restored from archive", verb: "Restore" },
  trash: { done: "Moved to trash", verb: "Move to trash" },
  untrash: { done: "Restored from trash", verb: "Restore" },
};

export type LifecycleOutcome =
  { ok: true } | { ok: false; reason: "series_inactive" | "stale" | "other"; message: string };

export function useLibraryActions(onChanged: () => void) {
  const toast = useToast();

  const report = useCallback(
    (error: unknown, title: string): LifecycleOutcome => {
      if (error instanceof ApiClientError && error.code === "version_conflict") {
        toast.show({
          title: "Changed somewhere else",
          description: "The latest version is now shown. Nothing was changed.",
          tone: "danger",
        });
        onChanged();
        return { ok: false, reason: "stale", message: error.message };
      }
      if (conflictReason(error) === "series_inactive") {
        return { ok: false, reason: "series_inactive", message: errorMessage(error) };
      }
      toast.show({ title, description: errorMessage(error), tone: "danger" });
      return { ok: false, reason: "other", message: errorMessage(error) };
    },
    [onChanged, toast],
  );

  const novelLifecycle = useCallback(
    async (
      novel: Pick<NovelDto, "id" | "title" | "version">,
      action: LifecycleAction,
      detachFromSeries = false,
    ): Promise<LifecycleOutcome> => {
      try {
        await apiFetch<NovelDto>(`/novels/${novel.id}/lifecycle`, {
          method: "POST",
          body: {
            expectedVersion: novel.version,
            action,
            ...(detachFromSeries ? { detachFromSeries } : {}),
          },
        });
        toast.show({ title: LIFECYCLE_COPY[action].done, description: novel.title, tone: "ok" });
        onChanged();
        return { ok: true };
      } catch (error) {
        return report(error, `Couldn't ${LIFECYCLE_COPY[action].verb.toLowerCase()} the novel`);
      }
    },
    [onChanged, report, toast],
  );

  const seriesLifecycle = useCallback(
    async (series: Pick<SeriesDto, "id" | "title" | "version">, action: LifecycleAction) => {
      try {
        await apiFetch<SeriesDto>(`/series/${series.id}/lifecycle`, {
          method: "POST",
          body: { expectedVersion: series.version, action },
        });
        toast.show({ title: LIFECYCLE_COPY[action].done, description: series.title, tone: "ok" });
        onChanged();
        return { ok: true } as const;
      } catch (error) {
        return report(error, `Couldn't ${LIFECYCLE_COPY[action].verb.toLowerCase()} the series`);
      }
    },
    [onChanged, report, toast],
  );

  const moveNovel = useCallback(
    async (novel: Pick<NovelDto, "id" | "version">, afterId: string | null) => {
      try {
        await apiFetch(`/novels/${novel.id}/move`, {
          method: "POST",
          body: { expectedVersion: novel.version, afterId },
        });
        onChanged();
      } catch (error) {
        report(error, "Couldn't move the novel");
      }
    },
    [onChanged, report],
  );

  const moveSeries = useCallback(
    async (series: Pick<SeriesDto, "id" | "version">, afterId: string | null) => {
      try {
        await apiFetch(`/series/${series.id}/move`, {
          method: "POST",
          body: { expectedVersion: series.version, afterId },
        });
        onChanged();
      } catch (error) {
        report(error, "Couldn't move the series");
      }
    },
    [onChanged, report],
  );

  return { novelLifecycle, seriesLifecycle, moveNovel, moveSeries, report };
}

/**
 * For "move up/down" in a manual list: the id the item should follow afterwards
 * (null = top), or undefined when it can't move that way.
 */
export function neighbourFor(
  ids: string[],
  id: string,
  direction: -1 | 1,
): string | null | undefined {
  const index = ids.indexOf(id);
  if (index < 0) return undefined;
  if (direction === -1) {
    if (index === 0) return undefined;
    return index === 1 ? null : (ids[index - 2] ?? null);
  }
  if (index === ids.length - 1) return undefined;
  return ids[index + 1] ?? undefined;
}
