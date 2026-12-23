"use client";

import type { Editor } from "@tiptap/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiClientError, apiFetch, conflictReason } from "@/features/api/client.ts";
import type { StructureStore } from "@/features/plan/use-structure.ts";
import { EntrySaver } from "@/features/codex/entry-saver.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";
import { memoryDraftStore, openDraftStore, type DraftStore } from "@/features/write/drafts.ts";
import { SceneSaver, type SaverState, type SendFailure } from "@/features/write/scene-saver.ts";
import type { SaveResultDto } from "@/shared/schemas/manuscript.ts";
import type { WriteLayout } from "@/shared/schemas/preferences.ts";
import type { TabItem } from "@/shared/tabs.ts";
import type { SaveState } from "@/shared/ui/save-state.ts";

// Shared state of the Write workspace, and the savers of the whole novel (ADR-151): one per
// scene, musing and Codex entry, kept while the novel is open. Scrolling a scene away, opening
// another tab or another workspace never drops unsaved text, and it keeps being sent. A
// BroadcastChannel tells other tabs of this browser when a scene was saved.

export interface WriteContextValue {
  novelId: string;
  language: string;
  readOnly: boolean;
  layout: WriteLayout;
  structure: StructureStore;
  clientId: string;
  drafts: DraftStore | null;
  saverFor: (sceneId: string) => SceneSaver;
  subscribe: (sceneId: string, listener: (state: SaverState) => void) => () => void;
  /** Another tab saved this scene (version given). */
  onRemoteSave: (sceneId: string, listener: (version: number) => void) => () => void;
  registerEditor: (sceneId: string, editor: Editor | null) => void;
  editorFor: (sceneId: string) => Editor | undefined;
  activeSceneId: string | null;
  setActive: (sceneId: string) => void;
  liveWords: Map<string, number>;
  reportWords: (sceneId: string, words: number) => void;
  /** Highlight colours in each open scene, in order (ADR-075 timeline markers). */
  reportHighlights: (sceneId: string, colors: (string | null)[]) => void;
  go: (fromSceneId: string, delta: 1 | -1) => void;
  flushAll: () => Promise<boolean>;
}

export const WriteContext = createContext<WriteContextValue | null>(null);

export function useWrite(): WriteContextValue {
  const value = useContext(WriteContext);
  if (!value) throw new Error("useWrite must be used inside the Write workspace.");
  return value;
}

export function classify(error: unknown): SendFailure {
  if (error instanceof ApiClientError) {
    if (error.code === "network_error" || error.status >= 500 || error.status === 429) {
      return { kind: "network" };
    }
    if (error.code === "version_conflict") {
      const details = error.details as { currentVersion?: unknown } | undefined;
      return {
        kind: "conflict",
        currentVersion: typeof details?.currentVersion === "number" ? details.currentVersion : 0,
      };
    }
    const reason = conflictReason(error);
    if (reason === "archived" || reason === "parent_archived") {
      return { kind: "readonly", message: error.message };
    }
    if (error.code === "unauthenticated") return { kind: "network" };
    return { kind: "rejected", message: error.message };
  }
  return { kind: "network" };
}

const RANK: Record<SaveState, number> = {
  conflict: 6,
  error: 5,
  offline: 4,
  saving: 3,
  dirty: 2,
  saved: 1,
  idle: 0,
};

export function toSaveState(state: SaverState): SaveState {
  return state.status === "readonly" ? "idle" : state.status;
}

interface Message {
  type: "saved";
  sceneId: string;
  version: number;
  clientId: string;
}

/** The key of a musing's saver and of its draft on this device. */
export const musingKey = (id: string) => `snippet:${id}`;

const contentPath = (key: string) =>
  key.startsWith("snippet:")
    ? `/snippets/${key.slice("snippet:".length)}/body`
    : `/scenes/${key}/content`;

export function useSaverRegistry(
  novelId: string,
  userId: string,
  onAggregate: (state: SaveState) => void,
  /** A musing or Codex entry was saved: lists read it again. */
  onItemSaved: () => void,
) {
  const clientId = useMemo(() => crypto.randomUUID(), []);
  const [drafts, setDrafts] = useState<DraftStore | null>(null);
  const draftsRef = useRef<DraftStore | null>(null);
  const savers = useRef(new Map<string, SceneSaver>());
  const entries = useRef(new Map<string, EntrySaver>());
  const listeners = useRef(new Map<string, Set<(state: SaverState) => void>>());
  const remote = useRef(new Map<string, Set<(version: number) => void>>());
  const channel = useRef<BroadcastChannel | null>(null);
  const aggregate = useRef(onAggregate);
  const itemSaved = useRef(onItemSaved);
  useEffect(() => {
    aggregate.current = onAggregate;
    itemSaved.current = onItemSaved;
  }, [onAggregate, onItemSaved]);

  useEffect(() => {
    let live = true;
    void openDraftStore(userId).then((store) => {
      if (!live) return;
      draftsRef.current = store;
      setDrafts(store);
    });
    return () => {
      live = false;
    };
  }, [userId]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(`poiesis-scenes:${userId}`);
    bc.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as Partial<Message> | null;
      if (
        data?.type !== "saved" ||
        typeof data.sceneId !== "string" ||
        typeof data.version !== "number" ||
        data.clientId === clientId
      ) {
        return;
      }
      for (const listener of remote.current.get(data.sceneId) ?? []) listener(data.version);
    };
    channel.current = bc;
    return () => {
      bc.close();
      channel.current = null;
    };
  }, [userId, clientId]);

  const publish = useCallback(() => {
    let worst: SaveState = "idle";
    // Musings and entries show their own state; here they count only when something is wrong.
    const add = (state: SaveState, own: boolean) => {
      if (own && RANK[state] < RANK.offline) return;
      if (RANK[state] > RANK[worst]) worst = state;
    };
    for (const [key, saver] of savers.current)
      add(toSaveState(saver.snapshot), key.startsWith("snippet:"));
    for (const saver of entries.current.values()) add(saver.snapshot.state, true);
    aggregate.current(worst);
  }, []);

  const saverFor = useCallback(
    (sceneId: string) => {
      let saver = savers.current.get(sceneId);
      if (!saver) {
        saver = new SceneSaver({
          sceneId,
          novelId,
          clientId,
          // The store opens asynchronously; until then drafts live in memory.
          drafts: {
            get persistent() {
              return draftsRef.current?.persistent ?? false;
            },
            get: (id) => (draftsRef.current ?? fallback).get(id),
            put: (draft) => (draftsRef.current ?? fallback).put(draft),
            delete: (id) => (draftsRef.current ?? fallback).delete(id),
            list: (id) => (draftsRef.current ?? fallback).list(id),
          },
          send: (body) => apiFetch<SaveResultDto>(contentPath(sceneId), { method: "PUT", body }),
          classify,
          onState: (state) => {
            for (const listener of listeners.current.get(sceneId) ?? []) listener(state);
            publish();
          },
          onSaved: (result) => {
            if (sceneId.startsWith("snippet:")) {
              itemSaved.current();
              return;
            }
            channel.current?.postMessage({
              type: "saved",
              sceneId,
              version: result.version,
              clientId,
            } satisfies Message);
          },
        });
        savers.current.set(sceneId, saver);
      }
      return saver;
    },
    [novelId, clientId, publish],
  );

  const entryFor = useCallback(
    (id: string) => {
      let saver = entries.current.get(id);
      if (!saver) {
        saver = new EntrySaver({
          id,
          novelId,
          clientId,
          drafts: {
            get: (key) => (draftsRef.current ?? fallback).get(key),
            put: (draft) => (draftsRef.current ?? fallback).put(draft),
            delete: (key) => (draftsRef.current ?? fallback).delete(key),
          },
          load: () => apiFetch<EntryDto>(`/codex/entries/${id}`),
          send: (body) => apiFetch<EntryDto>(`/codex/entries/${id}`, { method: "PATCH", body }),
          classify,
          onState: publish,
          onSaved: () => {
            itemSaved.current();
          },
        });
        entries.current.set(id, saver);
      }
      return saver;
    },
    [novelId, clientId, publish],
  );

  const subscribe = useCallback((sceneId: string, listener: (state: SaverState) => void) => {
    const set = listeners.current.get(sceneId) ?? new Set();
    set.add(listener);
    listeners.current.set(sceneId, set);
    return () => {
      set.delete(listener);
    };
  }, []);

  const onRemoteSave = useCallback((sceneId: string, listener: (version: number) => void) => {
    const set = remote.current.get(sceneId) ?? new Set();
    set.add(listener);
    remote.current.set(sceneId, set);
    return () => {
      set.delete(listener);
    };
  }, []);

  const flushAll = useCallback(async () => {
    await Promise.all([...savers.current.values()].map((saver) => saver.flush()));
    return [...savers.current.values()].every((saver) => !saver.hasUnsaved);
  }, []);

  const hasUnsaved = useCallback(
    () => [...savers.current.values(), ...entries.current.values()].some((s) => s.hasUnsaved),
    [],
  );

  const savedItem = (item: TabItem) =>
    item.kind === "scene"
      ? savers.current.get(item.id)
      : item.kind === "musing"
        ? savers.current.get(musingKey(item.id))
        : item.kind === "entry"
          ? entries.current.get(item.id)
          : undefined;
  /** Sends what one item still has waiting. */
  const flushItem = useCallback((item: TabItem) => {
    void savedItem(item)?.flush();
  }, []);
  const itemUnsaved = useCallback((item: TabItem) => savedItem(item)?.hasUnsaved ?? false, []);

  // Keep unsaved text when the page is closed: write drafts now and ask the browser to warn.
  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsaved()) return;
      for (const saver of [...savers.current.values(), ...entries.current.values()])
        void saver.writeDraft();
      event.preventDefault();
    };
    const onOnline = () => {
      for (const saver of savers.current.values()) {
        if (saver.snapshot.status === "offline") void saver.retryNow();
      }
      for (const saver of entries.current.values()) {
        if (saver.snapshot.state === "offline") void saver.retryNow();
      }
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") {
        for (const saver of [...savers.current.values(), ...entries.current.values()])
          void saver.writeDraft();
      }
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onHidden);
    const all = savers.current;
    const allEntries = entries.current;
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onHidden);
      for (const saver of [...all.values(), ...allEntries.values()]) {
        void saver.writeDraft();
        void saver.flush();
      }
    };
  }, [hasUnsaved]);

  return useMemo(
    () => ({
      clientId,
      drafts,
      saverFor,
      entryFor,
      subscribe,
      onRemoteSave,
      flushAll,
      flushItem,
      itemUnsaved,
    }),
    [
      clientId,
      drafts,
      saverFor,
      entryFor,
      subscribe,
      onRemoteSave,
      flushAll,
      flushItem,
      itemUnsaved,
    ],
  );
}

export type Savers = ReturnType<typeof useSaverRegistry>;

export const SaversContext = createContext<Savers | null>(null);

export function useSavers(): Savers {
  const value = useContext(SaversContext);
  if (!value) throw new Error("useSavers must be used inside the project shell.");
  return value;
}

const fallback = memoryDraftStore();
