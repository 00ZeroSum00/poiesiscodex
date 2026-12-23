"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import type {
  StoryCheckDetailDto,
  StoryCheckDto,
  StoryFindingDto,
} from "@/shared/schemas/story-checks.ts";

// The checks and findings of a novel, as the server has them (REV-008). A running check is asked
// about until it ends; the findings are read again whenever another scene is done.

const POLL_MS = 1200;

export interface Checks {
  checks: StoryCheckDto[] | null;
  /** The newest check, scene by scene. */
  current: StoryCheckDetailDto | null;
  findings: StoryFindingDto[] | null;
  error: string | null;
  /** The app stopped answering while a check was running. */
  lost: boolean;
  reload: () => Promise<void>;
  setFinding: (finding: StoryFindingDto) => void;
}

export function useChecks(novelId: string, revision: number): Checks {
  const [checks, setChecks] = useState<StoryCheckDto[] | null>(null);
  const [current, setCurrent] = useState<StoryCheckDetailDto | null>(null);
  const [findings, setFindings] = useState<StoryFindingDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  // Only the newest read counts: an older answer must not put back what has changed since.
  const reads = useRef(0);

  const loadFindings = useCallback(async () => {
    const read = ++reads.current;
    const list = await apiFetch<StoryFindingDto[]>(`/novels/${novelId}/story-findings`);
    if (read === reads.current) setFindings(list);
  }, [novelId]);

  const reload = useCallback(async () => {
    try {
      const [list] = await Promise.all([
        apiFetch<StoryCheckDto[]>(`/novels/${novelId}/story-checks`),
        loadFindings(),
      ]);
      // A running one is always the one to look at, even when a newer one is waiting.
      const shown = list.find((check) => check.state === "running") ?? list[0];
      setCurrent(
        shown
          ? await apiFetch<StoryCheckDetailDto>(`/novels/${novelId}/story-checks/${shown.id}`)
          : null,
      );
      setChecks(list);
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, "The story checks could not be loaded."));
    }
  }, [novelId, loadFindings]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first read, and after a Codex change
    void reload();
  }, [reload, revision]);

  const runningId = current?.state === "running" ? current.id : null;
  const done = useRef(0);
  useEffect(() => {
    if (!runningId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      timer = setTimeout(() => {
        apiFetch<StoryCheckDetailDto>(`/novels/${novelId}/story-checks/${runningId}`)
          .then((next) => {
            if (!live) return;
            setLost(false);
            setCurrent(next);
            const now = next.counts.total - next.counts.waiting;
            if (next.state !== "running") void reload();
            else {
              if (now !== done.current) void loadFindings().catch(() => undefined);
              look();
            }
            done.current = now;
          })
          .catch((caught: unknown) => {
            if (!live) return;
            if (caught instanceof ApiClientError && caught.status === 404) {
              void reload(); // Removed in another window.
              return;
            }
            // It may be restarting, after which the check goes on by itself: keep asking.
            setLost(true);
            look();
          });
      }, POLL_MS);
    };
    look();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [runningId, novelId, loadFindings, reload]);

  const setFinding = useCallback((finding: StoryFindingDto) => {
    reads.current++;
    setFindings((list) => list?.map((f) => (f.id === finding.id ? finding : f)) ?? null);
  }, []);

  return { checks, current, findings, error, lost, reload, setFinding };
}
