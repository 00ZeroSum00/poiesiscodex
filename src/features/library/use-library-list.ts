"use client";

import { useEffect, useState } from "react";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import type { Page } from "@/shared/schemas/library.ts";

export interface LibraryList<T> {
  items: T[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => void;
  reload: () => void;
}

interface Loaded<T> {
  /** The request this result answers: query string, reload count and page cursor. */
  key: string;
  items: T[];
  cursor: string | null;
  error: string | null;
}

/**
 * Loads a keyset-paginated list (LIB-004). Changing the query starts again from the first
 * page; a slower, older response never replaces a newer one. "Loading" is derived from
 * whether the latest result answers the latest request.
 */
export function useLibraryList<T>(path: string, params: Record<string, string>): LibraryList<T> {
  const search = new URLSearchParams(
    Object.entries(params).filter(([, value]) => value !== ""),
  ).toString();
  const [generation, setGeneration] = useState(0);
  const query = `${path}?${search}#`;
  const base = `${query}${String(generation)}`;
  // Cursors of pages requested beyond the first, remembered with the list they belong to.
  const [pages, setPages] = useState<{ base: string; cursors: string[] }>({
    base: "",
    cursors: [],
  });
  const [loaded, setLoaded] = useState<Loaded<T>>({
    key: "",
    items: [],
    cursor: null,
    error: null,
  });
  const extra = pages.base === base ? pages.cursors : [];
  const requestKey = `${base}|${extra.join(",")}`;

  useEffect(() => {
    let cancelled = false;
    const after = extra.at(-1) ?? null;
    const params = after ? `${search}&cursor=${encodeURIComponent(after)}` : search;
    apiFetch<Page<T>>(`${path}?${params}`)
      .then((page) => {
        if (cancelled) return;
        setLoaded((current) => ({
          key: requestKey,
          items:
            after && current.key.startsWith(`${base}|`)
              ? [...current.items, ...page.items]
              : page.items,
          cursor: page.nextCursor,
          error: null,
        }));
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setLoaded((current) => ({
          ...current,
          key: requestKey,
          error: errorMessage(caught, "Couldn't load the library."),
        }));
      });
    return () => {
      cancelled = true;
    };
    // requestKey captures every input that changes the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const current = loaded.key.startsWith(`${base}|`);
  // While reloading the same query, keep showing the previous items instead of flashing empty.
  const sameQuery = loaded.key.startsWith(query);
  return {
    items: sameQuery ? loaded.items : [],
    loading: loaded.key !== requestKey,
    error: current ? loaded.error : null,
    hasMore: current && loaded.cursor !== null,
    loadMore: () => {
      if (current && loaded.cursor) {
        const cursor = loaded.cursor;
        setPages({ base, cursors: [...extra, cursor] });
      }
    },
    reload: () => {
      setGeneration((value) => value + 1);
    },
  };
}

/** A value that follows `value` after it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [value, ms]);
  return settled;
}
