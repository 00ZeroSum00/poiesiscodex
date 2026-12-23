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
import { useRouter } from "next/navigation";
import { apiFetch } from "@/features/api/client.ts";
import type { MatchRule } from "@/shared/codex/mentions.ts";
import type { CodexType } from "@/shared/schemas/codex.ts";
import type { LabelColor } from "@/shared/schemas/structure.ts";

// Shared Codex state for a novel's pages (CDX-001…016, SNP-001, ADR-066): which entry or
// snippet the panel shows, a change counter lists listen to, and the match rules the
// manuscript editor uses to highlight mentions. Jumping to a mention is handed to the Write
// workspace when it is open, otherwise it navigates there.

export type PanelItem =
  /** `tab`: the section to open on (e.g. "mentions" from the graph); `ask` counts the asks. */
  ({ kind: "entry"; id: string; tab?: string; ask?: number } | { kind: "snippet"; id: string }) & {
    /** Shown in the main area instead of beside the page (from its working tab, ADR-151). */
    main?: boolean;
  };

export interface EditorRules {
  rules: MatchRule[];
  entries: Record<string, { name: string; type: CodexType; color: LabelColor | null }>;
}

export interface MentionTarget {
  sceneId: string;
  entryId: string;
  /** Which occurrence of the entry in that scene (0-based). */
  occurrence: number;
}

interface CodexContextValue {
  novelId: string;
  userId: string;
  readOnly: boolean;
  inSeries: boolean;
  /** The novel's series, when it is in one. */
  series: { id: string; title: string } | null;
  panel: PanelItem | null;
  openEntry: (id: string, tab?: string) => void;
  openSnippet: (id: string) => void;
  closePanel: () => void;
  /** Shows an entry or musing in the main area, over the page. */
  openMain: (item: { kind: "entry" | "snippet"; id: string }) => void;
  /** Puts what is in the main area back beside the page. */
  leaveMain: () => void;
  /** Closes what covers the page in the main area; a panel beside the page stays. */
  revealPage: () => void;
  /** Bumped after any Codex or snippet change, so lists reload. */
  revision: number;
  changed: () => void;
  rules: EditorRules | null;
  jumpToMention: (target: MentionTarget) => void;
  /** The Write workspace registers itself to handle jumps in place. */
  registerJump: (handler: ((target: MentionTarget) => void) | null) => void;
  /** Called whenever an entry or snippet opens (the narrow-screen resources drawer closes). */
  onPanelOpen: (listener: () => void) => () => void;
}

const CodexContext = createContext<CodexContextValue | null>(null);

export function useCodex(): CodexContextValue {
  const value = useContext(CodexContext);
  if (!value) throw new Error("useCodex must be used inside the project shell.");
  return value;
}

/** For components that may render outside a project (they then do nothing). */
export function useOptionalCodex(): CodexContextValue | null {
  return useContext(CodexContext);
}

export function CodexProvider({
  novelId,
  userId,
  readOnly,
  inSeries,
  series = null,
  children,
}: {
  novelId: string;
  userId: string;
  readOnly: boolean;
  inSeries: boolean;
  series?: { id: string; title: string } | null;
  children: ReactNode;
}) {
  const [panel, setPanel] = useState<PanelItem | null>(null);
  const [revision, setRevision] = useState(0);
  const [rules, setRules] = useState<EditorRules | null>(null);
  const jumpHandler = useRef<((target: MentionTarget) => void) | null>(null);
  const openListeners = useRef(new Set<() => void>());
  const router = useRouter();

  useEffect(() => {
    let live = true;
    // Rules change with entries; a short delay batches a burst of edits.
    const timer = setTimeout(() => {
      apiFetch<EditorRules>(`/novels/${novelId}/codex/rules`)
        .then((next) => {
          if (live) setRules(next);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [novelId, revision]);

  const changed = useCallback(() => {
    setRevision((value) => value + 1);
  }, []);

  // ?openEntry= / ?openMusing= (from search in another novel or the library) open the panel.
  // ?openSnippet= is the name before 1.1.0 (ADR-136) and still works.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const entryId = params.get("openEntry");
    const snippetId = params.get("openMusing") ?? params.get("openSnippet");
    if (!entryId && !snippetId) return;
    params.delete("openEntry");
    params.delete("openMusing");
    params.delete("openSnippet");
    const rest = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
    // Settling the panel from the address once, on arrival.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPanel(entryId ? { kind: "entry", id: entryId } : { kind: "snippet", id: snippetId ?? "" });
  }, []);

  const jumpToMention = useCallback(
    (target: MentionTarget) => {
      if (jumpHandler.current) {
        // On a narrow screen the panel is a drawer over the page: close it to show the text.
        const narrow = !window.matchMedia("(min-width: 1024px)").matches;
        setPanel((current) => (narrow || current?.main ? null : current));
        jumpHandler.current(target);
        return;
      }
      const params = new URLSearchParams({
        scene: target.sceneId,
        entry: target.entryId,
        occurrence: String(target.occurrence),
      });
      router.push(`/novels/${novelId}/write?${params.toString()}`);
    },
    [novelId, router],
  );

  const closePanel = useCallback(() => {
    setPanel(null);
  }, []);
  const openMain = useCallback((item: { kind: "entry" | "snippet"; id: string }) => {
    setPanel({ ...item, main: true });
    for (const listener of openListeners.current) listener();
  }, []);
  const leaveMain = useCallback(() => {
    setPanel((current) => (current?.main ? { ...current, main: false } : current));
  }, []);
  const revealPage = useCallback(() => {
    setPanel((current) => (current?.main ? null : current));
  }, []);

  const value = useMemo<CodexContextValue>(
    () => ({
      novelId,
      userId,
      readOnly,
      inSeries,
      series,
      panel,
      openEntry: (id, tab) => {
        // What fills the main area is replaced there: a link in an entry stays in view.
        setPanel((current) => ({
          kind: "entry",
          id,
          ...(tab ? { tab, ask: (current?.kind === "entry" ? (current.ask ?? 0) : 0) + 1 } : {}),
          ...(current?.main ? { main: true } : {}),
        }));
        for (const listener of openListeners.current) listener();
      },
      openSnippet: (id) => {
        setPanel((current) => ({ kind: "snippet", id, ...(current?.main ? { main: true } : {}) }));
        for (const listener of openListeners.current) listener();
      },
      closePanel,
      openMain,
      leaveMain,
      revealPage,
      revision,
      changed,
      rules,
      jumpToMention,
      registerJump: (handler) => {
        jumpHandler.current = handler;
      },
      onPanelOpen: (listener) => {
        openListeners.current.add(listener);
        return () => {
          openListeners.current.delete(listener);
        };
      },
    }),
    [
      novelId,
      userId,
      readOnly,
      inSeries,
      series,
      panel,
      closePanel,
      openMain,
      leaveMain,
      revealPage,
      revision,
      changed,
      rules,
      jumpToMention,
    ],
  );
  return <CodexContext.Provider value={value}>{children}</CodexContext.Provider>;
}
