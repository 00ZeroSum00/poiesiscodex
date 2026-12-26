"use client";

import "@fontsource-variable/source-serif-4/index.css";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "@fontsource/opendyslexic/400.css";
import "@fontsource/opendyslexic/400-italic.css";
import "@fontsource/opendyslexic/700.css";
import type { Editor } from "@tiptap/core";
import {
  Download,
  Expand,
  History,
  Keyboard,
  ListTree,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Shrink,
  Sparkles,
  Type,
} from "lucide-react";
import { Popover } from "radix-ui";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/components/ui/cn.ts";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { type MentionTarget, useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { findMention } from "@/features/codex/mention-highlights.ts";
import { FIND_EVENT, type FindDetail } from "@/features/search/search-dialog.tsx";
import { keepPlace } from "@/features/tabs/keep-place.ts";
import { returnToCursor } from "@/features/tabs/return-to-cursor.ts";
import { placeInText, scrollToPlace } from "@/features/tabs/text-place.ts";
import { KeepTabButton } from "@/features/tabs/tab-row.tsx";
import { useWorkingTabs } from "@/features/tabs/tabs-context.tsx";
import type { TabPlace } from "@/shared/tabs.ts";
import { findText } from "@/features/write/find-text.ts";
import { WriteTimeline } from "@/features/write/write-timeline.tsx";
import { SceneDetailHistory } from "@/features/write/scene-detail-history.tsx";
import { SceneLinksFields } from "@/features/codex/scene-links.tsx";
import { LinkedImages } from "@/features/assets/linked-images.tsx";
import { LinkedResearch } from "@/features/research/linked-research.tsx";
import { LinkedMapFeatures } from "@/features/atlas/linked-map-features.tsx";
import { LinkedEvents } from "@/features/chronology/linked-events.tsx";
import { allScenes, chapterName, numbering, sceneName } from "@/features/plan/structure-ops.ts";
import { type Outcome, useStructure } from "@/features/plan/use-structure.ts";
import { useReportSaveState } from "@/features/project/project-shell.tsx";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import { ShortcutList } from "@/features/write/editor-extensions.tsx";
import { SceneEditor } from "@/features/write/scene-editor.tsx";
import { useSavers, WriteContext, type WriteContextValue } from "@/features/write/write-context.ts";
import {
  PAGE_WORDS_MAX,
  PAGE_WORDS_MIN,
  READ_SPEED_MAX,
  READ_SPEED_MIN,
  WRITE_SIZE_MAX,
  WRITE_SIZE_MIN,
  type WriteLayout,
  type WriteScope,
} from "@/shared/schemas/preferences.ts";
import {
  SCENE_STATUS_LABEL,
  SCENE_STATUSES,
  type ActDto,
  type ChapterDto,
  type LabelDto,
  type SceneDetailField,
  type SceneDto,
  type StructureDto,
} from "@/shared/schemas/structure.ts";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { AiDraftDialog } from "@/features/write/ai-draft-dialog.tsx";
import type { NovelDto } from "@/shared/schemas/library.ts";
import { PdfExportStatus, PdfPageFields, usePdfExport } from "@/features/write/pdf-export.tsx";
import { paperFor, type PdfLayout, type PdfPaper } from "@/shared/schemas/pdf-page.ts";
import {
  EXPORT_FORMAT_CHOICES,
  hasLayoutChoices,
  type ManuscriptExportFormat,
} from "@/shared/schemas/export.ts";
import {
  PROJECT_DATA_LABEL,
  PROJECT_DATA_PARTS,
  type ProjectDataPart,
} from "@/shared/schemas/project-data.ts";
import { readingStats } from "@/shared/text/word-count.ts";

// The Write workspace (MAN-001…027 in scope for Phase 4, ADR-055): the manuscript as a
// continuous column of scenes (one scene, a chapter, an act or the whole novel), with a
// navigator, a details panel, display settings, focus mode and export. Scene editors are
// mounted only when they come near the screen, so long chapters stay responsive.

// DESIGN §3: Literata by default; the others are options.
const FONT: Record<WriteLayout["font"], string> = {
  literata: "var(--font-manuscript)",
  "source-serif": "'Source Serif 4 Variable', Georgia, 'Times New Roman', serif",
  "system-serif": "ui-serif, Georgia, 'Times New Roman', serif",
  sans: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  dyslexic: "'OpenDyslexic', var(--font-sans, system-ui, sans-serif)",
};
// DESIGN §3: 560–900 px, default about 700 px.
const WIDTH: Record<WriteLayout["width"], string> = {
  narrow: "35rem",
  medium: "44rem",
  wide: "56rem",
};
const LEADING: Record<WriteLayout["spacing"], string> = {
  compact: "1.45",
  normal: "1.7",
  relaxed: "2",
};
const SCOPE_LABEL: Record<WriteScope, string> = {
  scene: "Scene",
  chapter: "Chapter",
  act: "Act",
  novel: "Whole novel",
};

interface Anchor {
  chapterId: string | null;
  sceneId: string | null;
}

export interface WriteWorkspaceProps {
  novelId: string;
  language: string;
  readOnly: boolean;
}

export function WriteWorkspace(props: WriteWorkspaceProps) {
  const reportUp = useReportSaveState();
  useEffect(
    () => () => {
      reportUp("idle");
    },
    [reportUp],
  );
  return <WriteInner {...props} />;
}

function plural(n: number, one: string, many: string) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

function WriteInner({ novelId, language, readOnly }: WriteWorkspaceProps) {
  const store = useStructure(novelId);
  const structure = store.structure;
  const toast = useToast();
  const { layout, updateLayout } = useLayout();
  const write = layout.write;
  const registry = useSavers();
  const [anchor, setAnchor] = useState<Anchor>({ chapterId: null, sceneId: null });
  const [activeSceneId, setActiveSceneId] = useState<string | null>(null);
  const [liveWords, setLiveWords] = useState(() => new Map<string, number>());
  const [focusMode, setFocusMode] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [panelDialog, setPanelDialog] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const editors = useRef(new Map<string, Editor>());
  const pendingFocus = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const stopKeeping = useRef<(() => void) | null>(null);
  const anchorKey = `poiesis.write.anchor:${novelId}`;

  // Where to start: ?scene= in the address, else where the author last was, else the start.
  useEffect(() => {
    if (!structure || anchor.chapterId !== null) return;
    const scenes = allScenes(structure);
    let sceneId: string | null = new URLSearchParams(window.location.search).get("scene");
    if (!sceneId) {
      try {
        sceneId = window.localStorage.getItem(anchorKey);
      } catch {
        sceneId = null;
      }
    }
    const found = scenes.find((scene) => scene.id === sceneId) ?? scenes[0];
    const firstChapter = structure.acts.flatMap((act) => act.chapters)[0];
    const next = found
      ? { chapterId: found.chapterId, sceneId: found.id }
      : { chapterId: firstChapter?.id ?? null, sceneId: null };
    if (next.chapterId !== null) {
      // Settling the starting point once the outline has arrived.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAnchor(next);
    }
  }, [structure, anchor.chapterId, anchorKey]);

  useEffect(() => {
    if (!anchor.sceneId) return;
    try {
      window.localStorage.setItem(anchorKey, anchor.sceneId);
    } catch {
      // Not remembered; harmless.
    }
  }, [anchor.sceneId, anchorKey]);

  const numbers = useMemo(() => (structure ? numbering(structure) : null), [structure]);
  const words = useCallback(
    (scene: SceneDto) => liveWords.get(scene.id) ?? scene.wordCount,
    [liveWords],
  );

  const visible = useMemo(
    () => visibleActs(structure, anchor, write.scope),
    [structure, anchor, write.scope],
  );
  const visibleScenes = useMemo(
    () => visible.flatMap((act) => act.chapters.flatMap((chapter) => chapter.scenes)),
    [visible],
  );

  const scrollToScene = useCallback((sceneId: string, focus: boolean) => {
    const element = document.getElementById(`scene-${sceneId}`);
    element?.scrollIntoView({ block: "start" });
    // Scenes around it change height while they load. The browser then holds whichever scene is
    // at the top of the view, which isn't always this one, so its start would leave the view.
    stopKeeping.current?.();
    stopKeeping.current = keepPlace({
      scroller: () => scroller.current,
      target: () => {
        const box = scroller.current;
        const scene = document.getElementById(`scene-${sceneId}`);
        if (!box || !scene) return null;
        const margin = Number.parseFloat(getComputedStyle(scene).scrollMarginTop) || 0;
        const down = scene.getBoundingClientRect().top - box.getBoundingClientRect().top;
        return box.scrollTop + down - margin;
      },
      loading: () => Boolean(scroller.current?.querySelector("[data-scene-loading]")),
    });
    if (!focus) return;
    const editor = editors.current.get(sceneId);
    if (editor) editor.commands.focus("start");
    else pendingFocus.current = sceneId;
  }, []);

  const codex = useOptionalCodex();
  const revealPage = codex?.revealPage;
  const goToScene = useCallback(
    (scene: SceneDto, focus = true) => {
      revealPage?.();
      setAnchor({ chapterId: scene.chapterId, sceneId: scene.id });
      setActiveSceneId(scene.id);
      setNavOpen(false);
      // Wait for the column to show the scene before scrolling to it.
      setTimeout(() => {
        scrollToScene(scene.id, focus);
      }, 30);
    },
    [scrollToScene, revealPage],
  );

  // Stable for the workspace's life: editors keep the function they were created with.
  const latest = useRef({ structure, goToScene });
  useEffect(() => {
    latest.current = { structure, goToScene };
  }, [structure, goToScene]);
  const go = useCallback((fromSceneId: string, delta: 1 | -1) => {
    const current = latest.current.structure;
    if (!current) return;
    const scenes = allScenes(current);
    const index = scenes.findIndex((scene) => scene.id === fromSceneId);
    const target = scenes[index + delta];
    if (target) latest.current.goToScene(target);
  }, []);

  // Jump to the n-th mention of an entry (from the Codex panel or a ?scene=&entry= link).
  // With a Codex entry pinned or split beside the page, side columns give way earlier so the
  // manuscript keeps a readable width (UI-007): details and contents move behind buttons.
  const crowded =
    (codex?.panel ?? null) !== null &&
    (layout.panel.mode === "pinned" || layout.panel.mode === "split");
  const revealMention = useCallback((target: MentionTarget) => {
    let attempts = 0;
    // The scene may still be opening, or the rules still loading: try for a few seconds.
    const timer = setInterval(() => {
      attempts += 1;
      const editor = editors.current.get(target.sceneId);
      const rules = editor?.storage.codexMentions.rules ?? null;
      if (!editor || editor.isDestroyed || !rules) {
        if (attempts >= 30) clearInterval(timer);
        return;
      }
      clearInterval(timer);
      const found = findMention(editor.state.doc, rules, target.entryId, target.occurrence);
      if (!found) {
        editor.commands.focus("start");
        return;
      }
      stopKeeping.current?.();
      editor.chain().focus().setTextSelection(found).scrollIntoView().run();
      const at = editor.view.domAtPos(found.from + 1).node;
      const mark = (at instanceof HTMLElement ? at : at.parentElement)?.closest(".codex-mention");
      if (mark) {
        mark.classList.add("codex-mention-flash");
        setTimeout(() => {
          mark.classList.remove("codex-mention-flash");
        }, 1600);
      }
    }, 100);
  }, []);
  const jumpTo = useCallback(
    (target: MentionTarget) => {
      const scene = latest.current.structure
        ? allScenes(latest.current.structure).find((item) => item.id === target.sceneId)
        : undefined;
      if (!scene) {
        toast.show({ title: "That scene isn't in the manuscript any more.", tone: "danger" });
        return;
      }
      latest.current.goToScene(scene, false);
      revealMention(target);
    },
    [revealMention, toast],
  );
  const registerJump = codex?.registerJump;
  useEffect(() => {
    if (!registerJump) return;
    registerJump(jumpTo);
    return () => {
      registerJump(null);
    };
  }, [registerJump, jumpTo]);
  // Show the first occurrence of searched text in a scene (search results, ADR-073).
  const revealText = useCallback(
    (sceneId: string, text: string) => {
      const scene = latest.current.structure
        ? allScenes(latest.current.structure).find((item) => item.id === sceneId)
        : undefined;
      if (!scene) {
        toast.show({ title: "That scene isn't in the manuscript any more.", tone: "danger" });
        return;
      }
      latest.current.goToScene(scene, false);
      let attempts = 0;
      const timer = setInterval(() => {
        attempts += 1;
        const editor = editors.current.get(sceneId);
        if (!editor || editor.isDestroyed) {
          if (attempts >= 30) clearInterval(timer);
          return;
        }
        clearInterval(timer);
        const found = findText(editor.state.doc, text);
        stopKeeping.current?.();
        if (found) editor.chain().focus().setTextSelection(found).scrollIntoView().run();
        else editor.commands.focus("start");
      }, 100);
    },
    [toast],
  );
  useEffect(() => {
    const onFind = (event: Event) => {
      const detail = (event as CustomEvent<FindDetail>).detail;
      revealText(detail.sceneId, detail.text);
    };
    window.addEventListener(FIND_EVENT, onFind);
    return () => {
      window.removeEventListener(FIND_EVENT, onFind);
    };
  }, [revealText]);

  // Working tabs (ADR-151): this workspace shows scenes, and remembers the place in them.
  const { registerView, takePlace, placeOf, settled, setPage } = useWorkingTabs();
  const returnTo = useCallback(
    (sceneId: string, place: TabPlace) => {
      stopKeeping.current?.();
      stopKeeping.current = keepPlace({
        scroller: () => scroller.current,
        target: () => {
          const box = scroller.current;
          const editor = editors.current.get(sceneId);
          return box && editor ? scrollToPlace(editor.view.dom, box, place) : null;
        },
        onThere: () => {
          const editor = editors.current.get(sceneId);
          if (editor) returnToCursor(editor, place.pos);
        },
        onDone: settled,
      });
    },
    [settled],
  );
  useEffect(
    () => () => {
      stopKeeping.current?.();
    },
    [],
  );
  const outlined = structure !== null;
  useEffect(() => {
    if (!outlined) return;
    return registerView("scene", {
      show: (item) => {
        const current = latest.current.structure;
        const scene = current && allScenes(current).find((entry) => entry.id === item.id);
        if (!scene) return false;
        const place = takePlace(item);
        if (!place) {
          latest.current.goToScene(scene);
          return true;
        }
        setAnchor({ chapterId: scene.chapterId, sceneId: scene.id });
        setActiveSceneId(scene.id);
        setNavOpen(false);
        returnTo(scene.id, place);
        return true;
      },
      place: (item) => {
        const box = scroller.current;
        const editor = editors.current.get(item.id);
        if (!box || box.clientHeight === 0 || !editor) return null;
        return {
          ...placeInText(editor.view.dom, box),
          pos: editor.state.selection.head,
        };
      },
    });
  }, [outlined, registerView, takePlace, returnTo]);
  // Arriving from a tab, or coming back to the scene written last: to the place in it.
  const arrived = useRef(false);
  useEffect(() => {
    const sceneId = anchor.sceneId;
    if (arrived.current || !sceneId) return;
    arrived.current = true;
    const params = new URLSearchParams(window.location.search);
    const linked = params.get("scene");
    const taken = takePlace({ kind: "scene", id: sceneId });
    const place = taken ?? (linked ? null : placeOf({ kind: "scene", id: sceneId }));
    if (taken) window.history.replaceState(null, "", window.location.pathname);
    // Shown from the first moment, before the author clicks into a scene.

    setActiveSceneId((current) => current ?? sceneId);
    if (place) returnTo(sceneId, place);
  }, [anchor.sceneId, takePlace, placeOf, returnTo]);
  const pageScene = activeSceneId ?? anchor.sceneId;
  const onPage = structure !== null && allScenes(structure).some((scene) => scene.id === pageScene);
  useEffect(() => {
    setPage(onPage && pageScene ? { kind: "scene", id: pageScene } : null);
  }, [setPage, onPage, pageScene]);
  useEffect(
    () => () => {
      setPage(null);
    },
    [setPage],
  );

  const linkHandled = useRef(false);
  useEffect(() => {
    if (!structure || linkHandled.current) return;
    linkHandled.current = true;
    const params = new URLSearchParams(window.location.search);
    const sceneId = params.get("scene");
    const entryId = params.get("entry");
    const find = params.get("find");
    if (sceneId && find) {
      window.history.replaceState(null, "", window.location.pathname);
      revealText(sceneId, find);
      return;
    }
    if (!sceneId || !entryId) return;
    const occurrence = Math.max(0, Number.parseInt(params.get("occurrence") ?? "0", 10) || 0);
    window.history.replaceState(null, "", window.location.pathname);
    jumpTo({ sceneId, entryId, occurrence });
  }, [structure, jumpTo, revealText]);

  const registerEditor = useCallback((sceneId: string, editor: Editor | null) => {
    if (editor) {
      editors.current.set(sceneId, editor);
      if (pendingFocus.current === sceneId) {
        pendingFocus.current = null;
        editor.commands.focus("start");
      }
    } else {
      editors.current.delete(sceneId);
    }
  }, []);

  const [liveHighlights, setLiveHighlights] = useState(() => new Map<string, (string | null)[]>());
  const reportHighlights = useCallback((sceneId: string, colors: (string | null)[]) => {
    setLiveHighlights((current) => {
      const before = current.get(sceneId);
      if (before && before.length === colors.length && before.every((c, i) => c === colors[i]))
        return current;
      const next = new Map(current);
      next.set(sceneId, colors);
      return next;
    });
  }, []);

  const reportWords = useCallback((sceneId: string, count: number) => {
    setLiveWords((current) => {
      if (current.get(sceneId) === count) return current;
      const next = new Map(current);
      next.set(sceneId, count);
      return next;
    });
  }, []);

  const ctx = useMemo<WriteContextValue>(
    () => ({
      novelId,
      language,
      readOnly,
      layout: write,
      structure: store,
      clientId: registry.clientId,
      drafts: registry.drafts,
      saverFor: registry.saverFor,
      subscribe: registry.subscribe,
      onRemoteSave: registry.onRemoteSave,
      flushAll: registry.flushAll,
      registerEditor,
      editorFor: (sceneId) => editors.current.get(sceneId),
      activeSceneId,
      setActive: setActiveSceneId,
      liveWords,
      reportWords,
      reportHighlights,
      go,
    }),
    [
      novelId,
      language,
      readOnly,
      write,
      store,
      registry,
      activeSceneId,
      liveWords,
      go,
      registerEditor,
      reportWords,
      reportHighlights,
    ],
  );

  // Focus mode: Escape leaves it.
  useEffect(() => {
    if (!focusMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        // Escape first closes whatever is open on top (the "/" menu, a dialog or popover).
        !document.querySelector("[role=listbox][aria-label='Insert block'], [role=dialog]")
      ) {
        setFocusMode(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [focusMode]);

  if (store.loadError) {
    return (
      <p role="alert" className="p-6 text-danger">
        {store.loadError}
      </p>
    );
  }
  if (!structure || !numbers) {
    return <p className="p-6 text-ink-muted">Loading the manuscript…</p>;
  }

  const activeScene =
    allScenes(structure).find((scene) => scene.id === (activeSceneId ?? anchor.sceneId)) ?? null;
  const activeChapter = activeScene
    ? (structure.acts
        .flatMap((act) => act.chapters)
        .find((chapter) => chapter.id === activeScene.chapterId) ?? null)
    : null;
  const novelWords = allScenes(structure).reduce((sum, scene) => sum + words(scene), 0);
  const empty = structure.acts.every((act) => act.chapters.length === 0);

  const startWriting = async () => {
    const actId = structure.acts[0]?.id ?? (await store.createAct());
    if (!actId) return;
    const chapterId = await store.createChapter(actId);
    if (!chapterId) return;
    const sceneId = await store.createScene(chapterId);
    if (sceneId) {
      setAnchor({ chapterId, sceneId });
      pendingFocus.current = sceneId;
    }
  };

  const addScene = async (chapter: ChapterDto) => {
    const last = chapter.scenes.at(-1);
    const id = await store.createScene(chapter.id, last?.id ?? null);
    if (id) {
      setAnchor({ chapterId: chapter.id, sceneId: id });
      pendingFocus.current = id;
      setTimeout(() => {
        scrollToScene(id, true);
      }, 60);
    }
  };

  const navigator = (
    <ManuscriptNavigator
      structure={structure}
      numbers={numbers}
      anchor={anchor}
      words={words}
      onChapter={(chapter) => {
        const first = chapter.scenes[0];
        if (first) goToScene(first, false);
        else {
          setAnchor({ chapterId: chapter.id, sceneId: null });
          setNavOpen(false);
        }
      }}
      onScene={(scene) => {
        goToScene(scene);
      }}
    />
  );

  const details = (
    <DetailsPanel
      scene={activeScene}
      chapter={activeChapter}
      words={words}
      novelWords={novelWords}
      readOnly={readOnly}
      labels={structure.labels}
      wordsPerPage={write.wordsPerPage}
      wordsPerMinute={write.wordsPerMinute}
      onStatsChange={(patch) => {
        updateLayout({ write: patch });
      }}
      onUpdate={async (scene, patch) => {
        await store.updateNode("scene", scene, patch);
      }}
      onUndoDetails={(scene, changeId) => store.restoreSceneDetails(scene, changeId)}
      ai={{
        novelId,
        saveSummary: (scene, summary) => store.updateNode("scene", scene, { summary }),
        prepare: async (sceneId) => {
          const saver = registry.saverFor(sceneId);
          await saver.flush();
          return saver.hasUnsaved ? null : saver.snapshot.version;
        },
      }}
    />
  );

  const column = (
    <div
      ref={scroller}
      className={cn("min-w-0 flex-1 overflow-y-auto", focusMode && "fixed inset-0 z-40 bg-paper")}
    >
      <WriteToolbar
        scope={write.scope}
        onScope={(scope) => {
          updateLayout({ write: { scope } });
        }}
        layout={write}
        onLayout={(patch) => {
          updateLayout({ write: patch });
        }}
        focusMode={focusMode}
        onFocusMode={setFocusMode}
        onOpenNav={() => {
          setNavOpen(true);
        }}
        crowded={crowded}
        onExport={() => {
          setExportOpen(true);
        }}
        onKeys={() => {
          setKeysOpen(true);
        }}
        onPanel={() => {
          if (window.matchMedia(crowded ? PANEL_ROOM_CROWDED : PANEL_ROOM).matches)
            updateLayout({ write: { panel: !write.panel } });
          else setPanelDialog(true);
        }}
        panel={write.panel}
        keep={
          activeScene ? (
            <KeepTabButton item={{ kind: "scene", id: activeScene.id }} what="scene" />
          ) : null
        }
      />
      <div
        className="mx-auto px-4 pt-6 pb-[40vh] sm:px-8"
        style={{
          maxWidth: WIDTH[write.width],
          fontFamily: FONT[write.font],
          fontSize: `${String(write.size)}px`,
          lineHeight: LEADING[write.spacing],
          textAlign: write.align,
        }}
        data-write-column=""
        data-paragraphs={write.paragraphs}
      >
        {readOnly ? (
          <p
            role="status"
            className="mb-4 rounded border border-warn bg-surface px-3 py-2 font-sans text-xs"
          >
            Read only: this novel is archived or you can&apos;t edit it.
          </p>
        ) : null}
        {empty ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center font-sans">
            <BrandIcon name="quill-scroll" size={72} />
            <h2 className="text-lg font-semibold">Nothing to write in yet</h2>
            <p className="max-w-sm text-sm text-ink-muted">
              Writing happens in scenes, inside chapters. Plan them in Plan, or start straight away.
            </p>
            {readOnly ? null : (
              <Button variant="primary" onClick={() => void startWriting()}>
                Start writing
              </Button>
            )}
          </div>
        ) : (
          <WriteContext.Provider value={ctx}>
            {visible.map((act) => (
              <section key={act.act.id} aria-label={act.label}>
                {write.scope === "act" || write.scope === "novel" ? (
                  <h2 className="mt-10 mb-2 text-center font-sans text-xs tracking-[0.2em] text-ink-muted uppercase">
                    {act.label}
                  </h2>
                ) : null}
                {act.chapters.map(({ chapter, label, scenes }) => (
                  <section key={chapter.id} aria-label={label} className="mb-12">
                    <h2 className="mt-8 mb-6 text-center text-[1.5em] leading-tight font-semibold">
                      {label}
                    </h2>
                    {scenes.length === 0 ? (
                      <p className="py-6 text-center font-sans text-sm text-ink-muted">
                        This chapter has no scenes yet.
                      </p>
                    ) : null}
                    {scenes.map((scene, index) => (
                      <SceneBlock
                        key={scene.id}
                        scene={scene}
                        label={sceneName(scene)}
                        words={words(scene)}
                        divider={index > 0 ? write.divider : null}
                        root={scroller}
                        eager={scene.id === anchor.sceneId || write.scope === "scene"}
                      />
                    ))}
                    {readOnly ? null : (
                      <div className="mt-4 flex justify-center font-sans">
                        <Button
                          variant="ghost"
                          icon={<Plus size={14} aria-hidden />}
                          onClick={() => void addScene(chapter)}
                        >
                          Add scene
                        </Button>
                      </div>
                    )}
                  </section>
                ))}
              </section>
            ))}
            {write.scope === "scene" && visibleScenes.length === 1 ? (
              <SceneStepper
                structure={structure}
                sceneId={visibleScenes[0]?.id ?? ""}
                onGo={(scene) => {
                  goToScene(scene);
                }}
              />
            ) : null}
          </WriteContext.Provider>
        )}
      </div>
      {focusMode ? (
        <div className="fixed right-4 bottom-4 z-50 font-sans">
          <Button
            onClick={() => {
              setFocusMode(false);
            }}
            icon={<Minimize2 size={14} aria-hidden />}
          >
            Leave focus mode
          </Button>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="flex h-full min-h-0">
      <p className="sr-only" role="status" aria-live="polite">
        {store.announcement}
      </p>
      {focusMode ? null : (
        <nav
          aria-label="Manuscript contents"
          className={cn(
            "hidden w-60 shrink-0 overflow-y-auto border-r border-rule bg-surface",
            crowded ? "xl:block" : "md:block",
          )}
        >
          {navigator}
        </nav>
      )}
      {column}
      {focusMode ? null : (
        <WriteTimeline
          scenes={visibleScenes}
          words={words}
          highlights={liveHighlights}
          activeSceneId={activeSceneId}
          crowded={crowded}
          sceneLabel={(scene) => sceneName(scene)}
          editorFor={(sceneId) => editors.current.get(sceneId)}
          onGo={(scene) => {
            goToScene(scene, false);
          }}
        />
      )}
      {focusMode || !write.panel ? null : (
        <aside
          aria-label="Scene details"
          className={cn(
            "hidden w-72 shrink-0 overflow-y-auto border-l border-rule bg-surface",
            crowded ? "2xl:block" : "xl:block",
          )}
        >
          {details}
        </aside>
      )}
      <Dialog open={navOpen} onOpenChange={setNavOpen} title="Contents">
        <nav aria-label="Manuscript contents (dialog)" className="max-h-[60dvh] overflow-y-auto">
          {navigator}
        </nav>
      </Dialog>
      <Dialog open={panelDialog} onOpenChange={setPanelDialog} title="Scene details">
        {details}
      </Dialog>
      <Dialog open={keysOpen} onOpenChange={setKeysOpen} title="Keyboard shortcuts">
        <ShortcutList />
      </Dialog>
      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        novelId={novelId}
        scene={activeScene}
        chapter={activeChapter}
        actId={activeChapter?.actId ?? null}
        prepare={async () => {
          const saved = await registry.flushAll();
          if (!saved) {
            toast.show({
              title: "Some text isn't saved yet",
              description:
                "The export contains what the server has. Unsaved text stays on this device.",
              tone: "danger",
            });
          }
        }}
      />
    </div>
  );
}

// ----- What the column shows ---------------------------------------------------------------

interface VisibleAct {
  act: ActDto;
  label: string;
  chapters: { chapter: ChapterDto; label: string; scenes: SceneDto[] }[];
}

function visibleActs(
  structure: StructureDto | null,
  anchor: Anchor,
  scope: WriteScope,
): VisibleAct[] {
  if (!structure) return [];
  const numbers = numbering(structure);
  const actLabel = (act: ActDto) => act.title || `Act ${String(numbers.acts.get(act.id) ?? "")}`;
  const all = structure.acts.map((act) => ({
    act,
    label: actLabel(act),
    chapters: act.chapters.map((chapter) => ({
      chapter,
      label: chapterName(chapter, numbers.chapters),
      scenes: chapter.scenes,
    })),
  }));
  if (scope === "novel") return all;
  const owner = all.find((act) =>
    act.chapters.some(({ chapter }) => chapter.id === anchor.chapterId),
  );
  if (!owner) return all.slice(0, 1).map((act) => ({ ...act, chapters: act.chapters.slice(0, 1) }));
  if (scope === "act") return [owner];
  const chapters = owner.chapters.filter(({ chapter }) => chapter.id === anchor.chapterId);
  if (scope === "chapter") return [{ ...owner, chapters }];
  return [
    {
      ...owner,
      chapters: chapters.map((entry) => ({
        ...entry,
        scenes: entry.scenes.filter((scene) => scene.id === anchor.sceneId).slice(0, 1),
      })),
    },
  ];
}

// ----- One scene, mounted when near the screen ------------------------------------------------

function SceneBlock({
  scene,
  label,
  words,
  divider,
  root,
  eager,
}: {
  scene: SceneDto;
  label: string;
  words: number;
  divider: WriteLayout["divider"] | null;
  root: React.RefObject<HTMLDivElement | null>;
  eager: boolean;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [near, setNear] = useState(false);
  const mounted = near || eager;
  useEffect(() => {
    if (mounted) return;
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { root: root.current, rootMargin: "1200px 0px" },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [mounted, root]);
  return (
    <article
      ref={ref}
      id={`scene-${scene.id}`}
      aria-label={label}
      className="scroll-mt-16"
      style={
        mounted ? undefined : { minHeight: `${String(Math.max(6, Math.round(words / 11)))}em` }
      }
    >
      {divider ? <SceneDivider style={divider} /> : null}
      <h3 className="mb-1 font-sans text-xs font-medium text-ink-muted">
        {label}
        <span className="font-normal"> · {plural(words, "word", "words")}</span>
      </h3>
      {mounted ? (
        <SceneEditor scene={scene} label={label} />
      ) : (
        <p className="font-sans text-sm text-ink-muted">…</p>
      )}
    </article>
  );
}

const DIVIDER_TEXT: Record<WriteLayout["divider"], string> = {
  asterism: "⁂",
  stars: "* * *",
  line: "",
  space: "",
};

/** Between scenes; derived from the structure, never stored in the prose (MAN-011). */
function SceneDivider({ style }: { style: WriteLayout["divider"] }) {
  if (style === "line") {
    return <hr aria-hidden className="mx-auto my-8 w-24 border-rule" data-scene-divider="line" />;
  }
  return (
    <p
      aria-hidden
      data-scene-divider={style}
      className={cn(
        "text-center tracking-[0.6em] text-ink-muted",
        style === "space" ? "my-12" : "my-8",
      )}
    >
      {DIVIDER_TEXT[style] || "\u00a0"}
    </p>
  );
}

function SceneStepper({
  structure,
  sceneId,
  onGo,
}: {
  structure: StructureDto;
  sceneId: string;
  onGo: (scene: SceneDto) => void;
}) {
  const scenes = allScenes(structure);
  const index = scenes.findIndex((scene) => scene.id === sceneId);
  const previous = scenes[index - 1];
  const next = scenes[index + 1];
  return (
    <div className="mt-6 flex justify-between gap-2 font-sans">
      <Button
        variant="ghost"
        disabled={!previous}
        onClick={() => {
          if (previous) onGo(previous);
        }}
      >
        ← Previous scene
      </Button>
      <Button
        variant="ghost"
        disabled={!next}
        onClick={() => {
          if (next) onGo(next);
        }}
      >
        Next scene →
      </Button>
    </div>
  );
}

// ----- Toolbar ----------------------------------------------------------------------------------

/** Widths at which the scene details panel fits beside the text (matches xl / 2xl). */
const PANEL_ROOM = "(min-width: 80rem)";
const PANEL_ROOM_CROWDED = "(min-width: 96rem)";

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => {
        list.removeEventListener("change", notify);
      };
    },
    () => window.matchMedia(query).matches,
    () => true,
  );
}

function WriteToolbar({
  scope,
  onScope,
  layout,
  onLayout,
  focusMode,
  onFocusMode,
  onOpenNav,
  onExport,
  onKeys,
  onPanel,
  panel,
  crowded,
  keep,
}: {
  scope: WriteScope;
  onScope: (scope: WriteScope) => void;
  layout: WriteLayout;
  onLayout: (patch: Partial<WriteLayout>) => void;
  focusMode: boolean;
  onFocusMode: (on: boolean) => void;
  onOpenNav: () => void;
  onExport: () => void;
  onKeys: () => void;
  onPanel: () => void;
  panel: boolean;
  crowded: boolean;
  /** Keeps the scene in a working tab. */
  keep: ReactNode;
}) {
  // Below the panel's breakpoint the side panel is hidden and the button opens a dialog, so
  // its name must not claim to hide anything (P12-06).
  const sideRoom = useMediaQuery(crowded ? PANEL_ROOM_CROWDED : PANEL_ROOM);
  return (
    <div
      role="toolbar"
      aria-label="Write tools"
      className={cn(
        "sticky top-0 z-20 flex items-center gap-1 border-b border-rule bg-paper/95 px-2 py-1 font-sans backdrop-blur",
        focusMode &&
          "border-transparent opacity-40 transition-opacity hover:opacity-100 focus-within:opacity-100",
      )}
    >
      {focusMode ? null : (
        <IconButton
          label="Contents"
          icon={<ListTree size={16} aria-hidden />}
          className={crowded ? "xl:hidden" : "md:hidden"}
          onClick={onOpenNav}
        />
      )}
      <label className="sr-only" htmlFor="write-scope">
        Show
      </label>
      <select
        id="write-scope"
        value={scope}
        onChange={(event) => {
          onScope(event.target.value as WriteScope);
        }}
        className="h-8 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2 text-control"
      >
        {(Object.keys(SCOPE_LABEL) as WriteScope[]).map((value) => (
          <option key={value} value={value}>
            {SCOPE_LABEL[value]}
          </option>
        ))}
      </select>
      <span className="ml-auto" />
      {focusMode ? null : keep}
      <DisplayMenu layout={layout} onLayout={onLayout} />
      <FullScreenButton />
      <IconButton
        label={focusMode ? "Leave focus mode" : "Focus mode"}
        icon={focusMode ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
        onClick={() => {
          onFocusMode(!focusMode);
        }}
      />
      {focusMode ? null : (
        <>
          <IconButton label="Export" icon={<Download size={16} aria-hidden />} onClick={onExport} />
          <IconButton
            label="Keyboard shortcuts"
            icon={<Keyboard size={16} aria-hidden />}
            onClick={onKeys}
          />
          <IconButton
            label={panel && sideRoom ? "Hide scene details" : "Show scene details"}
            icon={
              panel && sideRoom ? (
                <PanelRightClose size={16} aria-hidden />
              ) : (
                <PanelRightOpen size={16} aria-hidden />
              )
            }
            onClick={onPanel}
          />
        </>
      )}
    </div>
  );
}

/** Browser full screen (MAN-017); hidden where the browser doesn't offer it. */
function FullScreenButton() {
  const [supported, setSupported] = useState(false);
  const [on, setOn] = useState(false);
  useEffect(() => {
    // Feature detection can only happen in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSupported(typeof document.documentElement.requestFullscreen === "function");
    const onChange = () => {
      setOn(document.fullscreenElement !== null);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
    };
  }, []);
  if (!supported) return null;
  return (
    <IconButton
      label={on ? "Leave full screen" : "Full screen"}
      icon={on ? <Shrink size={16} aria-hidden /> : <Expand size={16} aria-hidden />}
      onClick={() => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen().catch(() => undefined);
      }}
    />
  );
}

function DisplayMenu({
  layout,
  onLayout,
}: {
  layout: WriteLayout;
  onLayout: (patch: Partial<WriteLayout>) => void;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="Display settings"
          className="inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] text-ink hover:bg-sunken"
        >
          <Type size={16} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          aria-label="Display settings"
          className="z-50 flex w-64 flex-col gap-3 rounded-[var(--radius-panel)] border border-rule bg-paper p-3 shadow-float"
        >
          <SelectField
            label="Font"
            value={layout.font}
            onChange={(event) => {
              onLayout({ font: event.target.value as WriteLayout["font"] });
            }}
            options={[
              { value: "literata", label: "Literata" },
              { value: "source-serif", label: "Source Serif 4" },
              { value: "system-serif", label: "System serif" },
              { value: "sans", label: "System sans serif" },
              { value: "dyslexic", label: "OpenDyslexic" },
            ]}
          />
          <div className="flex flex-col gap-1">
            <span className="font-medium" id="write-size-label">
              Text size
            </span>
            <div
              className="flex items-center gap-2"
              role="group"
              aria-labelledby="write-size-label"
            >
              <Button
                aria-label="Smaller text"
                disabled={layout.size <= WRITE_SIZE_MIN}
                onClick={() => {
                  onLayout({ size: layout.size - 1 });
                }}
              >
                A−
              </Button>
              <output className="w-12 text-center tabular-nums" aria-live="polite">
                {layout.size}px
              </output>
              <Button
                aria-label="Larger text"
                disabled={layout.size >= WRITE_SIZE_MAX}
                onClick={() => {
                  onLayout({ size: layout.size + 1 });
                }}
              >
                A+
              </Button>
            </div>
          </div>
          <SelectField
            label="Line width"
            value={layout.width}
            onChange={(event) => {
              onLayout({ width: event.target.value as WriteLayout["width"] });
            }}
            options={[
              { value: "narrow", label: "Narrow" },
              { value: "medium", label: "Medium" },
              { value: "wide", label: "Wide" },
            ]}
          />
          <SelectField
            label="Paragraphs"
            value={layout.paragraphs}
            onChange={(event) => {
              onLayout({ paragraphs: event.target.value as WriteLayout["paragraphs"] });
            }}
            options={[
              { value: "indented", label: "Indented, no gap (book style)" },
              { value: "small", label: "Small gap" },
              { value: "large", label: "Large gap" },
            ]}
          />
          <SelectField
            label="Alignment"
            value={layout.align}
            onChange={(event) => {
              onLayout({ align: event.target.value as WriteLayout["align"] });
            }}
            options={[
              { value: "left", label: "Left" },
              { value: "justify", label: "Justified" },
            ]}
          />
          <SelectField
            label="Scene divider"
            value={layout.divider}
            onChange={(event) => {
              onLayout({ divider: event.target.value as WriteLayout["divider"] });
            }}
            options={[
              { value: "asterism", label: "⁂" },
              { value: "stars", label: "* * *" },
              { value: "line", label: "Short line" },
              { value: "space", label: "Blank space" },
            ]}
          />
          <SelectField
            label="Line spacing"
            value={layout.spacing}
            onChange={(event) => {
              onLayout({ spacing: event.target.value as WriteLayout["spacing"] });
            }}
            options={[
              { value: "compact", label: "Compact" },
              { value: "normal", label: "Normal" },
              { value: "relaxed", label: "Relaxed" },
            ]}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ----- Navigator ----------------------------------------------------------------------------------

function ManuscriptNavigator({
  structure,
  numbers,
  anchor,
  words,
  onChapter,
  onScene,
}: {
  structure: StructureDto;
  numbers: ReturnType<typeof numbering>;
  anchor: Anchor;
  words: (scene: SceneDto) => number;
  onChapter: (chapter: ChapterDto) => void;
  onScene: (scene: SceneDto) => void;
}) {
  return (
    <div className="p-2 text-control">
      {structure.acts.map((act) => (
        <div key={act.id} className="mb-3">
          <p className="px-2 py-1 text-xs font-semibold tracking-wide text-ink-muted uppercase">
            {act.title || `Act ${String(numbers.acts.get(act.id) ?? "")}`}
          </p>
          <ul>
            {act.chapters.map((chapter) => {
              const total = chapter.scenes.reduce((sum, scene) => sum + words(scene), 0);
              const current = chapter.id === anchor.chapterId;
              return (
                <li key={chapter.id}>
                  <button
                    type="button"
                    aria-current={current ? "location" : undefined}
                    onClick={() => {
                      onChapter(chapter);
                    }}
                    className={cn(
                      "flex w-full items-baseline gap-2 rounded-[var(--radius-control)] px-2 py-1 text-left hover:bg-sunken",
                      current && "bg-accent-wash font-medium",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {chapterName(chapter, numbers.chapters)}
                    </span>
                    <span className="text-xs text-ink-muted tabular-nums">
                      {total.toLocaleString()}
                    </span>
                  </button>
                  {current ? (
                    <ul className="mb-1 ml-3 border-l border-rule pl-1">
                      {chapter.scenes.map((scene) => (
                        <li key={scene.id}>
                          <button
                            type="button"
                            aria-current={scene.id === anchor.sceneId ? "true" : undefined}
                            onClick={() => {
                              onScene(scene);
                            }}
                            className={cn(
                              "flex min-h-6 w-full items-baseline gap-2 rounded-[var(--radius-control)] px-2 py-0.5 text-left text-ink-muted hover:bg-sunken hover:text-ink",
                              scene.id === anchor.sceneId && "text-ink",
                            )}
                          >
                            <span className="min-w-0 flex-1 truncate">{sceneName(scene)}</span>
                            <span className="text-xs tabular-nums">
                              {words(scene).toLocaleString()}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

// ----- Details panel (MAN-015/016, MAN-024/025) -----------------------------------------------

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function DetailsPanel({
  scene,
  chapter,
  words,
  novelWords,
  readOnly,
  labels,
  wordsPerPage,
  wordsPerMinute,
  onStatsChange,
  onUpdate,
  onUndoDetails,
  ai,
}: {
  ai: SummaryAi;
  scene: SceneDto | null;
  chapter: ChapterDto | null;
  words: (scene: SceneDto) => number;
  novelWords: number;
  readOnly: boolean;
  labels: LabelDto[];
  wordsPerPage: number;
  wordsPerMinute: number;
  onStatsChange: (patch: { wordsPerPage?: number; wordsPerMinute?: number }) => void;
  onUpdate: (scene: SceneDto, patch: Record<string, unknown>) => Promise<void>;
  onUndoDetails: UndoDetails;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const novel = readingStats(novelWords, wordsPerPage, wordsPerMinute);
  const chapterWords = chapter ? chapter.scenes.reduce((sum, s) => sum + words(s), 0) : 0;
  return (
    <div className="flex flex-col gap-5 p-3 text-control">
      <section aria-label="Word counts">
        <h2 className="mb-2 text-xs font-semibold tracking-wide text-ink-muted uppercase">
          Progress
        </h2>
        <dl className="flex flex-col gap-1">
          {scene ? <Stat label="This scene" value={plural(words(scene), "word", "words")} /> : null}
          {chapter ? (
            <Stat label="This chapter" value={plural(chapterWords, "word", "words")} />
          ) : null}
          <Stat label="Novel" value={plural(novelWords, "word", "words")} />
          <Stat
            label={`Pages (${String(wordsPerPage)} words each)`}
            value={novel.pages.toLocaleString()}
          />
          <Stat label="Reading time" value={`${novel.minutes.toLocaleString()} min`} />
        </dl>
        <p className="mt-2 text-xs text-ink-muted">
          Beats and sections set not to count are left out.
        </p>
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-ink-muted">
            Page and reading-speed settings
          </summary>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <NumberSetting
              label="Words per page"
              value={wordsPerPage}
              min={PAGE_WORDS_MIN}
              max={PAGE_WORDS_MAX}
              onCommit={(value) => {
                onStatsChange({ wordsPerPage: value });
              }}
            />
            <NumberSetting
              label="Words per minute"
              value={wordsPerMinute}
              min={READ_SPEED_MIN}
              max={READ_SPEED_MAX}
              onCommit={(value) => {
                onStatsChange({ wordsPerMinute: value });
              }}
            />
          </div>
        </details>
      </section>
      {scene ? (
        <SceneFields
          key={`${scene.id}:${String(scene.version)}`}
          scene={scene}
          labels={labels}
          readOnly={readOnly}
          onUpdate={onUpdate}
          onOpenHistory={() => {
            setHistoryOpen(true);
          }}
          ai={ai}
        />
      ) : (
        <p className="text-ink-muted">Click into a scene to see its details.</p>
      )}
      {scene ? (
        <SceneDetailHistory
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          scene={scene}
          readOnly={readOnly}
          onUndo={(changeId) => onUndoDetails(scene, changeId)}
        />
      ) : null}
    </div>
  );
}

function NumberSetting({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  return (
    <TextField
      label={label}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
      }}
      onBlur={() => {
        const parsed = Math.round(Number(text));
        const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value;
        setText(String(next));
        if (next !== value) onCommit(next);
      }}
    />
  );
}

/** What the summary's "Draft with AI" needs from the workspace (ADR-097). */
interface SummaryAi {
  novelId: string;
  /** Saves the scene's text; the saved content version, or null if it couldn't be saved. */
  prepare: (sceneId: string) => Promise<number | null>;
  saveSummary: (scene: SceneDto, summary: string) => Promise<Outcome>;
}

type UndoDetails = (
  scene: SceneDto,
  changeId: string,
) => Promise<Outcome & { skipped?: SceneDetailField[] }>;

function SceneFields({
  scene,
  labels,
  readOnly,
  onUpdate,
  onOpenHistory,
  ai,
}: {
  scene: SceneDto;
  labels: LabelDto[];
  readOnly: boolean;
  onUpdate: (scene: SceneDto, patch: Record<string, unknown>) => Promise<void>;
  onOpenHistory: () => void;
  ai: SummaryAi;
}) {
  const [summaryAi, setSummaryAi] = useState(false);
  const [title, setTitle] = useState(scene.title);
  const [subtitle, setSubtitle] = useState(scene.subtitle);
  const [summary, setSummary] = useState(scene.summary);
  const [pov, setPov] = useState(scene.povCharacter);
  const commit = (field: keyof SceneDto, value: string) => {
    if (readOnly || value === scene[field]) return;
    void onUpdate(scene, { [field]: value });
  };
  return (
    <section aria-label="Scene" className="flex flex-col gap-3">
      <h2 className="text-xs font-semibold tracking-wide text-ink-muted uppercase">Scene</h2>
      <TextField
        label="Title"
        value={title}
        maxLength={200}
        readOnly={readOnly}
        onChange={(event) => {
          setTitle(event.target.value);
        }}
        onBlur={() => {
          commit("title", title.trim());
        }}
      />
      <TextField
        label="Subtitle"
        value={subtitle}
        maxLength={200}
        readOnly={readOnly}
        onChange={(event) => {
          setSubtitle(event.target.value);
        }}
        onBlur={() => {
          commit("subtitle", subtitle.trim());
        }}
      />
      <TextAreaField
        label="Summary"
        value={summary}
        rows={5}
        maxLength={5000}
        readOnly={readOnly}
        onChange={(event) => {
          setSummary(event.target.value);
        }}
        onBlur={() => {
          commit("summary", summary);
        }}
      />
      {!readOnly && !scene.aiExcluded ? (
        <Button
          variant="ghost"
          className="self-start"
          icon={<Sparkles size={14} aria-hidden />}
          onClick={() => {
            commit("summary", summary);
            setSummaryAi(true);
          }}
        >
          Draft summary with AI
        </Button>
      ) : null}
      <AiDraftDialog
        novelId={ai.novelId}
        sceneId={scene.id}
        target={summaryAi ? { task: "summary", current: summary } : null}
        onClose={() => {
          setSummaryAi(false);
        }}
        prepare={() => ai.prepare(scene.id)}
        apply={async (_kind, text) => {
          try {
            const saved = await ai.saveSummary(scene, text.trim().slice(0, 5000));
            return saved.ok ? { ok: true } : { ok: false, message: saved.message };
          } catch (error) {
            return { ok: false, message: errorMessage(error, "The summary couldn't be saved.") };
          }
        }}
      />
      <SelectField
        label="Status"
        value={scene.status}
        disabled={readOnly}
        onChange={(event) => {
          void onUpdate(scene, { status: event.target.value });
        }}
        options={SCENE_STATUSES.map((value) => ({ value, label: SCENE_STATUS_LABEL[value] }))}
      />
      <div className="flex flex-col gap-1">
        <span className="font-medium">Labels</span>
        {scene.labelIds.length === 0 ? (
          <span className="text-xs text-ink-muted">None. Labels are assigned in Plan.</span>
        ) : (
          <ul aria-label="Labels" className="flex flex-wrap gap-1">
            {scene.labelIds.map((id) => {
              const label = labels.find((candidate) => candidate.id === id);
              return label ? (
                <li
                  key={id}
                  className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-px text-xs"
                >
                  <span
                    aria-hidden
                    className="size-2 rounded-full"
                    style={{ background: `var(--label-${label.color})` }}
                  />
                  {label.name}
                </li>
              ) : null;
            })}
          </ul>
        )}
      </div>
      <TextField
        label="Point of view"
        value={pov}
        maxLength={200}
        readOnly={readOnly}
        onChange={(event) => {
          setPov(event.target.value);
        }}
        onBlur={() => {
          commit("povCharacter", pov.trim());
        }}
      />
      <SceneLinksFields
        povEntryId={scene.povEntryId ?? ""}
        referenceIds={scene.referenceIds}
        disabled={readOnly}
        onPovChange={(value) => {
          void onUpdate(scene, { povEntryId: value || null });
        }}
        onReferencesChange={(ids) => {
          void onUpdate(scene, { referenceIds: ids });
        }}
      />
      <LinkedImages
        novelId={ai.novelId}
        target={{ sceneId: scene.id }}
        canWrite={!readOnly}
        label={scene.title || "this scene"}
      />
      <LinkedResearch
        novelId={ai.novelId}
        target={{ sceneId: scene.id }}
        canWrite={!readOnly}
        label={scene.title || "this scene"}
      />
      <LinkedEvents
        novelId={ai.novelId}
        target={{ sceneId: scene.id }}
        canWrite={!readOnly}
        label={scene.title || "this scene"}
        heading="Story time"
      />
      <LinkedMapFeatures
        novelId={ai.novelId}
        target={{ sceneId: scene.id }}
        label={scene.title || "this scene"}
      />
      <Button
        variant="ghost"
        className="self-start"
        icon={<History size={14} aria-hidden />}
        onClick={onOpenHistory}
      >
        Details history
      </Button>
    </section>
  );
}

// ----- Export (MP§11 P4: non-prose excluded by default) -----------------------------------------

function ExportDialog({
  open,
  onOpenChange,
  novelId,
  scene,
  chapter,
  actId,
  prepare,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  novelId: string;
  scene: SceneDto | null;
  chapter: ChapterDto | null;
  actId: string | null;
  prepare: () => Promise<void>;
}) {
  const [format, setFormat] = useState<ManuscriptExportFormat>("markdown");
  const [scope, setScope] = useState<"novel" | "act" | "chapter" | "scene">("novel");
  const [beats, setBeats] = useState(false);
  const [excluded, setExcluded] = useState(false);
  const [actTitles, setActTitles] = useState(true);
  const [subtitles, setSubtitles] = useState(true);
  const [summaries, setSummaries] = useState(false);
  const [layout, setLayout] = useState<PdfLayout>("manuscript");
  const [paper, setPaper] = useState<PdfPaper>("a4");
  const pdf = usePdfExport(novelId);
  const [busy, setBusy] = useState(false);
  // Choices are offered once the defaults are in, so a quick choice is never overwritten.
  const [loaded, setLoaded] = useState(false);
  // Start from the novel's export defaults (LIB-014) each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    let live = true;
    apiFetch<NovelDto>(`/novels/${novelId}`)
      .then((novel) => {
        if (!live) return;
        const defaults = novel.exportDefaults;
        setFormat(defaults.format);
        setBeats(defaults.beats);
        setExcluded(defaults.excluded);
        setActTitles(defaults.acts);
        setSubtitles(defaults.subtitles);
        setSummaries(defaults.summaries);
        setLayout(defaults.layout);
        setPaper(paperFor(defaults.layout, defaults.paper));
        setLoaded(true);
      })
      .catch(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [open, novelId]);
  const changeOpen = (next: boolean) => {
    if (!next) {
      setLoaded(false);
      pdf.close();
    }
    onOpenChange(next);
  };
  const id =
    scope === "scene"
      ? scene?.id
      : scope === "chapter"
        ? chapter?.id
        : scope === "act"
          ? actId
          : null;
  const options = [
    { value: "novel", label: "Whole novel" },
    ...(actId ? [{ value: "act", label: "Current act" }] : []),
    ...(chapter ? [{ value: "chapter", label: "Current chapter" }] : []),
    ...(scene ? [{ value: "scene", label: "Current scene" }] : []),
  ];
  const download = async () => {
    setBusy(true);
    await prepare();
    if (format === "pdf") {
      await pdf.start({
        scope,
        ...(scope !== "novel" && id ? { id } : {}),
        beats,
        excluded,
        acts: actTitles,
        subtitles,
        summaries,
        layout,
        paper,
      });
      setBusy(false);
      return;
    }
    const params = new URLSearchParams({
      format,
      scope,
      beats: beats ? "1" : "0",
      excluded: excluded ? "1" : "0",
    });
    if (hasLayoutChoices(format)) {
      params.set("acts", actTitles ? "1" : "0");
      params.set("subtitles", subtitles ? "1" : "0");
      params.set("summaries", summaries ? "1" : "0");
    }
    if (scope !== "novel" && id) params.set("id", id);
    const link = document.createElement("a");
    link.href = `/api/v1/novels/${novelId}/export?${params.toString()}`;
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setBusy(false);
    changeOpen(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={changeOpen}
      title="Export"
      description="Download your prose as a file. Nothing leaves this computer."
    >
      <div className="flex flex-col gap-3" aria-busy={!loaded}>
        <SelectField
          label="Format"
          disabled={!loaded}
          value={format}
          onChange={(event) => {
            setFormat(event.target.value as ManuscriptExportFormat);
          }}
          options={EXPORT_FORMAT_CHOICES}
        />
        {format === "pdf" && (
          <PdfPageFields
            disabled={!loaded}
            layout={layout}
            paper={paper}
            onChange={(next) => {
              setLayout(next.layout);
              setPaper(next.paper);
            }}
          />
        )}
        <SelectField
          label="What to export"
          value={scope}
          onChange={(event) => {
            setScope(event.target.value as typeof scope);
          }}
          options={options}
        />
        <fieldset className="flex flex-col gap-1" disabled={!loaded}>
          <legend className="mb-1 font-medium">Also include</legend>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={beats}
              onChange={(event) => {
                setBeats(event.target.checked);
              }}
            />
            Scene beats
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={excluded}
              onChange={(event) => {
                setExcluded(event.target.checked);
              }}
            />
            Sections set not to export
          </label>
          {hasLayoutChoices(format) && (
            <>
              <ExportCheck checked={actTitles} onChange={setActTitles}>
                Act titles
              </ExportCheck>
              <ExportCheck checked={subtitles} onChange={setSubtitles}>
                Chapter subtitles
              </ExportCheck>
              <ExportCheck checked={summaries} onChange={setSummaries}>
                Scene summaries
              </ExportCheck>
            </>
          )}
        </fieldset>
        {format === "pdf" && <PdfExportStatus pdf={pdf} />}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              changeOpen(false);
            }}
          >
            {pdf.current?.state === "ready" ? "Close" : "Cancel"}
          </Button>
          <Button
            variant="primary"
            busy={busy || !loaded || pdf.working}
            disabled={!loaded || pdf.working}
            onClick={() => void download()}
          >
            {format === "pdf" ? "Make PDF" : "Download"}
          </Button>
        </div>
        <ProjectDataExport novelId={novelId} />
      </div>
    </Dialog>
  );
}

/** Codex, snippets, own chats and novel details as files (IO-008, ADR-110). */
function ProjectDataExport({ novelId }: { novelId: string }) {
  const [parts, setParts] = useState<ProjectDataPart[]>(["codex", "snippets"]);
  const toggle = (part: ProjectDataPart, on: boolean) => {
    setParts((list) =>
      on
        ? PROJECT_DATA_PARTS.filter((p) => p === part || list.includes(p))
        : list.filter((p) => p !== part),
    );
  };
  return (
    <section
      aria-labelledby="export-project-data"
      className="mt-2 flex flex-col gap-1 border-t border-rule pt-3"
    >
      <h3 id="export-project-data" className="font-medium">
        Project data
      </h3>
      <p className="text-control text-ink-muted">
        Several choices download as one ZIP with a list of its files. Passwords, keys and AI
        settings are never included.
      </p>
      {PROJECT_DATA_PARTS.map((part) => (
        <ExportCheck
          key={part}
          checked={parts.includes(part)}
          onChange={(on) => {
            toggle(part, on);
          }}
        >
          {PROJECT_DATA_LABEL[part]}
        </ExportCheck>
      ))}
      <div className="flex justify-end">
        <Button
          disabled={parts.length === 0}
          onClick={() => {
            const link = document.createElement("a");
            link.href = `/api/v1/novels/${novelId}/export/data?parts=${parts.join(",")}`;
            link.download = "";
            document.body.appendChild(link);
            link.click();
            link.remove();
          }}
        >
          Download project data
        </Button>
      </div>
    </section>
  );
}

function ExportCheck({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-center gap-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      {children}
    </label>
  );
}
