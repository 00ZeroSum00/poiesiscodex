"use client";

import type { Editor } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  ChevronDown,
  Bold,
  Highlighter,
  History,
  Italic,
  Link2,
  MoreHorizontal,
  Scissors,
  Strikethrough,
  Underline,
  Bookmark,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/components/ui/cn.ts";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { Menu, MenuItem } from "@/components/ui/menu.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { CompareDialog } from "@/features/write/compare-dialog.tsx";
import {
  AiDraftDialog,
  type ApplyKind,
  type ApplyResult,
  type DraftTarget,
  type RewriteMode,
} from "@/features/write/ai-draft-dialog.tsx";
import { AI_BEAT_EVENT, clientExtensions } from "@/features/write/editor-extensions.tsx";
import { highlightRuns } from "@/features/write/highlights.ts";
import type { SaverState } from "@/features/write/scene-saver.ts";
import { downloadText, sceneFileName } from "@/features/write/download.ts";
import { RevisionHistory } from "@/features/write/revision-history.tsx";
import { useWrite } from "@/features/write/write-context.ts";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { CodexMentions, setMentionContext } from "@/features/codex/mention-highlights.ts";
import { docToMarkdown } from "@/shared/editor/markdown.ts";
import { asEditorContent, EMPTY_DOC, type DocJson } from "@/shared/editor/schema.ts";
import type {
  ContentDto,
  RevisionDto,
  SplitContentResultDto,
} from "@/shared/schemas/manuscript.ts";
import { LABEL_COLORS, LABEL_COLOR_NAME, type SceneDto } from "@/shared/schemas/structure.ts";
import { docWordCount } from "@/shared/text/word-count.ts";
import {
  afterBlock,
  draftBlocks,
  findBeat,
  mapTracked,
  selectionInfo,
  selectionStillMatches,
  type TrackedSelection,
} from "@/features/write/ai-apply.ts";
import type { RunDto } from "@/shared/schemas/ai.ts";

// One scene in the manuscript (MAN-001…005, MAN-018/019/021/022, RVN-001…003). Loads the
// scene's prose, recovers any draft left on this device, autosaves through its SceneSaver
// and explains conflicts and failures instead of hiding them.

type Load =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; doc: DocJson; quarantined: ContentDto | null };

function useSaverState(sceneId: string): SaverState {
  const ctx = useWrite();
  const [state, setState] = useState<SaverState>(() => ctx.saverFor(sceneId).snapshot);
  useEffect(() => ctx.subscribe(sceneId, setState), [ctx, sceneId]);
  return state;
}

export function SceneEditor({ scene, label }: { scene: SceneDto; label: string }) {
  const ctx = useWrite();
  const toast = useToast();
  const saver = ctx.saverFor(scene.id);
  const [load, setLoad] = useState<Load>(() => {
    // Scrolled away and back: the saver still holds the newest text.
    const unsaved = saver.hasUnsaved ? saver.currentDoc() : null;
    return unsaved ? { status: "ready", doc: unsaved, quarantined: null } : { status: "loading" };
  });
  const [recovered, setRecovered] = useState(false);
  const drafts = ctx.drafts;
  const loaded = load.status !== "loading";

  useEffect(() => {
    if (!drafts || loaded) return;
    const run = { live: true };
    const alive = () => run.live;
    void (async () => {
      try {
        const content = await apiFetch<ContentDto>(`/scenes/${scene.id}/content`);
        if (!alive()) return;
        const readonly = ctx.readOnly || scene.archivedAt !== null;
        saver.begin(content.version, readonly);
        const draft = readonly ? undefined : await drafts.get(scene.id);
        if (!alive()) return;
        if (draft) {
          setLoad({ status: "ready", doc: draft.doc, quarantined: null });
          const outcome = await saver.recover(draft);
          if (!alive()) return;
          setRecovered(true);
          if (outcome === "saved") {
            toast.show({
              title: "Recovered unsaved text",
              description: `Changes to “${label}” kept on this device have been saved.`,
              tone: "ok",
            });
          }
          return;
        }
        setLoad({
          status: "ready",
          doc: content.doc ?? EMPTY_DOC,
          quarantined: content.state === "quarantined" ? content : null,
        });
      } catch (error) {
        if (alive())
          setLoad({ status: "error", message: errorMessage(error, "Couldn't load this scene.") });
      }
    })();
    return () => {
      run.live = false;
    };
    // Load once per scene; saver and context are stable for the workspace's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene.id, drafts, loaded]);

  if (load.status === "loading") {
    return (
      <p data-scene-loading="" className="py-6 font-sans text-sm text-ink-muted">
        Loading “{label}”…
      </p>
    );
  }
  if (load.status === "error") {
    return (
      <div className="flex flex-col items-start gap-2 py-6 font-sans text-sm">
        <p role="alert" className="text-danger">
          {load.message}
        </p>
        <Button
          onClick={() => {
            setLoad({ status: "loading" });
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  return (
    <LoadedScene
      scene={scene}
      label={label}
      initial={load.doc}
      quarantined={load.quarantined}
      recovered={recovered}
    />
  );
}

function LoadedScene({
  scene,
  label,
  initial,
  quarantined,
  recovered,
}: {
  scene: SceneDto;
  label: string;
  initial: DocJson;
  quarantined: ContentDto | null;
  recovered: boolean;
}) {
  const ctx = useWrite();
  const toast = useToast();
  const saver = ctx.saverFor(scene.id);
  const state = useSaverState(scene.id);
  const editable = !ctx.readOnly && scene.archivedAt === null && state.status !== "readonly";
  const wordsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [compare, setCompare] = useState<{ saved: DocJson | null; mine: DocJson | null } | null>(
    null,
  );
  const [checkpointOpen, setCheckpointOpen] = useState(false);
  const [aiTarget, setAiTarget] = useState<DraftTarget | null>(null);
  const [aiRunId, setAiRunId] = useState<string | null>(null);
  const [pendingDrafts, setPendingDrafts] = useState<RunDto[]>([]);
  /** The selection an AI rewrite is for, mapped through later edits (ADR-097). */
  const tracked = useRef<TrackedSelection | null>(null);
  const wrapper = useRef<HTMLDivElement | null>(null);

  const { go, registerEditor, reportWords, onRemoteSave, language } = ctx;
  const codex = useOptionalCodex();
  const editor = useEditor({
    extensions: [
      ...clientExtensions(
        {
          save: () => {
            void saver.flush();
          },
          nextScene: () => {
            go(scene.id, 1);
          },
          previousScene: () => {
            go(scene.id, -1);
          },
        },
        "Write here… Type / to insert a beat, a section or another block.",
      ),
      CodexMentions,
    ],
    content: asEditorContent(initial),
    editable,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "manuscript-prose focus:outline-none",
        "aria-label": `Text of ${label}`,
        role: "textbox",
        "aria-multiline": "true",
        spellcheck: "true",
      },
    },
    onUpdate: ({ editor: current }) => {
      saver.change();
      if (wordsTimer.current) clearTimeout(wordsTimer.current);
      wordsTimer.current = setTimeout(() => {
        reportWords(scene.id, docWordCount(current.getJSON(), language));
      }, 400);
    },
    onFocus: () => {
      ctx.setActive(scene.id);
    },
  });

  // Connect the editor to its saver and to the workspace's navigation.
  useEffect(() => {
    if (!editor) return;
    saver.attach(() => editor.getJSON() as DocJson);
    registerEditor(scene.id, editor);
    return () => {
      registerEditor(scene.id, null);
      saver.detach();
    };
  }, [editor, saver, registerEditor, scene.id]);

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);

  // Codex highlights follow the newest rules (an entry or alias changed).
  const rules = codex?.rules ?? null;
  const openEntry = codex?.openEntry ?? null;
  useEffect(() => {
    setMentionContext(editor, rules, openEntry);
  }, [editor, rules, openEntry]);

  // Timeline markers for the text as loaded.
  const { reportHighlights } = ctx;
  useEffect(() => {
    if (!editor) return;
    // Content replaced from the server (reload, restore) emits no update: follow any change.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const report = () => {
      reportHighlights(
        scene.id,
        highlightRuns(editor.state.doc).map((run) => run.color),
      );
    };
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(report, 400);
    };
    report();
    editor.on("transaction", onTransaction);
    return () => {
      if (timer) clearTimeout(timer);
      editor.off("transaction", onTransaction);
    };
  }, [editor, reportHighlights, scene.id]);

  // AI: beats ask for a draft by event; the rewrite selection follows edits while open.
  useEffect(() => {
    const node = wrapper.current;
    if (!node) return;
    const onBeat = (event: Event) => {
      const detail = (event as CustomEvent<{ beatId?: unknown }>).detail;
      if (typeof detail.beatId !== "string") return;
      setAiRunId(null);
      setAiTarget({ task: "beat", beatId: detail.beatId });
    };
    node.addEventListener(AI_BEAT_EVENT, onBeat);
    return () => {
      node.removeEventListener(AI_BEAT_EVENT, onBeat);
    };
  }, []);
  useEffect(() => {
    if (!editor) return;
    const onTransaction = ({
      transaction,
    }: {
      transaction: {
        docChanged: boolean;
        mapping: { mapResult: (pos: number, assoc?: number) => { pos: number; deleted: boolean } };
      };
    }) => {
      const t = tracked.current;
      if (!t || !transaction.docChanged) return;
      mapTracked(t, transaction.mapping);
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor]);

  // Undecided AI drafts for this scene, offered again after a reload (recoverable drafts).
  const [draftsTick, setDraftsTick] = useState(0);
  useEffect(() => {
    if (!editable) return;
    const run = { live: true };
    apiFetch<RunDto[]>(`/scenes/${scene.id}/ai-drafts`)
      .then((list) => {
        if (run.live) setPendingDrafts(list);
      })
      .catch(() => {
        if (run.live) setPendingDrafts([]);
      });
    return () => {
      run.live = false;
    };
  }, [editable, scene.id, draftsTick]);

  // Recovered drafts are already in the editor; count them once.
  useEffect(() => {
    if (editor && recovered) reportWords(scene.id, docWordCount(editor.getJSON(), language));
  }, [editor, recovered, reportWords, language, scene.id]);

  const reloadFromServer = useCallback(async () => {
    const content = await apiFetch<ContentDto>(`/scenes/${scene.id}/content`);
    editor?.commands.setContent(asEditorContent(content.doc ?? EMPTY_DOC), {
      emitUpdate: false,
    });
    await saver.discard(content.version);
    reportWords(scene.id, content.wordCount);
    return content;
  }, [editor, saver, reportWords, scene.id]);

  // Another tab saved this scene.
  useEffect(
    () =>
      onRemoteSave(scene.id, (version) => {
        if (version <= saver.snapshot.version) return;
        if (saver.hasUnsaved) {
          saver.adopt(version);
        } else {
          void reloadFromServer().catch(() => undefined);
        }
      }),
    [onRemoteSave, saver, scene.id, reloadFromServer],
  );

  const keepMine = async () => {
    try {
      const server = await apiFetch<ContentDto>(`/scenes/${scene.id}/content`);
      if (server.version > 0) {
        await apiFetch<RevisionDto>(`/scenes/${scene.id}/revisions`, {
          method: "POST",
          body: {
            expectedVersion: server.version,
            reason: "before_destructive",
            label: "Replaced by a version from another tab",
          },
        });
      }
      await saver.overwrite(server.version);
      toast.show({
        title: "Your version was saved",
        description: "The other version is kept in this scene's history.",
        tone: "ok",
      });
    } catch (error) {
      toast.show({
        title: "Couldn't keep your version",
        description: errorMessage(error),
        tone: "danger",
      });
    }
  };

  const useSaved = async () => {
    try {
      await reloadFromServer();
      toast.show({ title: "Showing the saved version", tone: "info" });
    } catch (error) {
      toast.show({
        title: "Couldn't load the saved version",
        description: errorMessage(error),
        tone: "danger",
      });
    }
  };

  const compareWithSaved = async () => {
    try {
      const server = await apiFetch<ContentDto>(`/scenes/${scene.id}/content`);
      setCompare({ saved: server.doc, mine: saver.currentDoc() });
    } catch (error) {
      toast.show({
        title: "Couldn't load the saved version",
        description: errorMessage(error),
        tone: "danger",
      });
    }
  };

  const downloadMine = () => {
    const doc = saver.currentDoc();
    if (!doc) return;
    downloadText(
      sceneFileName(label, "md"),
      `${docToMarkdown(doc, { includeBeats: true, includeExcludedSections: true })}\n`,
      "text/markdown",
    );
  };

  const split = async () => {
    if (!editor) return;
    const index = editor.state.selection.$from.index(0);
    const blocks = editor.state.doc.childCount;
    if (index < 1 || index >= blocks) {
      toast.show({
        title: "Choose where to split",
        description:
          "Put the cursor in the paragraph that should start the new scene (not the first one).",
        tone: "info",
      });
      return;
    }
    await saver.flush();
    if (saver.hasUnsaved) {
      toast.show({
        title: "Save first",
        description: "The scene must be saved before it can be split.",
        tone: "danger",
      });
      return;
    }
    try {
      const result = await apiFetch<SplitContentResultDto>(`/scenes/${scene.id}/split`, {
        method: "POST",
        body: {
          expectedVersion: scene.version,
          expectedContentVersion: saver.snapshot.version,
          atBlock: index,
          title: scene.title ? `${scene.title} (continued)` : "",
        },
        headers: { "idempotency-key": crypto.randomUUID() },
      });
      editor.commands.setContent(asEditorContent(result.original.doc ?? EMPTY_DOC), {
        emitUpdate: false,
      });
      await saver.discard(result.original.version);
      ctx.reportWords(scene.id, result.original.wordCount);
      await ctx.structure.reload();
      ctx.structure.announce("Scene split in two. The text after the cursor is now a new scene.");
      toast.show({
        title: "Scene split",
        description: "The whole scene is kept in its history.",
        tone: "ok",
      });
    } catch (error) {
      toast.show({
        title: "Couldn't split the scene",
        description: errorMessage(error),
        tone: "danger",
      });
      await ctx.structure.reload();
    }
  };

  const checkpoint = async (labelText: string) => {
    await saver.flush();
    if (saver.hasUnsaved || saver.snapshot.version === 0) {
      toast.show({
        title: "Nothing saved yet",
        description: "Write and save something first.",
        tone: "info",
      });
      return;
    }
    try {
      await apiFetch<RevisionDto>(`/scenes/${scene.id}/revisions`, {
        method: "POST",
        body: { expectedVersion: saver.snapshot.version, label: labelText },
      });
      toast.show({ title: "Checkpoint saved", tone: "ok" });
    } catch (error) {
      toast.show({
        title: "Couldn't save a checkpoint",
        description: errorMessage(error),
        tone: "danger",
      });
    }
  };

  const prepareAi = async (): Promise<number | null> => {
    await saver.flush();
    return saver.hasUnsaved ? null : saver.snapshot.version;
  };

  const openRewrite = (mode: RewriteMode) => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    const info = selectionInfo(editor.state.doc, from, to);
    if (!info) return;
    tracked.current = info.tracked;
    setAiRunId(null);
    setAiTarget({ task: "rewrite", mode, selection: info.selection, occurrence: info.occurrence });
  };

  const reviewDraft = (run: RunDto) => {
    const kind =
      run.target?.kind === "beat"
        ? "beat"
        : run.target?.kind === "summary"
          ? "summary"
          : "selection";
    setAiRunId(run.id);
    setAiTarget({
      task: "recovered",
      kind,
      beatId: run.target?.kind === "beat" ? run.target.beatId : null,
    });
  };

  const applyAi = async (
    kind: ApplyKind,
    text: string,
    target: DraftTarget,
  ): Promise<ApplyResult> => {
    if (!editor) return { ok: false, message: "The editor isn't ready." };
    if (kind === "summary") {
      try {
        await apiFetch(`/scenes/${scene.id}`, {
          method: "PATCH",
          body: { expectedVersion: scene.version, summary: text.trim().slice(0, 5000) },
        });
        await ctx.structure.reload();
        return { ok: true };
      } catch (error) {
        return { ok: false, message: errorMessage(error, "The summary couldn't be saved.") };
      }
    }
    await saver.flush();
    if (saver.hasUnsaved) {
      return { ok: false, message: "The scene couldn't be saved, so nothing was changed." };
    }
    const doc = editor.state.doc;
    const blocks = draftBlocks(text);
    const single = blocks.length === 1 ? (blocks[0]?.content ?? []) : null;
    let range: { from: number; to: number } | null = null;
    let insertAt: number | null = null;
    let content: unknown = blocks;
    if (target.task === "beat" || (target.task === "recovered" && kind === "insert")) {
      const beat = target.beatId ? findBeat(doc, target.beatId) : null;
      if (!beat) {
        return {
          ok: false,
          message: "That beat is no longer in the scene. Copy the draft instead.",
        };
      }
      if (kind === "replace") range = { from: beat.pos, to: beat.pos + beat.size };
      else insertAt = beat.pos + beat.size;
    } else if (target.task === "rewrite") {
      const t = tracked.current;
      const check = t ? selectionStillMatches(doc, t) : { ok: false as const, current: "" };
      if (!t || !check.ok) {
        return {
          ok: false,
          message: "The selected text changed since you asked, so it wasn't replaced.",
          current: check.ok ? "" : check.current,
        };
      }
      if (kind === "replace") {
        range = { from: t.from, to: t.to };
        if (single) content = single;
      } else {
        insertAt = afterBlock(doc, t.to);
      }
    } else {
      insertAt = editor.state.selection.from;
      if (single) content = single;
    }
    if (saver.snapshot.version > 0) {
      try {
        await apiFetch<RevisionDto>(`/scenes/${scene.id}/revisions`, {
          method: "POST",
          body: {
            expectedVersion: saver.snapshot.version,
            reason: "before_ai",
            label: "Before AI text",
          },
        });
      } catch (error) {
        return {
          ok: false,
          message: errorMessage(error, "A checkpoint couldn't be saved, so nothing was changed."),
        };
      }
    }
    const chain = editor.chain().focus();
    const applied = range
      ? chain.insertContentAt(range, content as never).run()
      : chain.insertContentAt(insertAt ?? doc.content.size, content as never).run();
    if (!applied) return { ok: false, message: "The draft couldn't be placed here." };
    tracked.current = null;
    return { ok: true };
  };

  const restored = useCallback(
    async (content: ContentDto) => {
      editor?.commands.setContent(asEditorContent(content.doc ?? EMPTY_DOC), {
        emitUpdate: false,
      });
      await saver.discard(content.version);
      reportWords(scene.id, content.wordCount);
    },
    [editor, saver, reportWords, scene.id],
  );

  return (
    <div ref={wrapper} className="group/scene relative" data-scene-editor={scene.id}>
      <div className="mb-1 flex items-center gap-1 font-sans opacity-80 group-focus-within/scene:opacity-100 group-hover/scene:opacity-100">
        <SceneStatusLine state={state} onRetry={() => void saver.retryNow()} />
        <span className="ml-auto" />
        <Menu
          label={`Scene actions for ${label}`}
          trigger={
            <button
              type="button"
              aria-label={`Scene actions for ${label}`}
              className="inline-flex size-7 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-sunken hover:text-ink"
            >
              <MoreHorizontal size={16} aria-hidden />
            </button>
          }
        >
          <MenuItem
            icon={<History size={14} aria-hidden />}
            opensDialog
            onSelect={() => {
              setHistoryOpen(true);
            }}
          >
            History…
          </MenuItem>
          {editable ? (
            <>
              <MenuItem
                icon={<Bookmark size={14} aria-hidden />}
                opensDialog
                onSelect={() => {
                  setCheckpointOpen(true);
                }}
              >
                Save a checkpoint…
              </MenuItem>
              <MenuItem icon={<Scissors size={14} aria-hidden />} onSelect={() => void split()}>
                Split scene at cursor
              </MenuItem>
            </>
          ) : null}
          <MenuItem onSelect={downloadMine}>Download this scene (Markdown)</MenuItem>
        </Menu>
      </div>

      {quarantined && state.status !== "saved" && state.version === quarantined.version ? (
        <div
          role="alert"
          className="mb-3 rounded-[var(--radius-panel)] border border-danger bg-surface p-3 font-sans text-sm"
        >
          <p className="font-medium text-danger">This scene&apos;s saved text could not be read.</p>
          <p className="mt-1 text-ink-muted">
            {quarantined.reason ?? "It may come from a newer or damaged version."} The stored copy
            is untouched: download it, or start writing here and it will be kept in the scene&apos;s
            history before anything replaces it.
          </p>
          <Button
            className="mt-2"
            onClick={() => {
              downloadText(
                sceneFileName(label, "json"),
                JSON.stringify(quarantined.raw, null, 2),
                "application/json",
              );
            }}
          >
            Download the unreadable copy
          </Button>
        </div>
      ) : null}

      {state.status === "conflict" ? (
        <div
          role="alert"
          className="mb-3 rounded-[var(--radius-panel)] border border-danger bg-surface p-3 font-sans text-sm"
        >
          <p className="font-medium text-danger">
            {recovered
              ? "Unsaved text from this device conflicts with a newer saved version."
              : "This scene was changed somewhere else."}
          </p>
          <p className="mt-1 text-ink-muted">
            Autosave is paused for this scene so nothing is overwritten. Your text stays on this
            device until you choose.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void keepMine()}>
              Keep my version
            </Button>
            <ConfirmDialog
              trigger={(open) => <Button onClick={open}>Use the saved version</Button>}
              title="Use the saved version?"
              description="Your unsaved changes to this scene in this tab will be discarded. Download them first if you might need them."
              confirmLabel="Discard my changes"
              danger
              onConfirm={useSaved}
            />
            <Button onClick={() => void compareWithSaved()}>Compare</Button>
            <Button variant="ghost" onClick={downloadMine}>
              Download my version
            </Button>
          </div>
        </div>
      ) : null}

      {editable && pendingDrafts.length > 0 && aiTarget === null ? (
        <div
          role="status"
          className="mb-2 flex flex-wrap items-center gap-2 rounded-[var(--radius-panel)] border border-accent bg-accent-wash/60 px-3 py-2 font-sans text-sm"
        >
          <Sparkles size={14} aria-hidden className="text-accent-strong" />
          <span>
            {pendingDrafts.length === 1
              ? "An AI draft for this scene is waiting."
              : `${String(pendingDrafts.length)} AI drafts for this scene are waiting.`}
          </span>
          <Button
            onClick={() => {
              const first = pendingDrafts[0];
              if (first) reviewDraft(first);
            }}
          >
            Review draft
          </Button>
        </div>
      ) : null}
      {editor && editable ? <FormatBubble editor={editor} onAi={openRewrite} /> : null}
      <EditorContent editor={editor} />

      <RevisionHistory
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        sceneId={scene.id}
        sceneLabel={label}
        editable={editable}
        prepare={async () => {
          await saver.flush();
          return saver.hasUnsaved ? null : saver.snapshot.version;
        }}
        clientId={ctx.clientId}
        currentDoc={() => saver.currentDoc()}
        onRestored={restored}
      />
      <CompareDialog
        open={compare !== null}
        onOpenChange={(open) => {
          if (!open) setCompare(null);
        }}
        title={`Compare versions of “${label}”`}
        beforeLabel="the saved version"
        afterLabel="your version"
        before={compare?.saved ?? null}
        after={compare?.mine ?? null}
      />
      <CheckpointDialog
        open={checkpointOpen}
        onOpenChange={setCheckpointOpen}
        onSave={checkpoint}
      />
      <AiDraftDialog
        novelId={ctx.novelId}
        sceneId={scene.id}
        target={aiTarget}
        runId={aiRunId}
        onClose={() => {
          setAiTarget(null);
          setAiRunId(null);
          tracked.current = null;
          setDraftsTick((n) => n + 1);
        }}
        prepare={prepareAi}
        apply={applyAi}
      />
    </div>
  );
}

function SceneStatusLine({ state, onRetry }: { state: SaverState; onRetry: () => void }) {
  const text: Partial<Record<SaverState["status"], string>> = {
    dirty: "Unsaved changes",
    saving: "Saving…",
    offline: "Offline — kept on this device, will retry",
    conflict: "Conflict — review below",
    error: state.message ?? "Couldn't save",
    readonly: "Read only",
  };
  const label = text[state.status];
  if (!label) return <span className="text-xs text-transparent">Saved</span>;
  const tone =
    state.status === "conflict" || state.status === "error"
      ? "text-danger"
      : state.status === "offline" || state.status === "dirty"
        ? "text-warn"
        : "text-ink-muted";
  return (
    <span className={cn("flex items-center gap-2 text-xs", tone)} role="status">
      {label}
      {state.status === "offline" || state.status === "error" ? (
        <button type="button" className="underline" onClick={onRetry}>
          Retry now
        </button>
      ) : null}
    </span>
  );
}

function FormatBubble({ editor, onAi }: { editor: Editor; onAi: (mode: RewriteMode) => void }) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [colorsOpen, setColorsOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [href, setHref] = useState("");
  const button = (label: string, icon: React.ReactNode, active: boolean, run: () => void) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={run}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] text-ink hover:bg-sunken",
        active && "bg-accent-wash text-accent-strong",
      )}
    >
      {icon}
    </button>
  );
  return (
    <BubbleMenu
      editor={editor}
      shouldShow={({ editor: current, state }) =>
        current.isEditable && !state.selection.empty && !current.isActive("sceneBeat")
      }
      className="z-30 flex items-center gap-0.5 rounded-[var(--radius-panel)] border border-rule bg-paper p-1 font-sans shadow-float"
    >
      {aiOpen ? (
        <div role="group" aria-label="Rewrite with AI" className="flex items-center gap-0.5">
          {(
            [
              ["expand", "Expand"],
              ["shorten", "Shorten"],
              ["rephrase", "Rephrase"],
              ["custom", "Rewrite…"],
            ] as const
          ).map(([mode, text]) => (
            <Button
              key={mode}
              variant="ghost"
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                setAiOpen(false);
                onAi(mode);
              }}
            >
              {text}
            </Button>
          ))}
          <Button
            variant="ghost"
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              setAiOpen(false);
            }}
          >
            Cancel
          </Button>
        </div>
      ) : colorsOpen ? (
        <div role="group" aria-label="Highlight colour" className="flex items-center gap-0.5">
          {LABEL_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`Highlight in ${LABEL_COLOR_NAME[color]}`}
              title={LABEL_COLOR_NAME[color]}
              aria-pressed={editor.isActive("highlight", { color })}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                editor.chain().focus().setHighlight({ color }).run();
                setColorsOpen(false);
              }}
              className="inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] hover:bg-sunken aria-pressed:bg-accent-wash"
            >
              <span
                aria-hidden
                className="size-4 rounded-full border border-rule"
                style={{ background: `var(--label-${color})` }}
              />
            </button>
          ))}
          <Button
            variant="ghost"
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              editor.chain().focus().unsetHighlight().run();
              setColorsOpen(false);
            }}
          >
            Remove
          </Button>
        </div>
      ) : linkOpen ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            const value = href.trim();
            if (value)
              editor.chain().focus().extendMarkRange("link").setLink({ href: value }).run();
            else editor.chain().focus().extendMarkRange("link").unsetLink().run();
            setLinkOpen(false);
          }}
        >
          <input
            aria-label="Link address"
            autoFocus
            value={href}
            placeholder="https://"
            onChange={(event) => {
              setHref(event.target.value);
            }}
            className="h-8 w-56 rounded border border-control-rule bg-paper px-2 text-sm"
          />
          <Button type="submit">Apply</Button>
        </form>
      ) : (
        <>
          {button("Bold", <Bold size={15} aria-hidden />, editor.isActive("bold"), () =>
            editor.chain().focus().toggleBold().run(),
          )}
          {button("Italic", <Italic size={15} aria-hidden />, editor.isActive("italic"), () =>
            editor.chain().focus().toggleItalic().run(),
          )}
          {button(
            "Underline",
            <Underline size={15} aria-hidden />,
            editor.isActive("underline"),
            () => editor.chain().focus().toggleUnderline().run(),
          )}
          {button(
            "Strikethrough",
            <Strikethrough size={15} aria-hidden />,
            editor.isActive("strike"),
            () => editor.chain().focus().toggleStrike().run(),
          )}
          {button(
            "Highlight",
            <Highlighter size={15} aria-hidden />,
            editor.isActive("highlight"),
            () => editor.chain().focus().toggleHighlight().run(),
          )}
          {button("Highlight colour", <ChevronDown size={13} aria-hidden />, false, () => {
            setColorsOpen(true);
          })}
          {button("Link", <Link2 size={15} aria-hidden />, editor.isActive("link"), () => {
            setHref(
              typeof editor.getAttributes("link").href === "string"
                ? (editor.getAttributes("link").href as string)
                : "",
            );
            setLinkOpen(true);
          })}
          {button("Rewrite with AI", <Sparkles size={15} aria-hidden />, false, () => {
            setAiOpen(true);
          })}
          <span className="mx-1 h-5 w-px bg-rule" aria-hidden />
          <select
            aria-label="Block type"
            className="h-8 rounded border border-control-rule bg-paper px-1 text-xs"
            value={
              editor.isActive("heading", { level: 2 })
                ? "h2"
                : editor.isActive("heading", { level: 3 })
                  ? "h3"
                  : editor.isActive("blockquote")
                    ? "quote"
                    : "p"
            }
            onChange={(event) => {
              const chain = editor.chain().focus();
              const value = event.target.value;
              if (value === "h2") chain.setHeading({ level: 2 }).run();
              else if (value === "h3") chain.setHeading({ level: 3 }).run();
              else if (value === "quote") chain.toggleBlockquote().run();
              else chain.setParagraph().run();
            }}
          >
            <option value="p">Text</option>
            <option value="h2">Heading</option>
            <option value="h3">Subheading</option>
            <option value="quote">Quote</option>
          </select>
        </>
      )}
    </BubbleMenu>
  );
}

function CheckpointDialog({
  open,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (label: string) => Promise<void>;
}) {
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Save a checkpoint"
      description="A named copy of this scene as it is now, kept in its history."
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void onSave(label.trim()).finally(() => {
            setBusy(false);
            setLabel("");
            onOpenChange(false);
          });
        }}
      >
        <TextField
          label="Name (optional)"
          maxLength={120}
          value={label}
          onChange={(event) => {
            setLabel(event.target.value);
          }}
          placeholder="Before the big rewrite"
        />
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Save checkpoint
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
