"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import type { RunCreate, RunDto, RunStreamEvent } from "@/shared/schemas/ai.ts";
import { FINISHED_STATUSES } from "@/shared/schemas/ai.ts";

// One generation at a time from the browser: start it, follow its Server-Sent Events
// (a snapshot first, so a dropped connection resumes from the text so far), stop it.
// A run is never started again automatically (ADR-083).

export function useRun() {
  const [run, setRun] = useState<RunDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const source = useRef<EventSource | null>(null);

  const close = useCallback(() => {
    source.current?.close();
    source.current = null;
  }, []);

  useEffect(() => close, [close]);

  const follow = useCallback(
    (id: string) => {
      close();
      const events = new EventSource(`/api/v1/ai/runs/${id}/stream`);
      source.current = events;
      events.onmessage = (message: MessageEvent<string>) => {
        let event: RunStreamEvent;
        try {
          event = JSON.parse(message.data) as RunStreamEvent;
        } catch {
          return;
        }
        if (event.type === "snapshot" || event.type === "status") {
          setRun(event.run);
          if (FINISHED_STATUSES.includes(event.run.status)) close();
        } else {
          setRun((current) =>
            current === null
              ? current
              : event.type === "text"
                ? { ...current, output: current.output + event.text }
                : { ...current, reasoning: current.reasoning + event.text },
          );
        }
      };
      // EventSource reconnects by itself and the server sends a fresh snapshot. When the
      // run has ended meanwhile, fetch its final state once.
      events.onerror = () => {
        if (events.readyState === EventSource.CLOSED) {
          void apiFetch<RunDto>(`/ai/runs/${id}`)
            .then(setRun)
            .catch(() => undefined);
        }
      };
    },
    [close],
  );

  const start = useCallback(
    async (input: RunCreate) => {
      setError(null);
      setStarting(true);
      try {
        const created = await apiFetch<RunDto>("/ai/runs", { method: "POST", body: input });
        setRun(created);
        follow(created.id);
      } catch (caught) {
        setError(errorMessage(caught, "The model could not be started."));
      } finally {
        setStarting(false);
      }
    },
    [follow],
  );

  const stop = useCallback(async () => {
    if (!run) return;
    try {
      const stopped = await apiFetch<RunDto>(`/ai/runs/${run.id}/cancel`, { method: "POST" });
      setRun((current) =>
        current && current.id === stopped.id && !FINISHED_STATUSES.includes(current.status)
          ? stopped
          : current,
      );
    } catch (caught) {
      setError(errorMessage(caught, "Could not stop the model."));
    }
  }, [run]);

  /** Forgets the run shown (it keeps going on the server if it was still running). */
  const clear = useCallback(() => {
    close();
    setRun(null);
    setError(null);
  }, [close]);

  const active = run !== null && !FINISHED_STATUSES.includes(run.status);
  return { run, error, starting, active, start, stop, follow, clear };
}
