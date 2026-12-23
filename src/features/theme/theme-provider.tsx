"use client";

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
import { ApiClientError, apiFetch } from "@/features/api/client.ts";
import {
  mergeLayout,
  readLayout,
  type Layout,
  type LayoutPatch,
  type Preferences,
  type Theme,
} from "@/shared/schemas/preferences.ts";
import type { SaveState } from "@/shared/ui/save-state.ts";
import { THEME_COLORS } from "@/shared/ui/theme-colors.ts";

// The signed-in user's preferences, persisted on the server (UI-002, UI-005). Theme and
// layout share one row and one version, so every write goes through a single queue: no
// two requests ever race with the same expected version. The server renders
// <html data-theme> from the stored theme, so there is no flash on reload.

interface PreferencesApi {
  theme: Theme;
  layout: Layout;
  saveState: SaveState;
  /** Returns a message when the change could not be saved. */
  setTheme: (theme: Theme) => Promise<string | null>;
  /** Applies at once; saved after a short pause so dragging or clicking makes one request. */
  updateLayout: (patch: LayoutPatch) => void;
}

const PreferencesContext = createContext<PreferencesApi | null>(null);

function usePreferences(): PreferencesApi {
  const api = useContext(PreferencesContext);
  if (!api) throw new Error("Preferences hooks must be used inside <ThemeProvider>.");
  return api;
}

export function useTheme(): Pick<PreferencesApi, "theme" | "saveState" | "setTheme"> {
  return usePreferences();
}

export function useLayout(): Pick<PreferencesApi, "layout" | "updateLayout" | "saveState"> {
  return usePreferences();
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  const night =
    theme === "dark" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  for (const meta of document.querySelectorAll('meta[name="theme-color"]'))
    meta.setAttribute("content", night ? THEME_COLORS.dark : THEME_COLORS.light);
}

const LAYOUT_DEBOUNCE_MS = 400;

function mergePatch(a: LayoutPatch, b: LayoutPatch): LayoutPatch {
  // Nested groups merge field by field, so two quick changes in one group both survive.
  const library = a.library || b.library ? { library: { ...a.library, ...b.library } } : {};
  const plan = a.plan || b.plan ? { plan: { ...a.plan, ...b.plan } } : {};
  const write = a.write || b.write ? { write: { ...a.write, ...b.write } } : {};
  const panel = a.panel || b.panel ? { panel: { ...a.panel, ...b.panel } } : {};
  return { ...a, ...b, ...library, ...plan, ...write, ...panel };
}

function failureState(error: unknown): SaveState {
  return error instanceof ApiClientError && error.code === "network_error" ? "offline" : "error";
}

export function ThemeProvider({
  initial,
  children,
}: {
  initial: Preferences | null;
  children: ReactNode;
}) {
  const [prefs, setPrefs] = useState<Preferences | null>(initial);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const prefsRef = useRef(prefs);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pendingLayout = useRef<LayoutPatch | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const commit = useCallback((next: Preferences | null) => {
    prefsRef.current = next;
    setPrefs(next);
  }, []);

  /** Runs `task` after every earlier write has finished. */
  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(task, task);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  const send = useCallback(async (body: { theme?: Theme; layout?: LayoutPatch }) => {
    const current = prefsRef.current;
    if (!current) throw new Error("Not signed in.");
    return apiFetch<Preferences>("/me/preferences", {
      method: "PATCH",
      body: { expectedVersion: current.version, ...body },
      // A theme or layout change is saved even if the page is reloaded or left right away.
      keepalive: true,
    });
  }, []);

  /** Server copy, with any local layout changes that are still waiting to be sent. */
  const adopt = useCallback(
    (saved: Preferences) => {
      const waiting = pendingLayout.current;
      commit(waiting ? { ...saved, layout: mergeLayout(saved.layout, waiting) } : saved);
    },
    [commit],
  );

  const setTheme = useCallback(
    (theme: Theme): Promise<string | null> => {
      const before = prefsRef.current;
      applyTheme(theme);
      if (!before) return Promise.resolve(null);
      commit({ ...before, theme });
      setSaveState("saving");
      return enqueue(async () => {
        try {
          const saved = await send({ theme });
          adopt(saved);
          applyTheme(saved.theme);
          setSaveState("saved");
          return null;
        } catch (error) {
          if (error instanceof ApiClientError && error.code === "version_conflict") {
            // Another tab or device changed preferences: adopt the server's copy.
            const latest = await apiFetch<Preferences>("/me/preferences").catch(() => before);
            adopt(latest);
            applyTheme(latest.theme);
            setSaveState("conflict");
            return "Your preferences were changed in another tab. The latest version is shown.";
          }
          commit({ ...(prefsRef.current ?? before), theme: before.theme });
          applyTheme(before.theme);
          setSaveState(failureState(error));
          return error instanceof Error ? error.message : "Couldn't save your theme.";
        }
      });
    },
    [adopt, commit, enqueue, send],
  );

  const flushLayout = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const patch = pendingLayout.current;
    if (!patch || !prefsRef.current) return;
    pendingLayout.current = null;
    setSaveState("saving");
    void enqueue(async () => {
      try {
        adopt(await send({ layout: patch }));
        setSaveState("saved");
      } catch (error) {
        if (error instanceof ApiClientError && error.code === "version_conflict") {
          // Layout is low-stakes: re-apply this change on top of the latest copy, once.
          try {
            prefsRef.current = await apiFetch<Preferences>("/me/preferences");
            adopt(await send({ layout: patch }));
            setSaveState("saved");
            return;
          } catch (retryError) {
            setSaveState(failureState(retryError));
            return;
          }
        }
        setSaveState(failureState(error));
      }
    });
  }, [adopt, enqueue, send]);

  const updateLayout = useCallback(
    (patch: LayoutPatch) => {
      const current = prefsRef.current;
      if (!current) return;
      commit({ ...current, layout: mergeLayout(current.layout, patch) });
      pendingLayout.current = mergePatch(pendingLayout.current ?? {}, patch);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flushLayout, LAYOUT_DEBOUNCE_MS);
    },
    [commit, flushLayout],
  );

  // Send a waiting layout change when the page is hidden or the provider unmounts.
  useEffect(() => {
    window.addEventListener("pagehide", flushLayout);
    return () => {
      window.removeEventListener("pagehide", flushLayout);
      flushLayout();
    };
  }, [flushLayout]);

  const api = useMemo<PreferencesApi>(
    () => ({
      theme: prefs?.theme ?? "dark",
      layout: prefs?.layout ?? readLayout({}),
      saveState,
      setTheme,
      updateLayout,
    }),
    [prefs, saveState, setTheme, updateLayout],
  );
  return <PreferencesContext.Provider value={api}>{children}</PreferencesContext.Provider>;
}
