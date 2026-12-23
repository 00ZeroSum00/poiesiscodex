"use client";

import {
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  ListPlus,
  MessageSquarePlus,
  Pin,
  RotateCcw,
  Send,
  Square,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/components/ui/cn.ts";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { PreviewResult } from "@/features/ai/context-result.tsx";
import { ModelPicker } from "@/features/ai/model-picker.tsx";
import { PersonaField, usePersonaChoice } from "@/features/ai/persona-picker.tsx";
import { PromptInputFields } from "@/features/ai/prompt-inputs.tsx";
import { promptOptions, useAiSetup, usePreviewRun } from "@/features/ai/use-ai-setup.ts";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { ANSWER_LENGTHS, ANSWER_WORDS_MAX, ANSWER_WORDS_MIN } from "@/shared/ai/answer-length.ts";
import { ExtractDialog } from "@/features/chat/extract-dialog.tsx";
import { SafeMarkdown } from "@/features/chat/safe-markdown.tsx";
import { keepPlace } from "@/features/tabs/keep-place.ts";
import { KeepTabButton } from "@/features/tabs/tab-row.tsx";
import { useWorkingTabs, type TabView } from "@/features/tabs/tabs-context.tsx";
import type { RunDto } from "@/shared/schemas/ai.ts";
import type {
  ChatMessageDto,
  ChatSendResultDto,
  ChatThreadDetailDto,
  ChatThreadDto,
} from "@/shared/schemas/chat.ts";
import {
  CODEX_TYPE_PLURAL,
  CODEX_TYPES,
  type EntrySummaryDto,
  type SnippetSummaryDto,
  type TagDto,
} from "@/shared/schemas/codex.ts";
import type { ContextRequest } from "@/shared/schemas/context.ts";
import { cutShort, runNotice } from "@/shared/text/run-notice.ts";
import type { ExtractSource } from "@/shared/schemas/extract.ts";
import type { StructureDto } from "@/shared/schemas/structure.ts";
import { ResearchPicker, type ChosenPassage } from "@/features/research/research-picker.tsx";

// Workshop chat (WSH-001…008, ADR-098/099). Conversations belong to the novel and to you.
// Every message is previewed before it is sent (what you see is what is sent); answers are
// shown as safe Markdown and never change the manuscript or the Codex.

/** What **Continue** sends, shown in the conversation like any other message. */
const CONTINUE_REQUEST =
  "Continue your last answer from exactly where it stopped. Do not repeat what you already wrote.";

/** How far (px) the end of an answer may be from the bottom of the view and still be followed. */
const FOLLOW_PX = 200;

/** A message to show first. */
export interface ChatPlace {
  threadId: string;
  messageId: string | null;
  archived: boolean;
}

interface SceneOption {
  id: string;
  label: string;
  excluded: boolean;
}

/** A chapter or act that can be added as context: its scenes, in story order. */
interface SceneGroup {
  id: string;
  label: string;
  sceneIds: string[];
}

interface Material {
  scenes: SceneOption[];
  groups: SceneGroup[];
  entries: EntrySummaryDto[];
  snippets: SnippetSummaryDto[];
  tags: TagDto[];
}

function groupsOf(structure: StructureDto, scenes: SceneOption[]): SceneGroup[] {
  const usable = new Set(scenes.filter((s) => !s.excluded).map((s) => s.id));
  const groups: SceneGroup[] = [];
  let chapterNumber = 0;
  structure.acts.forEach((act, actIndex) => {
    const actScenes: string[] = [];
    const chapters: SceneGroup[] = [];
    for (const chapter of act.chapters) {
      chapterNumber++;
      if (act.archivedAt || chapter.archivedAt) continue;
      const ids = chapter.scenes.map((scene) => scene.id).filter((id) => usable.has(id));
      actScenes.push(...ids);
      if (ids.length > 0) {
        chapters.push({
          id: `chapter:${chapter.id}`,
          label: `Chapter: ${chapter.title || `Chapter ${String(chapterNumber)}`}`,
          sceneIds: ids,
        });
      }
    }
    if (act.archivedAt || actScenes.length === 0) return;
    groups.push({
      id: `act:${act.id}`,
      label: `Act: ${act.title || `Act ${String(actIndex + 1)}`}`,
      sceneIds: actScenes,
    });
    groups.push(...chapters);
  });
  return groups;
}

const SCENES_MAX = 50;

function scenesOf(structure: StructureDto): SceneOption[] {
  const options: SceneOption[] = [];
  let chapterNumber = 0;
  for (const act of structure.acts) {
    if (act.archivedAt) continue;
    for (const chapter of act.chapters) {
      chapterNumber++;
      if (chapter.archivedAt) continue;
      chapter.scenes.forEach((scene, index) => {
        if (scene.archivedAt) return;
        options.push({
          id: scene.id,
          label: `${chapter.title || `Chapter ${String(chapterNumber)}`} · ${scene.title || `Scene ${String(index + 1)}`}`,
          excluded: scene.aiExcluded,
        });
      });
    }
  }
  return options;
}

const STATUS_TEXT: Partial<Record<RunDto["status"], string>> = {
  queued: "Waiting for the model…",
  running: "Writing…",
  canceled: "Stopped",
  failed: "Failed",
  interrupted: "Interrupted by a restart",
};

export function ChatPanel({
  novelId,
  compact = false,
  open,
  go,
  show,
}: {
  novelId: string;
  compact?: boolean;
  /** Shows a conversation from outside: each new `ask` shows it once (its working tab). */
  go?: { threadId: string; archived: boolean; ask: number };
  /** In the Workshop: shows another conversation in this panel (for working tabs). */
  show?: NonNullable<TabView["show"]>;
  /** Start in this conversation, at this message (from an entry's Mentions tab). */
  open?: ChatPlace;
}) {
  const toast = useToast();
  const ai = useAiSetup(novelId);
  const persona = usePersonaChoice({
    action: "chat",
    personas: ai.setup?.personas ?? [],
    models: ai.setup?.models ?? [],
    modelId: ai.modelId,
    setModelId: ai.setModelId,
  });
  const flow = usePreviewRun(novelId);
  const { runner } = flow;
  const [threads, setThreads] = useState<ChatThreadDto[] | null>(null);
  const [showArchived, setShowArchived] = useState(go?.archived ?? open?.archived ?? false);
  const [activeId, setActiveId] = useState<string | null>(go?.threadId ?? open?.threadId ?? null);
  const [asked, setAsked] = useState(go?.ask);
  if (go && go.ask !== asked) {
    setAsked(go.ask);
    if (go.archived) setShowArchived(true);
    setActiveId(go.threadId);
  }
  const [detail, setDetail] = useState<ChatThreadDetailDto | null>(null);
  const [material, setMaterial] = useState<Material | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Composer
  // Kept per conversation while the novel is open, so another tab never costs a message.
  const { unsentMessages, setPage, registerView, takePlace, settled, refresh } = useWorkingTabs();
  const composing = activeId ?? "new";
  const [typed, setTyped] = useState(() => ({
    key: composing,
    text: unsentMessages.get(composing) ?? "",
  }));
  const text = typed.key === composing ? typed.text : (unsentMessages.get(composing) ?? "");
  const setText = (value: string) => {
    unsentMessages.set(composing, value);
    setTyped({ key: composing, text: value });
  };
  /** What was typed before there was a conversation belongs to the one that is now shown. */
  const carry = useCallback(
    (to: string) => {
      const waiting = unsentMessages.get("new");
      if (!waiting || unsentMessages.get(to)) return;
      unsentMessages.set(to, waiting);
      unsentMessages.delete("new");
    },
    [unsentMessages],
  );
  const [mode, setMode] = useState<"scene" | "novel_end">("scene");
  const [sceneId, setSceneId] = useState("");
  const [promptId, setPromptId] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [codex, setCodex] = useState<string[]>([]);
  const [codexType, setCodexType] = useState("");
  const [codexTag, setCodexTag] = useState("");
  const [codexCategory, setCodexCategory] = useState("");
  const [codexQuery, setCodexQuery] = useState("");
  const [snippets, setSnippets] = useState<string[]>([]);
  const [research, setResearch] = useState<ChosenPassage[]>([]);
  const [chosenScenes, setChosenScenes] = useState<string[]>([]);
  const [pinnedMessages, setPinnedMessages] = useState<string[]>([]);
  /** "" (automatic), one of ANSWER_LENGTHS, or "custom". */
  const [length, setLength] = useState("");
  const [customWords, setCustomWords] = useState("800");
  /** The message being answered again (regenerate / retry), or null for a new message. */
  const [replyTo, setReplyTo] = useState<string | null>(null);
  /** The preview shown continues an answer that was cut short; the typed message is kept. */
  const [continuing, setContinuing] = useState(false);
  const [renaming, setRenaming] = useState<ChatThreadDto | null>(null);
  const [extractFrom, setExtractFrom] = useState<ExtractSource | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);
  const openAt = useRef(open?.messageId ?? null);

  const loadThreads = useCallback(async () => {
    try {
      const list = await apiFetch<ChatThreadDto[]>(
        `/novels/${novelId}/chat/threads${showArchived ? "?archived=1" : ""}`,
      );
      setThreads(list);
      refresh();
      setActiveId((current) => {
        if (current && list.some((t) => t.id === current)) return current;
        const first = list[0]?.id ?? null;
        if (current === null && first) carry(first);
        return first;
      });
    } catch (caught) {
      setProblem(errorMessage(caught, "Conversations could not be loaded."));
      setThreads([]);
    }
  }, [novelId, showArchived, refresh, carry]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void loadThreads();
  }, [loadThreads]);

  useEffect(() => {
    let live = true;
    void Promise.all([
      apiFetch<StructureDto>(`/novels/${novelId}/structure`),
      apiFetch<EntrySummaryDto[]>(`/novels/${novelId}/codex`),
      apiFetch<SnippetSummaryDto[]>(`/novels/${novelId}/snippets`),
      apiFetch<TagDto[]>("/codex/tags").catch(() => [] as TagDto[]),
    ])
      .then(([structure, entries, snippetList, tags]) => {
        if (!live) return;
        const scenes = scenesOf(structure);
        setMaterial({
          scenes,
          groups: groupsOf(structure, scenes),
          entries: entries.filter((e) => e.aiVisibility !== "never"),
          snippets: snippetList.filter((s) => s.aiVisibility !== "never"),
          tags,
        });
        setSceneId(
          (current) => current || ([...scenes].reverse().find((s) => !s.excluded)?.id ?? ""),
        );
      })
      .catch(() => {
        if (live) setMaterial({ scenes: [], groups: [], entries: [], snippets: [], tags: [] });
      });
    return () => {
      live = false;
    };
  }, [novelId]);

  const loadDetail = useCallback(async (id: string) => {
    try {
      setDetail(await apiFetch<ChatThreadDetailDto>(`/chat/threads/${id}`));
    } catch (caught) {
      setProblem(errorMessage(caught, "The conversation could not be loaded."));
    }
  }, []);

  useEffect(() => {
    if (!activeId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- no thread chosen
      setDetail(null);
      return;
    }
    void loadDetail(activeId);
  }, [activeId, loadDetail]);

  // A finished answer: show the stored state (and the thread's new title).
  const liveRun = runner.run;
  const liveDone = liveRun !== null && !runner.active;
  useEffect(() => {
    if (!liveDone || !activeId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- refresh after the run ends
    void loadDetail(activeId);
    void loadThreads();
  }, [liveDone, activeId, loadDetail, loadThreads]);

  // A new message or answer: its end goes to the bottom of the view, so the text above it shows
  // ("nearest" would put it at the top edge after Send, with the answer out of sight above).
  // Opened from a mention: that message is shown first instead.
  useEffect(() => {
    const target = openAt.current && document.getElementById(`chat-message-${openAt.current}`);
    if (target) {
      openAt.current = null;
      target.scrollIntoView({ block: "start" });
      target.focus({ preventScroll: true });
      return;
    }
    bottom.current?.scrollIntoView({ block: "end" });
  }, [detail?.messages.length]);
  // The Workshop's conversation can be a working tab (ADR-151); beside a page it isn't in front.
  const inFront = !compact;
  const shownId = detail?.thread.id ?? null;
  useEffect(() => {
    if (!inFront) return;
    setPage(activeId ? { kind: "chat", id: activeId } : null);
    return () => {
      setPage(null);
    };
  }, [inFront, activeId, setPage]);
  useEffect(() => {
    if (!inFront) return;
    return registerView("chat", {
      ...(show ? { show } : {}),
      place: (item) => {
        const main = document.getElementById("project-main");
        return main && main.clientHeight > 0 && item.id === shownId
          ? { top: main.scrollTop }
          : null;
      },
    });
  }, [inFront, registerView, shownId, show]);
  useEffect(() => {
    if (!inFront || !shownId) return;
    const place = takePlace({ kind: "chat", id: shownId });
    if (!place) return;
    return keepPlace({
      scroller: () => document.getElementById("project-main"),
      target: () => place.top ?? 0,
      onDone: settled,
    });
  }, [inFront, shownId, takePlace, settled]);
  // While it is written, and when its notice appears: follow only if its end is close by, so
  // scrolling away to read is never undone.
  useEffect(() => {
    const below = (bottom.current?.getBoundingClientRect().top ?? 0) - window.innerHeight;
    if (below > -FOLLOW_PX && below < FOLLOW_PX) bottom.current?.scrollIntoView({ block: "end" });
  }, [liveRun?.output.length, liveDone]);

  const options = promptOptions(ai.setup, "chat");
  const activePrompt =
    ai.setup?.prompts.find((p) => p.id === (promptId || options.defaultId)) ?? null;

  const categories = useMemo(
    () =>
      [...new Set((material?.entries ?? []).map((e) => e.category).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [material],
  );
  const shownEntries = (material?.entries ?? []).filter(
    (e) =>
      (!codexType || e.type === codexType) &&
      (!codexTag || e.tagIds.includes(codexTag)) &&
      (!codexCategory || e.category === codexCategory) &&
      (!codexQuery.trim() ||
        [e.name, ...e.aliases].some((n) =>
          n.toLowerCase().includes(codexQuery.trim().toLowerCase()),
        )),
  );

  /** Adds a chapter's or act's scenes; in scene mode only those up to the chosen point. */
  const addGroup = (groupId: string) => {
    const group = material?.groups.find((g) => g.id === groupId);
    if (!group || !material) return;
    const order = new Map(material.scenes.map((s, i) => [s.id, i]));
    const limit = mode === "scene" ? (order.get(sceneId) ?? -1) : Number.POSITIVE_INFINITY;
    const allowed = group.sceneIds.filter((id) => (order.get(id) ?? 0) <= limit);
    const next = [...new Set([...chosenScenes, ...allowed])].slice(0, SCENES_MAX);
    const added = next.length - chosenScenes.length;
    const later = group.sceneIds.length - allowed.length;
    setChosenScenes(next);
    flow.reset();
    const notes = [
      `${String(added)} scene${added === 1 ? "" : "s"} added`,
      ...(later > 0
        ? [`${String(later)} after the chosen point left out (choose the whole novel to use them)`]
        : []),
      ...(allowed.length > added && next.length === SCENES_MAX
        ? [`at most ${String(SCENES_MAX)} scenes can be chosen`]
        : []),
    ];
    toast.show({ title: group.label, description: `${notes.join("; ")}.` });
  };

  // Assistant answers grouped by the message they answer; the selected one is shown.
  const answers = useMemo(() => {
    const map = new Map<string, ChatMessageDto[]>();
    for (const m of detail?.messages ?? []) {
      if (m.role !== "assistant" || !m.replyToId) continue;
      map.set(m.replyToId, [...(map.get(m.replyToId) ?? []), m]);
    }
    return map;
  }, [detail]);
  const userMessages = (detail?.messages ?? []).filter((m) => m.role === "user");
  const lastUser = userMessages[userMessages.length - 1] ?? null;
  const archived = (detail?.thread.archivedAt ?? null) !== null;

  const words =
    length === "custom"
      ? Number(customWords)
      : (ANSWER_LENGTHS.find((l) => l.value === length)?.words ?? null);
  const wordsWrong =
    words !== null &&
    !(Number.isInteger(words) && words >= ANSWER_WORDS_MIN && words <= ANSWER_WORDS_MAX);

  const bodyFor = (
    threadId: string,
    answering: ChatMessageDto | null,
    cut: ChatMessageDto | null,
  ): ContextRequest | null => {
    if (!ai.modelId) return null;
    return {
      task: "chat",
      mode,
      sceneId: mode === "scene" ? sceneId || null : null,
      modelId: ai.modelId,
      promptId: promptId || null,
      personaId: persona.personaId || null,
      request: cut ? CONTINUE_REQUEST : answering ? answering.content : text,
      inputs,
      codex,
      snippets,
      research: research.map((r) => r.id),
      scenes: chosenScenes,
      answerWords: words,
      thread: {
        id: threadId,
        replyTo: answering?.id ?? null,
        // The answer being continued is always sent: the model needs it to go on.
        messages: cut ? [...new Set([...pinnedMessages, cut.id])] : pinnedMessages,
      },
    };
  };

  const preview = async (answering: ChatMessageDto | null, cut: ChatMessageDto | null = null) => {
    setProblem(null);
    if (!ai.modelId) {
      setProblem("Choose a model. Add one in Settings → AI if the list is empty.");
      return;
    }
    if (!answering && !cut && !text.trim()) return;
    if (wordsWrong) {
      setProblem(
        `Answer length: a whole number of words from ${String(ANSWER_WORDS_MIN)} to ${ANSWER_WORDS_MAX.toLocaleString("en-US")}.`,
      );
      return;
    }
    let threadId = activeId;
    if (!threadId) {
      try {
        const created = await apiFetch<ChatThreadDto>(`/novels/${novelId}/chat/threads`, {
          method: "POST",
          body: {},
        });
        threadId = created.id;
        carry(created.id);
        setActiveId(created.id);
        await loadThreads();
      } catch (caught) {
        setProblem(errorMessage(caught, "The conversation could not be started."));
        return;
      }
    }
    setReplyTo(answering?.id ?? null);
    setContinuing(cut !== null);
    const body = bodyFor(threadId, answering, cut);
    if (body) await flow.doPreview(body);
  };

  const send = async () => {
    if (!activeId) return;
    const result = await flow.doRun<ChatSendResultDto>({
      path: `/chat/threads/${activeId}/send`,
      runOf: (r) => r.assistantMessage.run,
    });
    if (!result) return;
    if (!replyTo && !continuing) {
      unsentMessages.delete(activeId);
      setText("");
    }
    setReplyTo(null);
    setContinuing(false);
    flow.reset();
    // Keep following the new answer (reset clears the run shown).
    if (result.assistantMessage.run) runner.follow(result.assistantMessage.run.id);
    await loadDetail(activeId);
  };

  const cancelPreview = () => {
    flow.reset();
    setReplyTo(null);
    setContinuing(false);
  };

  const select = async (message: ChatMessageDto) => {
    try {
      setDetail(
        await apiFetch<ChatThreadDetailDto>(`/chat/messages/${message.id}/select`, {
          method: "POST",
        }),
      );
    } catch (caught) {
      setProblem(errorMessage(caught));
    }
  };

  const patchThread = async (thread: ChatThreadDto, patch: Record<string, unknown>) => {
    try {
      await apiFetch(`/chat/threads/${thread.id}`, {
        method: "PATCH",
        body: { expectedVersion: thread.version, ...patch },
      });
      await loadThreads();
      if (thread.id === activeId) await loadDetail(thread.id);
    } catch (caught) {
      setProblem(errorMessage(caught));
    }
  };

  const deleteThread = async (thread: ChatThreadDto) => {
    try {
      await apiFetch(`/chat/threads/${thread.id}`, {
        method: "DELETE",
        body: { expectedVersion: thread.version },
      });
      if (thread.id === activeId) setActiveId(null);
      toast.show({ title: "Conversation deleted", tone: "ok" });
      await loadThreads();
    } catch (caught) {
      setProblem(errorMessage(caught));
    }
  };

  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  const thread = detail?.thread ?? null;
  const pv = flow.preview;
  const contextCount =
    codex.length + snippets.length + research.length + chosenScenes.length + pinnedMessages.length;

  const threadList = (
    <nav aria-label="Conversations" className="flex min-w-0 flex-col gap-2">
      <Button
        icon={<MessageSquarePlus size={16} aria-hidden />}
        onClick={() => {
          setActiveId(null);
          flow.reset();
        }}
      >
        New conversation
      </Button>
      {threads === null ? (
        <p className="text-sm text-ink-muted">Loading…</p>
      ) : threads.length === 0 ? (
        <p className="text-sm text-ink-muted">No conversations yet.</p>
      ) : compact ? (
        <SelectField
          label="Conversation"
          value={activeId ?? ""}
          onChange={(e) => {
            setActiveId(e.target.value || null);
          }}
          options={[
            { value: "", label: "New conversation" },
            ...threads.map((t) => ({
              value: t.id,
              label: `${t.pinned ? "Pinned · " : ""}${t.title || "New conversation"}${t.archivedAt ? " (archived)" : ""}`,
            })),
          ]}
        />
      ) : (
        <ul className="flex flex-col gap-1">
          {threads.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                aria-current={t.id === activeId ? "true" : undefined}
                onClick={() => {
                  setActiveId(t.id);
                  flow.reset();
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-sunken aria-[current=true]:bg-accent-wash"
              >
                {t.pinned ? <Pin size={12} aria-label="Pinned" /> : null}
                <span className="min-w-0 flex-1 truncate">{t.title || "New conversation"}</span>
                {t.archivedAt ? <span className="text-xs text-ink-muted">archived</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="flex items-center gap-2 text-xs text-ink-muted">
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(e) => {
            setShowArchived(e.target.checked);
          }}
        />
        Show archived
      </label>
    </nav>
  );

  return (
    <div
      className={
        compact
          ? "flex min-w-0 flex-col gap-3 text-sm"
          : "grid gap-6 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]"
      }
    >
      {threadList}
      <section aria-label="Conversation" className="flex min-w-0 flex-col gap-3">
        {thread && (
          <div className="flex flex-col gap-1">
            <h2 className="min-w-0 truncate font-semibold">{thread.title || "New conversation"}</h2>
            <div role="group" aria-label="Conversation actions" className="flex flex-wrap gap-1">
              <KeepTabButton item={{ kind: "chat", id: thread.id }} what="chat" />
              <Button
                variant="ghost"
                onClick={() => {
                  setRenaming(thread);
                }}
              >
                Rename
              </Button>
              <Button
                variant="ghost"
                aria-pressed={thread.pinned}
                icon={<Pin size={14} aria-hidden />}
                onClick={() => void patchThread(thread, { pinned: !thread.pinned })}
              >
                {thread.pinned ? "Unpin" : "Pin"}
              </Button>
              <Button
                variant="ghost"
                onClick={() => void patchThread(thread, { archived: !archived })}
              >
                {archived ? "Restore" : "Archive"}
              </Button>
              <a
                href={`/api/v1/chat/threads/${thread.id}/export`}
                download
                className="inline-flex items-center rounded-[var(--radius-control)] px-3 py-1.5 font-medium hover:bg-sunken"
              >
                Export
              </a>
              <ConfirmDialog
                trigger={(open) => (
                  <Button variant="ghost" onClick={open}>
                    Delete
                  </Button>
                )}
                title="Delete this conversation?"
                description="The conversation is deleted for good. Your manuscript and Codex are not affected."
                confirmLabel="Delete conversation"
                danger
                onConfirm={() => deleteThread(thread)}
              />
            </div>
          </div>
        )}

        <ol aria-label="Messages" className="flex flex-col gap-3">
          {(detail?.messages ?? [])
            .filter((m) => m.role === "user")
            .map((m) => {
              const replies = answers.get(m.id) ?? [];
              const shown = replies.find((r) => r.selected) ?? replies[replies.length - 1] ?? null;
              const index = shown ? replies.indexOf(shown) : -1;
              const run =
                shown?.run && liveRun && liveRun.id === shown.run.id
                  ? liveRun
                  : (shown?.run ?? null);
              const busy = run !== null && (run.status === "queued" || run.status === "running");
              const isLast = m.id === lastUser?.id;
              return (
                <li
                  key={m.id}
                  id={`chat-message-${m.id}`}
                  tabIndex={-1}
                  className="flex scroll-mt-4 flex-col gap-2"
                >
                  <div className="self-end rounded-[var(--radius-panel)] bg-accent-wash px-3 py-2 whitespace-pre-wrap">
                    <span className="sr-only">You: </span>
                    {m.content}
                  </div>
                  <div className="rounded-[var(--radius-panel)] border border-rule px-3 py-2">
                    {!shown ? (
                      <p className="text-ink-muted">No answer yet.</p>
                    ) : !run ? (
                      <p className="text-ink-muted">This answer is no longer available.</p>
                    ) : (
                      <>
                        <p className="mb-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                          <span>{run.modelName}</span>
                          {STATUS_TEXT[run.status] ? (
                            <span>· {STATUS_TEXT[run.status]}</span>
                          ) : null}
                          {replies.length > 1 ? (
                            <span className="ml-auto flex items-center gap-1">
                              <button
                                type="button"
                                aria-label="Previous answer"
                                disabled={index <= 0}
                                onClick={() => {
                                  const prev = replies[index - 1];
                                  if (prev) void select(prev);
                                }}
                                className="rounded p-0.5 hover:bg-sunken disabled:opacity-40"
                              >
                                <ChevronLeft size={14} aria-hidden />
                              </button>
                              Answer {index + 1} of {replies.length}
                              <button
                                type="button"
                                aria-label="Next answer"
                                disabled={index >= replies.length - 1}
                                onClick={() => {
                                  const next = replies[index + 1];
                                  if (next) void select(next);
                                }}
                                className="rounded p-0.5 hover:bg-sunken disabled:opacity-40"
                              >
                                <ChevronRight size={14} aria-hidden />
                              </button>
                            </span>
                          ) : null}
                        </p>
                        <div aria-live={busy ? "polite" : undefined} data-testid="chat-answer">
                          {run.output ? (
                            <SafeMarkdown text={run.output} />
                          ) : (
                            <p className="text-ink-muted">{busy ? "Waiting for the model…" : ""}</p>
                          )}
                        </div>
                        {!busy && runNotice(run) ? (
                          <p role="status" className="mt-2 text-warn">
                            {runNotice(run)}
                            {isLast && !archived && cutShort(run)
                              ? " Press Continue for the rest."
                              : ""}
                          </p>
                        ) : null}
                        {run.errorMessage && (
                          <p role="alert" className="mt-1 text-danger">
                            {run.errorMessage}
                          </p>
                        )}
                      </>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1">
                      {busy && (
                        <Button
                          variant="ghost"
                          icon={<Square size={14} aria-hidden />}
                          onClick={() => void runner.stop()}
                        >
                          Stop
                        </Button>
                      )}
                      {isLast && !archived && shown && run && !busy && cutShort(run) ? (
                        <Button
                          icon={<ArrowDown size={14} aria-hidden />}
                          onClick={() => void preview(null, shown)}
                        >
                          Continue
                        </Button>
                      ) : null}
                      {run?.output ? (
                        <Button
                          variant="ghost"
                          icon={<Copy size={14} aria-hidden />}
                          onClick={() => {
                            void navigator.clipboard.writeText(run.output).then(() => {
                              toast.show({ title: "Copied.", tone: "ok" });
                            });
                          }}
                        >
                          Copy
                        </Button>
                      ) : null}
                      {shown && run?.output && !busy ? (
                        <Button
                          variant="ghost"
                          icon={<ListPlus size={14} aria-hidden />}
                          onClick={() => {
                            setExtractFrom({ kind: "chat_message", id: shown.id });
                          }}
                        >
                          Extract…
                        </Button>
                      ) : null}
                      {isLast && !busy && !archived && (
                        <Button
                          variant="ghost"
                          icon={<RotateCcw size={14} aria-hidden />}
                          onClick={() => void preview(m)}
                        >
                          {shown ? "Another answer" : "Answer again"}
                        </Button>
                      )}
                      {[m, shown].map((item) =>
                        item ? (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={pinnedMessages.includes(item.id)}
                            onClick={() => {
                              setPinnedMessages(toggle(pinnedMessages, item.id));
                              flow.reset();
                            }}
                            className="rounded px-2 text-xs text-ink-muted hover:bg-sunken aria-pressed:bg-accent-wash aria-pressed:text-ink"
                          >
                            {item.role === "user"
                              ? "Always send my message"
                              : "Always send this answer"}
                          </button>
                        ) : null,
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
        </ol>
        <div ref={bottom} />

        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}
        {ai.error && (
          <p role="alert" className="text-danger">
            {ai.error}
          </p>
        )}

        {archived ? (
          <p className="text-ink-muted">This conversation is archived. Restore it to continue.</p>
        ) : (
          <form
            aria-label="New message"
            className={cn(
              "flex flex-col gap-2",
              (detail?.messages.length ?? 0) > 0 && "border-t border-rule pt-3",
            )}
            onSubmit={(event) => {
              event.preventDefault();
              void preview(null);
            }}
          >
            <TextAreaField
              label="Message"
              rows={compact ? 3 : 4}
              maxLength={8000}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (!replyTo) flow.reset();
              }}
              placeholder="Ask about your story…"
            />
            {/* Always shown, so the composer doesn't shift when the personas arrive. */}
            <PersonaField
              personas={ai.setup?.personas ?? []}
              value={persona.personaId}
              notice={persona.notice}
              onChange={(id) => {
                persona.choose(id);
                if (!replyTo) flow.reset();
              }}
            />
            <div className="flex flex-wrap items-end gap-2">
              <SelectField
                label="Answer length"
                value={length}
                onChange={(e) => {
                  setLength(e.target.value);
                  if (!replyTo) flow.reset();
                }}
                options={[
                  { value: "", label: "Automatic" },
                  ...ANSWER_LENGTHS.map((l) => ({ value: l.value, label: l.label })),
                  { value: "custom", label: "A number of words…" },
                ]}
              />
              {length === "custom" ? (
                <TextField
                  label="Words"
                  inputMode="numeric"
                  maxLength={5}
                  value={customWords}
                  aria-invalid={wordsWrong}
                  onChange={(e) => {
                    setCustomWords(e.target.value.trim());
                    if (!replyTo) flow.reset();
                  }}
                />
              ) : null}
            </div>
            <details className="rounded border border-rule p-2">
              <summary className="cursor-pointer">
                Context and model{contextCount > 0 ? ` (${String(contextCount)} chosen)` : ""}
              </summary>
              <div className="mt-2 flex flex-col gap-3">
                {ai.setup && (
                  <ModelPicker
                    models={ai.setup.models}
                    collections={ai.setup.collections}
                    value={ai.modelId}
                    onChange={(id) => {
                      ai.setModelId(id);
                      flow.reset();
                    }}
                  />
                )}
                <SelectField
                  label="Prompt"
                  value={promptId}
                  onChange={(e) => {
                    setPromptId(e.target.value);
                    setInputs({});
                    flow.reset();
                  }}
                  options={[
                    { value: "", label: `Default — ${options.defaultName}` },
                    ...options.choices.map((p) => ({
                      value: p.id,
                      label: `${p.name}${p.builtIn ? " (built in)" : ` (${p.scopeLabel})`}`,
                    })),
                  ]}
                />
                <PromptInputFields
                  inputs={activePrompt?.current.inputs ?? []}
                  values={inputs}
                  onChange={(values) => {
                    setInputs(values);
                    flow.reset();
                  }}
                />
                <SelectField
                  label="Story so far"
                  value={mode}
                  onChange={(e) => {
                    setMode(e.target.value as "scene" | "novel_end");
                    flow.reset();
                  }}
                  options={[
                    { value: "scene", label: "Up to a scene" },
                    { value: "novel_end", label: "The whole novel (includes spoilers)" },
                  ]}
                />
                {mode === "scene" && (
                  <SelectField
                    label="Up to"
                    value={sceneId}
                    onChange={(e) => {
                      setSceneId(e.target.value);
                      flow.reset();
                    }}
                    options={
                      (material?.scenes.length ?? 0) === 0
                        ? [{ value: "", label: "No scenes yet" }]
                        : (material?.scenes ?? []).map((s) => ({
                            value: s.id,
                            label: s.excluded ? `${s.label} (excluded from AI)` : s.label,
                          }))
                    }
                    hint="Codex entries as they stand at this scene; later scenes are not used."
                  />
                )}
                {(material?.groups.length ?? 0) > 0 ? (
                  <SelectField
                    label="Add a whole chapter or act"
                    value=""
                    onChange={(e) => {
                      addGroup(e.target.value);
                    }}
                    options={[
                      { value: "", label: "Choose…" },
                      ...(material?.groups ?? []).map((g) => ({
                        value: g.id,
                        label: `${g.label} (${String(g.sceneIds.length)} scene${g.sceneIds.length === 1 ? "" : "s"})`,
                      })),
                    ]}
                    hint={
                      mode === "scene"
                        ? "Only scenes up to the chosen point are added."
                        : "Its scenes are added to the list below."
                    }
                  />
                ) : null}
                <ChoiceList
                  legend="Scenes to include"
                  items={(material?.scenes ?? [])
                    .filter((s) => !s.excluded)
                    .map((s) => ({ id: s.id, label: s.label }))}
                  chosen={chosenScenes}
                  onToggle={(id) => {
                    setChosenScenes(toggle(chosenScenes, id));
                    flow.reset();
                  }}
                />
                <fieldset className="flex flex-col gap-2">
                  <legend className="font-medium">Find Codex entries</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <TextField
                      label="Name or alias"
                      value={codexQuery}
                      onChange={(e) => {
                        setCodexQuery(e.target.value);
                      }}
                    />
                    <SelectField
                      label="Type"
                      value={codexType}
                      onChange={(e) => {
                        setCodexType(e.target.value);
                      }}
                      options={[
                        { value: "", label: "All types" },
                        ...CODEX_TYPES.map((t) => ({ value: t, label: CODEX_TYPE_PLURAL[t] })),
                      ]}
                    />
                    <SelectField
                      label="Tag"
                      value={codexTag}
                      onChange={(e) => {
                        setCodexTag(e.target.value);
                      }}
                      options={[
                        { value: "", label: "Any tag" },
                        ...(material?.tags ?? []).map((t) => ({ value: t.id, label: t.name })),
                      ]}
                    />
                    <SelectField
                      label="Category"
                      value={codexCategory}
                      onChange={(e) => {
                        setCodexCategory(e.target.value);
                      }}
                      options={[
                        { value: "", label: "Any category" },
                        ...categories.map((c) => ({ value: c, label: c })),
                      ]}
                    />
                  </div>
                  {shownEntries.length > 0 &&
                  shownEntries.length < (material?.entries.length ?? 0) ? (
                    <Button
                      variant="ghost"
                      className="self-start"
                      onClick={() => {
                        setCodex([...new Set([...codex, ...shownEntries.map((e) => e.id)])]);
                        flow.reset();
                      }}
                    >
                      Choose all {shownEntries.length} shown
                    </Button>
                  ) : null}
                </fieldset>
                <ChoiceList
                  legend="Codex entries to include"
                  items={shownEntries.map((e) => ({
                    id: e.id,
                    label: e.aiVisibility === "manual" ? `${e.name} (only when chosen)` : e.name,
                  }))}
                  chosen={codex}
                  onToggle={(id) => {
                    setCodex(toggle(codex, id));
                    flow.reset();
                  }}
                />
                <ChoiceList
                  legend="Musings to include"
                  items={(material?.snippets ?? []).map((s) => ({ id: s.id, label: s.title }))}
                  chosen={snippets}
                  onToggle={(id) => {
                    setSnippets(toggle(snippets, id));
                    flow.reset();
                  }}
                />
                <ResearchPicker
                  novelId={novelId}
                  chosen={research}
                  onChange={(next) => {
                    setResearch(next);
                    flow.reset();
                  }}
                />
                <p className="text-xs text-ink-muted">
                  Chosen items are always sent; if they don’t fit, the preview says so. Earlier
                  messages are sent newest first while they fit.
                </p>
              </div>
            </details>

            {pv ? (
              <div className="flex flex-col gap-2 rounded border border-rule p-2">
                <p className="font-medium">
                  {continuing
                    ? "Continue the last answer?"
                    : replyTo
                      ? "Answer the last message again?"
                      : "Ready to send"}
                </p>
                {pv.issues
                  .filter((i) => i.blocking)
                  .map((i) => (
                    <p key={i.message} role="alert" className="text-danger">
                      {i.message}
                    </p>
                  ))}
                <p className="text-xs text-ink-muted">
                  {
                    pv.manifest.filter((m) => m.status === "included" || m.status === "truncated")
                      .length
                  }{" "}
                  sources · about {pv.budget.estimate.toLocaleString()} of{" "}
                  {(pv.budget.contextToUse - pv.budget.reservedOutput).toLocaleString()} tokens ·{" "}
                  {pv.model.name} ({pv.model.location === "cloud" ? "cloud" : "local"})
                  {pv.persona && ` · ${pv.persona.name}`} · answer up to{" "}
                  {pv.budget.reservedOutput.toLocaleString()} tokens
                  {words !== null && !wordsWrong
                    ? `, asked for about ${words.toLocaleString()} words`
                    : ""}
                </p>
                <details>
                  <summary className="cursor-pointer text-xs">
                    Show exactly what will be sent
                  </summary>
                  <div className="mt-2">
                    <PreviewResult preview={pv} />
                  </div>
                </details>
                {flow.cloud && (
                  <label className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={flow.confirmCloud}
                      onChange={(e) => {
                        flow.setConfirmCloud(e.target.checked);
                      }}
                    />
                    <span>
                      I agree to send this to {pv.model.providerName}, outside this computer.
                    </span>
                  </label>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    icon={<Send size={14} aria-hidden />}
                    disabled={!flow.canRun}
                    busy={flow.starting}
                    onClick={() => void send()}
                  >
                    Send
                  </Button>
                  <Button variant="ghost" onClick={cancelPreview}>
                    Back
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  busy={flow.previewing}
                  disabled={!text.trim() || runner.active}
                >
                  Preview and send
                </Button>
              </div>
            )}
            {flow.problem && (
              <p role="alert" className="text-danger">
                {flow.problem}
              </p>
            )}
          </form>
        )}
      </section>

      <ExtractDialog
        novelId={novelId}
        source={extractFrom}
        onClose={() => {
          setExtractFrom(null);
        }}
      />
      <RenameDialog
        thread={renaming}
        onClose={() => {
          setRenaming(null);
        }}
        onSave={async (thread, title) => {
          await patchThread(thread, { title });
        }}
      />
    </div>
  );
}

function ChoiceList({
  legend,
  items,
  chosen,
  onToggle,
}: {
  legend: string;
  items: { id: string; label: string }[];
  chosen: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <fieldset>
      <legend className="font-medium">
        {legend}
        {chosen.length > 0 ? ` (${String(chosen.length)})` : ""}
      </legend>
      {items.length === 0 ? (
        <p className="text-xs text-ink-muted">None.</p>
      ) : (
        <ul className="max-h-36 overflow-y-auto">
          {items.map((item) => (
            <li key={item.id}>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={chosen.includes(item.id)}
                  onChange={() => {
                    onToggle(item.id);
                  }}
                />
                {item.label}
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

function RenameDialog({
  thread,
  onClose,
  onSave,
}: {
  thread: ChatThreadDto | null;
  onClose: () => void;
  onSave: (thread: ChatThreadDto, title: string) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start from the current title
    setTitle(thread?.title ?? "");
  }, [thread]);
  return (
    <Dialog
      open={thread !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Rename conversation"
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!thread) return;
          setBusy(true);
          void onSave(thread, title.trim()).finally(() => {
            setBusy(false);
            onClose();
          });
        }}
      >
        <TextField
          label="Title"
          maxLength={200}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
