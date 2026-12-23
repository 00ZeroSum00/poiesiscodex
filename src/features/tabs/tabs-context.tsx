"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch } from "@/features/api/client.ts";
import { useCodex, type PanelItem } from "@/features/codex/codex-context.tsx";
import { useWide } from "@/features/codex/use-wide.ts";
import { OUTLINE_EVENT } from "@/features/tabs/events.ts";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import { useSavers } from "@/features/write/write-context.ts";
import {
  addTab,
  closedMessage,
  moveTab,
  neighbour,
  placeTab,
  readTabs,
  removeTab,
  sameTab,
  tabKey,
  TABS_MAX,
  type TabInfoDto,
  type TabItem,
  type TabKind,
  type TabPlace,
  type WorkingTab,
} from "@/shared/tabs.ts";

// Working tabs of a novel (UI-016, ADR-151). A tab is a way back to something: a scene in
// Write, a chat in the Workshop, a Codex entry or musing in the main area. Only what is in
// front is loaded. Before another is shown its place is remembered and its text is sent; the
// novel's savers (SaversContext) keep sending what the server hasn't confirmed.

/** A part of the app that can show one kind of item, while it is on screen. */
export interface TabView {
  /** Shows an item in place; false when it can't. Its place is read with `takePlace`. */
  show?: (item: TabItem, info: TabInfoDto | null) => boolean;
  /** Where the reader is in the item now; null while it isn't ready. */
  place: (item: TabItem) => TabPlace | null;
}

interface TabsValue {
  tabs: WorkingTab[];
  info: ReadonlyMap<string, TabInfoDto>;
  /** What is shown in the main area, whether or not it has a tab. */
  front: TabItem | null;
  /** What could get a tab: the page's item and the open entry or musing. */
  shown: TabItem[];
  has: (item: TabItem) => boolean;
  /** Gives an item a tab. False when there are too many. */
  keep: (item: TabItem) => boolean;
  open: (item: TabItem) => Promise<boolean>;
  /** Closes a tab; when it was in front the next one is shown, unless `stay`. */
  close: (item: TabItem, options?: { stay?: boolean }) => Promise<void>;
  closeAll: () => void;
  move: (item: TabItem, index: number) => void;
  setPage: (item: TabItem | null) => void;
  registerView: (kind: TabKind, view: TabView) => () => void;
  /** The place to return to when an item was opened from its tab (once). */
  takePlace: (item: TabItem) => TabPlace | null;
  /** The remembered place, however the item was opened. */
  placeOf: (item: TabItem) => TabPlace | null;
  /** Notes the place in what is in front (after a change that isn't scrolling). */
  remember: () => void;
  /** The view has arrived at its place: from now on moves are remembered. */
  settled: () => void;
  refresh: () => void;
  /** Messages typed in a chat and not sent, by conversation. */
  unsentMessages: Map<string, string>;
}

const TabsContext = createContext<TabsValue | null>(null);

export function useWorkingTabs(): TabsValue {
  const value = useContext(TabsContext);
  if (!value) throw new Error("useWorkingTabs must be used inside the project shell.");
  return value;
}

const itemOf = (panel: PanelItem): TabItem => ({
  kind: panel.kind === "entry" ? "entry" : "musing",
  id: panel.id,
});

const REMEMBER_MS = 400;
/** Titles are asked for this long after a change, and again this long after a failure. */
const LOOK_UP_MS = 150;
const RETRY_MS = 5000;

export function TabsProvider({ children }: { children: ReactNode }) {
  const codex = useCodex();
  const savers = useSavers();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const wide = useWide();
  const { layout } = useLayout();
  const { novelId, userId, panel, revision, openMain, revealPage, closePanel, onPanelOpen } = codex;
  const { flushItem, itemUnsaved } = savers;
  const storageKey = `poiesis.tabs:${userId}:${novelId}`;

  const [tabs, setTabs] = useState<WorkingTab[]>([]);
  const list = useRef<WorkingTab[]>([]);
  const [info, setInfo] = useState<ReadonlyMap<string, TabInfoDto>>(new Map());
  const [page, setPageState] = useState<TabItem | null>(null);
  const [tick, setTick] = useState(0);
  const views = useRef(new Map<TabKind, TabView>());
  const wanted = useRef<{ item: TabItem; place: TabPlace } | null>(null);
  /** True while a view is on its way to a remembered place, which must not be overwritten. */
  const settling = useRef(false);
  const [unsentMessages] = useState(() => new Map<string, string>());

  const commit = useCallback(
    (next: WorkingTab[]) => {
      if (next === list.current) return;
      list.current = next;
      setTabs(next);
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // Private windows may refuse storage: the tabs last until the page is left.
      }
    },
    [storageKey],
  );

  useEffect(() => {
    const read = () => {
      let stored: string | null = null;
      try {
        stored = window.localStorage.getItem(storageKey);
      } catch {
        // As above.
      }
      list.current = readTabs(stored);
      setTabs(list.current);
    };
    read();
    // Another window of this browser changed them.
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey) read();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }, [storageKey]);

  const covered = panel !== null && (panel.main === true || (wide && layout.panel.mode === "full"));
  const front = useMemo(() => (covered ? itemOf(panel) : page), [covered, panel, page]);
  const latestFront = useRef(front);
  const latestCovered = useRef(covered);
  useEffect(() => {
    latestFront.current = front;
    latestCovered.current = covered;
  }, [front, covered]);
  /** Closes an entry that hides the page, whichever way it was put there. */
  const uncover = useCallback(() => {
    if (latestCovered.current) closePanel();
  }, [closePanel]);
  const shown = useMemo(() => {
    const items = panel ? [itemOf(panel)] : [];
    return page && !covered ? [page, ...items] : items;
  }, [panel, page, covered]);

  // ---- Places -------------------------------------------------------------------------------

  const remember = useCallback(() => {
    const item = latestFront.current;
    if (!item || settling.current || !list.current.some((tab) => sameTab(tab, item))) return;
    const place = views.current.get(item.kind)?.place(item);
    if (place) commit(placeTab(list.current, item, place));
  }, [commit]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const later = () => {
      if (settling.current) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(remember, REMEMBER_MS);
    };
    document.addEventListener("scroll", later, { capture: true, passive: true });
    document.addEventListener("selectionchange", later);
    window.addEventListener("pagehide", remember);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("scroll", later, { capture: true });
      document.removeEventListener("selectionchange", later);
      window.removeEventListener("pagehide", remember);
    };
  }, [remember]);

  // Another entry or musing takes the main area: note the place before it is gone.
  useEffect(() => onPanelOpen(remember), [onPanelOpen, remember]);

  const placeOf = useCallback(
    (item: TabItem) => list.current.find((tab) => sameTab(tab, item))?.place ?? null,
    [],
  );
  const takePlace = useCallback((item: TabItem) => {
    const waiting = wanted.current;
    if (!waiting || !sameTab(waiting.item, item)) return null;
    wanted.current = null;
    return waiting.place;
  }, []);
  const settled = useCallback(() => {
    settling.current = false;
  }, []);

  // ---- Titles, and items that are gone --------------------------------------------------------

  const refresh = useCallback(() => {
    setTick((n) => n + 1);
  }, []);

  const lookUp = useCallback(
    async (items: TabItem[]) => {
      const found = await apiFetch<TabInfoDto[]>(
        `/novels/${novelId}/tabs?items=${encodeURIComponent(items.map(tabKey).join(","))}`,
      );
      setInfo(
        (known) => new Map([...known, ...found.map((item) => [tabKey(item), item] as const)]),
      );
      return found;
    },
    [novelId],
  );

  /** Closes the tabs of items that can't be opened any more, and says so. */
  const settle = useCallback(
    (found: TabInfoDto[]) => {
      for (const item of found) {
        if (!item.closed || !list.current.some((tab) => sameTab(tab, item))) continue;
        // Text that isn't saved yet stays in reach until it is.
        if (itemUnsaved(item)) continue;
        const wasFront = sameTab(latestFront.current, item);
        commit(removeTab(list.current, item));
        if (wasFront && item.kind !== "scene" && item.kind !== "chat") closePanel();
        toast.show({ title: closedMessage(item.kind, item.title, item.closed) });
      }
    },
    [closePanel, commit, itemUnsaved, toast],
  );

  const keys = tabs.map(tabKey).join(",");
  const checking = useRef<ReturnType<typeof setTimeout> | null>(null);
  const askedAt = useRef<number | null>(null);
  const latestCheck = useRef<() => void>(() => undefined);
  const check = useCallback(() => {
    checking.current = null;
    askedAt.current = null;
    latestCheck.current();
  }, []);
  useEffect(() => {
    latestCheck.current = () => {
      // Without an answer nothing is known to be gone: the tabs stay, and it is asked again.
      const again = () => {
        checking.current ??= setTimeout(check, RETRY_MS);
      };
      if (list.current.length > 0) lookUp(list.current).then(settle, again);
    };
  }, [check, lookUp, settle]);
  useEffect(() => {
    // Changes that follow each other share one question; they never put it off.
    if (!keys) return;
    if (checking.current) clearTimeout(checking.current);
    const since = Date.now() - (askedAt.current ?? Date.now());
    askedAt.current ??= Date.now();
    checking.current = setTimeout(check, Math.max(0, LOOK_UP_MS - since));
  }, [keys, revision, pathname, tick, check]);
  useEffect(
    () => () => {
      if (checking.current) clearTimeout(checking.current);
      checking.current = null;
    },
    [],
  );

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener(OUTLINE_EVENT, refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(OUTLINE_EVENT, refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // ---- Opening and closing ----------------------------------------------------------------------

  // An entry shown in the main area belongs to the page it covers: leaving the page closes it.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    revealPage();
  }, [pathname, revealPage]);

  const keep = useCallback(
    (item: TabItem) => {
      if (list.current.some((tab) => sameTab(tab, item))) return true;
      if (list.current.length >= TABS_MAX) {
        toast.show({
          title: `${String(TABS_MAX)} tabs are open`,
          description: "Close one to keep another.",
          tone: "danger",
        });
        return false;
      }
      commit(addTab(list.current, item, latestFront.current));
      return true;
    },
    [commit, toast],
  );

  const open = useCallback(
    async (item: TabItem): Promise<boolean> => {
      const before = latestFront.current;
      if (sameTab(before, item)) return true;
      remember();
      if (before) flushItem(before);

      const view = views.current.get(item.kind);
      const inPlace = item.kind === "scene" && view?.show !== undefined;
      let details = info.get(tabKey(item)) ?? null;
      // Ask first, so an unreachable server never replaces the page with a browser error, and
      // an item deleted elsewhere is noticed. Text still waiting here can always be opened.
      if (!inPlace && !itemUnsaved(item)) {
        try {
          details = (await lookUp([item]))[0] ?? null;
        } catch (error) {
          const offline = error instanceof ApiClientError && error.code === "network_error";
          toast.show({
            title: offline
              ? "The server can’t be reached, so this tab can’t open yet"
              : "This tab couldn’t be opened",
            description: "You are still where you were, and your text is kept.",
            tone: "danger",
          });
          return false;
        }
        if (details?.closed) {
          settle([details]);
          return false;
        }
      }

      const place = placeOf(item);
      wanted.current = place ? { item, place } : null;
      settling.current = place !== null;
      if (item.kind === "entry" || item.kind === "musing") {
        openMain({ kind: item.kind === "entry" ? "entry" : "snippet", id: item.id });
        return true;
      }
      if (views.current.get(item.kind)?.show?.(item, details)) {
        uncover();
        return true;
      }
      if (inPlace) {
        // Write has the outline, and the scene isn't in it.
        settling.current = false;
        refresh();
        return false;
      }
      uncover();
      const base = `/novels/${novelId}`;
      router.push(
        item.kind === "scene"
          ? `${base}/write?scene=${item.id}`
          : `${base}/workshop?chat=${item.id}${details?.archived ? "&archived=1" : ""}`,
      );
      return true;
    },
    [
      remember,
      flushItem,
      info,
      itemUnsaved,
      placeOf,
      openMain,
      uncover,
      refresh,
      novelId,
      router,
      lookUp,
      toast,
      settle,
    ],
  );

  const close = useCallback(
    async (item: TabItem, options: { stay?: boolean } = {}) => {
      flushItem(item);
      const next = neighbour(list.current, item);
      const wasFront = sameTab(latestFront.current, item);
      commit(removeTab(list.current, item));
      if (!wasFront || options.stay) return;
      const moved = next ? await open(next) : false;
      if (!moved && (item.kind === "entry" || item.kind === "musing")) uncover();
    },
    [commit, flushItem, open, uncover],
  );

  const closeAll = useCallback(() => {
    for (const tab of list.current) flushItem(tab);
    commit([]);
    revealPage();
  }, [commit, flushItem, revealPage]);

  const move = useCallback(
    (item: TabItem, index: number) => {
      commit(moveTab(list.current, item, index));
    },
    [commit],
  );

  const setPage = useCallback((item: TabItem | null) => {
    setPageState((current) => (sameTab(current, item) ? current : item));
  }, []);

  const registerView = useCallback((kind: TabKind, view: TabView) => {
    views.current.set(kind, view);
    return () => {
      if (views.current.get(kind) === view) views.current.delete(kind);
    };
  }, []);

  const has = useCallback((item: TabItem) => tabs.some((tab) => sameTab(tab, item)), [tabs]);

  const value = useMemo<TabsValue>(
    () => ({
      tabs,
      info,
      front,
      shown,
      has,
      keep,
      open,
      close,
      closeAll,
      move,
      setPage,
      registerView,
      takePlace,
      placeOf,
      remember,
      settled,
      refresh,
      unsentMessages,
    }),
    [
      tabs,
      info,
      front,
      shown,
      has,
      keep,
      open,
      close,
      closeAll,
      move,
      setPage,
      registerView,
      takePlace,
      placeOf,
      remember,
      settled,
      refresh,
      unsentMessages,
    ],
  );
  return <TabsContext.Provider value={value}>{children}</TabsContext.Provider>;
}
