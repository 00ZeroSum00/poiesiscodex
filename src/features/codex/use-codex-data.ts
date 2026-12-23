"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/features/api/client.ts";
import { useCodex } from "@/features/codex/codex-context.tsx";
import type { EntrySummaryDto } from "@/shared/schemas/codex.ts";

/** The novel's current entries (its own and its series'), for pickers. */
export function useEntryChoices(): EntrySummaryDto[] {
  const { novelId, revision } = useCodex();
  const [entries, setEntries] = useState<EntrySummaryDto[]>([]);
  useEffect(() => {
    let live = true;
    apiFetch<EntrySummaryDto[]>(`/novels/${novelId}/codex`)
      .then((list) => {
        if (live) setEntries(list);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [novelId, revision]);
  return entries;
}
