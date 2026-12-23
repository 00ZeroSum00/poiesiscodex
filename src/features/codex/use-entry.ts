"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useToast } from "@/components/ui/toast.tsx";
import { errorMessage } from "@/features/api/client.ts";
import { useSavers } from "@/features/write/write-context.ts";

// Loading and saving one Codex entry through the novel's savers (EntrySaver): what isn't
// saved yet outlives the panel, and is shown again when the entry is.

export type { EntrySaveState } from "@/features/codex/entry-saver.ts";

export function useEntry(id: string, readOnly: boolean) {
  const { drafts, entryFor } = useSavers();
  const toast = useToast();
  const saver = useMemo(() => entryFor(id), [entryFor, id]);
  const snapshot = useSyncExternalStore(
    saver.subscribe,
    () => saver.snapshot,
    () => saver.snapshot,
  );
  /** The load this panel asked for has answered: until then an older copy isn't shown. */
  const [opened, setOpened] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const ready = drafts !== null;

  useEffect(() => {
    if (!ready) return;
    let live = true;
    saver
      .open(readOnly)
      .then((outcome) => {
        if (!live) return;
        setLoadError(null);
        setOpened(true);
        if (outcome === "recovered")
          toast.show({
            title: "Recovered unsaved changes",
            description: `Changes to “${saver.snapshot.entry?.name ?? ""}” kept on this device have been saved.`,
            tone: "ok",
          });
      })
      .catch((error: unknown) => {
        if (live) setLoadError(errorMessage(error, "Couldn't load this entry."));
      });
    return () => {
      live = false;
      // Send what's left when the panel closes or shows another entry.
      void saver.flush();
    };
  }, [saver, ready, readOnly, tries, toast]);

  return {
    entry: opened ? snapshot.entry : null,
    setEntry: useCallback(
      (next: Parameters<typeof saver.adopt>[0]) => {
        saver.adopt(next);
      },
      [saver],
    ),
    loadError,
    retry: useCallback(() => {
      setLoadError(null);
      setTries((n) => n + 1);
    }, []),
    state: snapshot.state,
    message: snapshot.message,
    save: useCallback<typeof saver.save>(
      (patch, options) => {
        saver.save(patch, options);
      },
      [saver],
    ),
    reload: () => {
      saver.reload().catch((error: unknown) => {
        toast.show({ title: errorMessage(error, "Couldn't load this entry."), tone: "danger" });
      });
    },
    reloadKey: snapshot.loads,
  };
}
