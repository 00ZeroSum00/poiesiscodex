"use client";

import {
  draggable,
  dropTargetForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronDown,
  FileText,
  List,
  MessageSquare,
  PanelTop,
  Plus,
  StickyNote,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/components/ui/cn.ts";
import { Dialog } from "@/components/ui/dialog.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { useWorkingTabs } from "@/features/tabs/tabs-context.tsx";
import {
  neighbour,
  sameTab,
  TAB_KIND_LABEL,
  tabKey,
  type TabItem,
  type TabKind,
  type WorkingTab,
} from "@/shared/tabs.ts";

// The row of working tabs above a novel's page (UI-016, ADR-151); below 768 px one button that
// opens the same tabs as a list. Links with a close button rather than ARIA tabs: each has two
// actions, and what they show is the page itself.

const ICON: Record<TabKind, typeof FileText> = {
  scene: FileText,
  entry: BookOpen,
  musing: StickyNote,
  chat: MessageSquare,
};

const UNTITLED: Record<TabKind, string> = {
  scene: "Untitled scene",
  entry: "Codex entry",
  musing: "Musing",
  chat: "New conversation",
};

function useTitles() {
  const { info } = useWorkingTabs();
  return (item: TabItem) => {
    const found = info.get(tabKey(item));
    return {
      title: found?.title || (found ? UNTITLED[item.kind] : TAB_KIND_LABEL[item.kind]),
      detail: found?.detail ?? "",
    };
  };
}

/** Gives what is on screen a tab, or takes it away again. */
export function KeepTabButton({ item, what }: { item: TabItem; what: string }) {
  const { has, keep, close } = useWorkingTabs();
  const kept = has(item);
  return (
    <IconButton
      label={`Keep this ${what} in a tab`}
      aria-pressed={kept}
      icon={<PanelTop size={16} aria-hidden />}
      className="aria-pressed:bg-accent-wash"
      onClick={() => {
        if (kept) void close(item, { stay: true });
        else keep(item);
      }}
    />
  );
}

export function TabRow() {
  const { tabs, front, shown, has, open, keep } = useWorkingTabs();
  const titleOf = useTitles();
  const [listOpen, setListOpen] = useState(false);
  const [said, setSaid] = useState("");
  if (tabs.length === 0) return null;
  const current = tabs.find((tab) => sameTab(tab, front)) ?? null;
  const candidate = shown.find((item) => !has(item)) ?? null;
  const add = candidate ? (
    <IconButton
      label={`Keep this ${TAB_KIND_LABEL[candidate.kind].replace(/^[SMC](?!odex)/, (c) => c.toLowerCase())} in a tab`}
      icon={<Plus size={16} aria-hidden />}
      className="shrink-0"
      onClick={() => {
        keep(candidate);
      }}
    />
  ) : null;
  return (
    <nav
      aria-label="Working tabs"
      className="flex h-10 shrink-0 items-center gap-1 border-b border-rule bg-surface px-2"
    >
      <span role="status" className="sr-only">
        {said}
      </span>
      <ul className="hidden min-w-0 items-center gap-1 self-stretch overflow-x-auto px-1 md:flex">
        {tabs.map((tab, index) => (
          <Tab key={tabKey(tab)} tab={tab} index={index} say={setSaid} />
        ))}
      </ul>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setListOpen(true);
        }}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-control)] border border-rule bg-paper px-2 text-left md:hidden"
      >
        <span className="shrink-0 font-medium">
          {tabs.length} {tabs.length === 1 ? "tab" : "tabs"}
        </span>
        <span className="min-w-0 flex-1 truncate text-ink-muted">
          {current ? titleOf(current).title : ""}
        </span>
        <ChevronDown size={14} aria-hidden className="shrink-0" />
      </button>
      {add}
      <span className="ml-auto hidden shrink-0 md:block">
        <IconButton
          label="List of tabs"
          icon={<List size={16} aria-hidden />}
          onClick={() => {
            setListOpen(true);
          }}
        />
      </span>
      <Dialog open={listOpen} onOpenChange={setListOpen} title="Working tabs">
        <TabList
          say={setSaid}
          onOpen={(tab) => {
            setListOpen(false);
            // After the dialog has given focus back, so the text can take it.
            setTimeout(() => void open(tab), 50);
          }}
          onEmpty={() => {
            setListOpen(false);
          }}
        />
      </Dialog>
    </nav>
  );
}

function focusTab(item: TabItem | null) {
  if (!item) return;
  setTimeout(() => {
    // Only when closing left the keyboard nowhere.
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>(`[data-tab="${tabKey(item)}"]`)?.focus();
  }, 50);
}

interface DragData extends Record<string, unknown> {
  workingTab: string;
}

function Tab({ tab, index, say }: { tab: WorkingTab; index: number; say: (text: string) => void }) {
  const { tabs, front, open, close, move } = useWorkingTabs();
  const { title, detail } = useTitles()(tab);
  const ref = useRef<HTMLLIElement | null>(null);
  const [edge, setEdge] = useState<"before" | "after" | null>(null);
  const [dragging, setDragging] = useState(false);
  const active = sameTab(tab, front);
  const key = tabKey(tab);
  const Icon = ICON[tab.kind];

  const latest = useRef({ tabs, move });
  useEffect(() => {
    latest.current = { tabs, move };
  }, [tabs, move]);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const edgeAt = (x: number) => {
      const box = element.getBoundingClientRect();
      return x < box.left + box.width / 2 ? "before" : "after";
    };
    return combine(
      draggable({
        element,
        getInitialData: (): DragData => ({ workingTab: key }),
        onDragStart: () => {
          setDragging(true);
        },
        onDrop: () => {
          setDragging(false);
        },
      }),
      dropTargetForElements({
        element,
        canDrop: ({ source }) =>
          typeof source.data.workingTab === "string" && source.data.workingTab !== key,
        onDrag: ({ location }) => {
          setEdge(edgeAt(location.current.input.clientX));
        },
        onDragLeave: () => {
          setEdge(null);
        },
        onDrop: ({ source, location }) => {
          setEdge(null);
          const all = latest.current.tabs;
          const moved = all.find((item) => tabKey(item) === source.data.workingTab);
          if (!moved) return;
          const at = all.filter((item) => item !== moved).findIndex((item) => tabKey(item) === key);
          latest.current.move(
            moved,
            edgeAt(location.current.input.clientX) === "before" ? at : at + 1,
          );
        },
      }),
    );
  }, [key]);

  // Keep the tab in front in view when there are more than fit.
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  const closeIt = () => {
    const next = neighbour(tabs, tab);
    void close(tab);
    focusTab(next);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Delete") {
      event.preventDefault();
      closeIt();
      return;
    }
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step || !event.ctrlKey || !event.shiftKey) return;
    event.preventDefault();
    const to = index + step;
    if (to < 0 || to >= tabs.length) return;
    move(tab, to);
    say(`${title} is now tab ${String(to + 1)} of ${String(tabs.length)}`);
  };

  return (
    <li
      ref={ref}
      className={cn(
        "relative flex h-8 max-w-56 min-w-28 shrink-0 items-center rounded-[var(--radius-control)] border",
        active
          ? "border-accent bg-paper text-ink"
          : "border-transparent text-ink-muted hover:bg-sunken hover:text-ink",
        dragging && "opacity-50",
      )}
    >
      <button
        type="button"
        data-tab={key}
        aria-current={active ? "page" : undefined}
        aria-keyshortcuts="Delete Control+Shift+ArrowLeft Control+Shift+ArrowRight"
        title={detail ? `${title} · ${detail}` : title}
        onClick={() => void open(tab)}
        onAuxClick={(event) => {
          if (event.button === 1) closeIt();
        }}
        onKeyDown={onKeyDown}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[var(--radius-control)] pl-2 text-left"
      >
        <Icon size={14} aria-hidden className="shrink-0" />
        <span className="sr-only">{TAB_KIND_LABEL[tab.kind]}: </span>
        <span className="truncate">{title}</span>
      </button>
      <button
        type="button"
        aria-label={`Close ${title}`}
        onClick={closeIt}
        className="mx-1 inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-sunken"
      >
        <X size={14} aria-hidden />
      </button>
      {edge ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-y-0 w-0.5 rounded-full bg-accent",
            edge === "before" ? "-left-[3px]" : "-right-[3px]",
          )}
        />
      ) : null}
    </li>
  );
}

/** Every tab with its actions as buttons: for phones, touch and the keyboard. */
function TabList({
  onOpen,
  onEmpty,
  say,
}: {
  onOpen: (tab: WorkingTab) => void;
  onEmpty: () => void;
  say: (text: string) => void;
}) {
  const { tabs, front, close, closeAll, move } = useWorkingTabs();
  const titleOf = useTitles();
  const step = (tab: WorkingTab, to: number) => {
    move(tab, to);
    say(`${titleOf(tab).title} is now tab ${String(to + 1)} of ${String(tabs.length)}`);
  };
  return (
    <>
      <ul className="flex max-h-[60dvh] flex-col gap-1 overflow-y-auto">
        {tabs.map((tab, index) => {
          const { title, detail } = titleOf(tab);
          const Icon = ICON[tab.kind];
          return (
            <li key={tabKey(tab)} className="flex items-center gap-0.5">
              <button
                type="button"
                aria-current={sameTab(tab, front) ? "page" : undefined}
                onClick={() => {
                  onOpen(tab);
                }}
                className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-control)] px-2 text-left hover:bg-sunken aria-[current=page]:bg-accent-wash"
              >
                <Icon size={16} aria-hidden className="shrink-0 text-ink-muted" />
                <span className="sr-only">{TAB_KIND_LABEL[tab.kind]}: </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{title}</span>
                  {detail ? (
                    <span className="block truncate text-xs text-ink-muted">{detail}</span>
                  ) : null}
                </span>
              </button>
              <IconButton
                label={`Move ${title} up`}
                tooltip={false}
                disabled={index === 0}
                icon={<ArrowUp size={16} aria-hidden />}
                onClick={() => {
                  step(tab, index - 1);
                }}
              />
              <IconButton
                label={`Move ${title} down`}
                tooltip={false}
                disabled={index === tabs.length - 1}
                icon={<ArrowDown size={16} aria-hidden />}
                onClick={() => {
                  step(tab, index + 1);
                }}
              />
              <IconButton
                label={`Close ${title}`}
                tooltip={false}
                icon={<X size={16} aria-hidden />}
                onClick={() => {
                  if (tabs.length === 1) onEmpty();
                  void close(tab, { stay: true });
                }}
              />
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex justify-end">
        <Button
          variant="ghost"
          onClick={() => {
            onEmpty();
            closeAll();
          }}
        >
          Close all tabs
        </Button>
      </div>
    </>
  );
}
