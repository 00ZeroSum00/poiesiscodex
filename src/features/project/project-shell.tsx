"use client";

import {
  ArrowLeft,
  ChevronDown,
  CircleHelp,
  Library,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Dialog as RadixDialog, Tabs as RadixTabs } from "radix-ui";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { ChatPanel } from "@/features/chat/chat-panel.tsx";
import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { cn } from "@/components/ui/cn.ts";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "@/components/ui/menu.tsx";
import { SaveIndicator } from "@/components/ui/save-indicator.tsx";
import { CodexProvider, useCodex } from "@/features/codex/codex-context.tsx";
import { HELP_ANCHOR } from "@/shared/help/anchors.ts";
import { SearchLauncher } from "@/features/search/search-dialog.tsx";
import { PanelArea } from "@/features/codex/codex-panel.tsx";
import { CodexList, SnippetList } from "@/features/codex/codex-sidebar.tsx";
import { CoverArt } from "@/features/library/cover-art.tsx";
import { AccountMenu, ThemeMenu } from "@/features/shell/user-menus.tsx";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import { TabRow } from "@/features/tabs/tab-row.tsx";
import { TabsProvider } from "@/features/tabs/tabs-context.tsx";
import { SaversContext, useSaverRegistry } from "@/features/write/write-context.ts";
import type { CoverDto } from "@/shared/schemas/library.ts";
import {
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SIDEBAR_TABS,
  type Layout,
} from "@/shared/schemas/preferences.ts";
import type { SaveState } from "@/shared/ui/save-state.ts";

// The project shell (UI-004…UI-008): the frame every novel page sits in. Header with the
// novel's identity, a way back to the library, a project switcher and the five workspaces;
// a resource sidebar (Codex, Snippets, Chats) that can be resized, collapsed, and becomes a
// drawer on narrow screens; and a footer with the save state. Sidebar size, state and tab
// are saved to the user's preferences.

export const WORKSPACES = [
  { slug: "plan", label: "Plan", icon: "story-outline" },
  { slug: "write", label: "Write", icon: "quill-scroll" },
  { slug: "workshop", label: "Workshop", icon: "magic-wand" },
  { slug: "review", label: "Review", icon: "review-stars" },
  { slug: "world", label: "World", icon: "globe" },
] as const;

const SIDEBAR_COPY: Record<Layout["sidebarTab"], { label: string; icon: ReactNode }> = {
  codex: {
    label: "Codex",
    icon: <BrandIcon name="lore-book" size={22} />,
  },
  snippets: {
    label: "Musings",
    icon: <BrandIcon name="sticky-notes" size={22} />,
  },
  chats: {
    label: "Chats",
    icon: <BrandIcon name="discussion" size={22} />,
  },
};

// ---- Footer save state ---------------------------------------------------------------------

export const SaveStateContext = createContext<(state: SaveState) => void>(() => undefined);

/** Lets a page inside the project report its save state to the shell's footer. */
export function useReportSaveState(): (state: SaveState) => void {
  return useContext(SaveStateContext);
}

// ---- Shell ---------------------------------------------------------------------------------

export interface ProjectIdentity {
  id: string;
  title: string;
  seriesLine: string | null;
  series: { id: string; title: string } | null;
  cover: CoverDto | null;
  archived: boolean;
}

const SAVE_RANK: Record<SaveState, number> = {
  conflict: 6,
  error: 5,
  offline: 4,
  saving: 3,
  dirty: 2,
  saved: 1,
  idle: 0,
};

/** The novel's savers and working tabs, for every page in it (ADR-151). */
function WorkProvider({
  onState,
  children,
}: {
  onState: (state: SaveState) => void;
  children: ReactNode;
}) {
  const { novelId, userId, changed } = useCodex();
  const savers = useSaverRegistry(novelId, userId, onState, changed);
  return (
    <SaversContext.Provider value={savers}>
      <TabsProvider>{children}</TabsProvider>
    </SaversContext.Provider>
  );
}

export function ProjectShell({
  novel,
  projects,
  user,
  userId,
  inSeries,
  children,
}: {
  novel: ProjectIdentity;
  projects: { id: string; title: string; archived: boolean }[];
  user: { name: string; email: string };
  userId: string;
  inSeries: boolean;
  children: ReactNode;
}) {
  const { layout, updateLayout, saveState: prefsState } = useLayout();
  const [pageState, setPageState] = useState<SaveState>("idle");
  const [drawer, setDrawer] = useState(false);
  const [textState, setTextState] = useState<SaveState>("idle");
  const report = useCallback((state: SaveState) => {
    setPageState(state);
  }, []);
  // Text of the novel that is still being saved counts on every page; that it was saved is
  // only news where it is written.
  const writing = usePathname().endsWith("/write");
  const texts = textState === "saved" && !writing ? "idle" : textState;
  const work = SAVE_RANK[pageState] >= SAVE_RANK[texts] ? pageState : texts;
  const footerState =
    work !== "idle"
      ? work
      : prefsState === "saving" || prefsState === "error" || prefsState === "offline"
        ? prefsState
        : "idle";

  return (
    <SaveStateContext.Provider value={report}>
      <CodexProvider
        novelId={novel.id}
        userId={userId}
        readOnly={novel.archived}
        inSeries={inSeries}
        series={novel.series}
      >
        <WorkProvider key={novel.id} onState={setTextState}>
          <div className="flex h-dvh flex-col">
            <a
              href="#project-main"
              className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-paper focus:px-3 focus:py-2"
            >
              Skip to content
            </a>
            <ProjectHeader
              novel={novel}
              projects={projects}
              user={user}
              onOpenDrawer={() => {
                setDrawer(true);
              }}
            />
            <div className="flex min-h-0 flex-1">
              <ResourceSidebar layout={layout} updateLayout={updateLayout} />
              <div className="flex min-w-0 flex-1 flex-col">
                <TabRow />
                <div className="flex min-h-0 flex-1">
                  <PanelArea>
                    <main id="project-main" className="min-w-0 flex-1 overflow-y-auto">
                      {novel.archived ? (
                        <p
                          role="status"
                          className="border-b border-warn bg-surface px-4 py-2 text-xs"
                        >
                          This novel is archived. Restore it from its settings or from the library.
                        </p>
                      ) : null}
                      {children}
                    </main>
                  </PanelArea>
                </div>
              </div>
            </div>
            <footer className="flex h-8 items-center gap-3 border-t border-rule bg-surface px-3 text-xs text-ink-muted">
              <span className="truncate">{novel.title}</span>
              <span className="ml-auto">
                <SaveIndicator state={footerState} />
              </span>
              {footerState === "idle" ? <span>All changes saved on this server</span> : null}
            </footer>
            <SidebarDrawer
              open={drawer}
              onOpenChange={setDrawer}
              layout={layout}
              updateLayout={updateLayout}
            />
          </div>
        </WorkProvider>
      </CodexProvider>
    </SaveStateContext.Provider>
  );
}

function ProjectHeader({
  novel,
  projects,
  user,
  onOpenDrawer,
}: {
  novel: ProjectIdentity;
  projects: { id: string; title: string; archived: boolean }[];
  user: { name: string; email: string };
  onOpenDrawer: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { revealPage } = useCodex();
  const base = `/novels/${novel.id}`;
  const current = WORKSPACES.find((workspace) => pathname.startsWith(`${base}/${workspace.slug}`));
  const others = projects.filter((project) => project.id !== novel.id);
  return (
    <header className="brand-edge flex h-12 shrink-0 items-center gap-1 sm:gap-2 border-b border-rule bg-surface px-2 sm:px-3">
      <Link
        href="/"
        className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] px-2 text-ink-muted hover:bg-sunken hover:text-ink"
      >
        <ArrowLeft size={16} aria-hidden />
        <span className="hidden sm:inline">Library</span>
        <span className="sr-only sm:hidden">Back to library</span>
      </Link>
      <IconButton
        label="Open Codex, Musings and Chats"
        icon={<PanelLeftOpen size={16} aria-hidden />}
        className="lg:hidden"
        onClick={onOpenDrawer}
      />
      <Menu
        label="Switch novel"
        trigger={
          <button
            type="button"
            className="flex min-w-0 shrink-0 items-center gap-1 rounded-[var(--radius-control)] px-1 py-1 hover:bg-sunken sm:shrink sm:gap-2 sm:px-1.5"
          >
            <span className="sr-only">Switch novel. Current novel:</span>
            <span aria-hidden className="w-5 shrink-0">
              <CoverArt cover={novel.cover} title={novel.title} />
            </span>
            <span className="sr-only sm:not-sr-only sm:flex sm:min-w-0 sm:flex-col sm:text-left sm:leading-tight">
              <span className="truncate font-semibold sm:max-w-64">{novel.title}</span>
              {novel.seriesLine ? (
                <span className="hidden max-w-64 truncate text-label text-ink-muted sm:block">
                  {novel.seriesLine}
                </span>
              ) : null}
            </span>
            <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-muted" />
          </button>
        }
      >
        <MenuLabel>Switch to another novel</MenuLabel>
        {others.length === 0 ? <MenuLabel>No other novels yet.</MenuLabel> : null}
        {others.slice(0, 30).map((project) => (
          <MenuItem
            key={project.id}
            onSelect={() => {
              router.push(`/novels/${project.id}/${current?.slug ?? "plan"}`);
            }}
          >
            {project.title}
            {project.archived ? <span className="text-xs text-ink-muted">(archived)</span> : null}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem
          icon={<Library size={16} aria-hidden />}
          onSelect={() => {
            router.push("/");
          }}
        >
          All novels
        </MenuItem>
      </Menu>

      <nav aria-label="Workspaces" className="mx-auto hidden items-center gap-1 md:flex">
        {WORKSPACES.map((workspace) => {
          const active = current?.slug === workspace.slug;
          return (
            <Link
              key={workspace.slug}
              href={`${base}/${workspace.slug}`}
              aria-current={active ? "page" : undefined}
              title={workspace.label}
              onClick={revealPage}
              className={cn(
                // Five workspaces: icons alone below lg (the name stays for screen readers
                // and as a tooltip), so the bar fits at tablet width.
                "inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-1.5 py-1 font-medium lg:pr-3",
                active
                  ? "bg-accent-wash text-ink"
                  : "text-ink-muted hover:bg-sunken hover:text-ink",
              )}
            >
              <BrandIcon name={workspace.icon} size={26} />
              <span className="sr-only lg:not-sr-only">{workspace.label}</span>
            </Link>
          );
        })}
      </nav>
      <div className="mx-auto md:hidden">
        <Menu
          label="Workspaces"
          trigger={
            <button
              type="button"
              aria-label={`Workspace: ${current?.label ?? "Settings"}. Change workspace`}
              className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] border border-rule px-2 font-medium"
            >
              {current?.label ?? "Settings"}
              <ChevronDown size={14} aria-hidden />
            </button>
          }
        >
          {WORKSPACES.map((workspace) => (
            <MenuItem
              key={workspace.slug}
              onSelect={() => {
                revealPage();
                router.push(`${base}/${workspace.slug}`);
              }}
            >
              {workspace.label}
            </MenuItem>
          ))}
        </Menu>
      </div>

      <div className="flex items-center sm:gap-1">
        <SearchLauncher
          context={{
            novelId: novel.id,
            novelTitle: novel.title,
            seriesId: novel.series?.id ?? null,
            seriesTitle: novel.series?.title ?? null,
          }}
        />
        <Link
          href={`/help#${current ? HELP_ANCHOR[current.slug] : pathname.startsWith(`${base}/settings`) ? HELP_ANCHOR.settings : HELP_ANCHOR.novel}`}
          aria-label={`Help${current ? ` with ${current.label}` : ""}`}
          className="inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-sunken hover:text-ink"
        >
          <CircleHelp size={18} aria-hidden />
        </Link>
        <Link
          href={`${base}/settings`}
          aria-label="Novel settings"
          aria-current={pathname.startsWith(`${base}/settings`) ? "page" : undefined}
          className="inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] hover:bg-sunken aria-[current=page]:bg-accent-wash"
        >
          <BrandIcon name="settings" size={26} />
        </Link>
        <ThemeMenu />
        <AccountMenu user={user} />
      </div>
    </header>
  );
}

function SidebarPanels({
  layout,
  updateLayout,
}: {
  layout: Layout;
  updateLayout: ReturnType<typeof useLayout>["updateLayout"];
}) {
  return (
    <RadixTabs.Root
      value={layout.sidebarTab}
      onValueChange={(value) => {
        const tab = SIDEBAR_TABS.find((item) => item === value);
        if (tab) updateLayout({ sidebarTab: tab });
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <RadixTabs.List
        aria-label="Resources"
        className="flex shrink-0 gap-1 border-b border-rule px-2"
      >
        {SIDEBAR_TABS.map((tab) => (
          <RadixTabs.Trigger
            key={tab}
            value={tab}
            className="-mb-px flex items-center gap-1.5 border-b-2 border-transparent px-2 py-2 text-ink-muted hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink"
          >
            {SIDEBAR_COPY[tab].icon}
            {SIDEBAR_COPY[tab].label}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {SIDEBAR_TABS.map((tab) => (
        <RadixTabs.Content key={tab} value={tab} className="min-h-0 flex-1 overflow-y-auto p-3">
          <h2 className="sr-only">{SIDEBAR_COPY[tab].label}</h2>
          {tab === "codex" ? <CodexList /> : tab === "snippets" ? <SnippetList /> : <SidebarChat />}
        </RadixTabs.Content>
      ))}
    </RadixTabs.Root>
  );
}

/** Workshop chat beside the manuscript (WSH-007); loaded only when its tab is open. */
function SidebarChat() {
  const { novelId } = useCodex();
  const pathname = usePathname();
  if (pathname.endsWith("/workshop")) {
    return <p className="text-ink-muted">The chat is open in the Workshop beside this panel.</p>;
  }
  return <ChatPanel novelId={novelId} compact />;
}

const KEY_STEP = 16;

function ResourceSidebar({
  layout,
  updateLayout,
}: {
  layout: Layout;
  updateLayout: ReturnType<typeof useLayout>["updateLayout"];
}) {
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const start = useRef<{ x: number; width: number } | null>(null);
  const width = dragWidth ?? layout.sidebarWidth;
  const clamp = (value: number) => Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, value)));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { x: event.clientX, width };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setDragWidth(clamp(start.current.width + event.clientX - start.current.x));
  };
  const onPointerUp = () => {
    if (start.current && dragWidth !== null) updateLayout({ sidebarWidth: dragWidth });
    start.current = null;
    setDragWidth(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next =
      event.key === "ArrowLeft"
        ? width - KEY_STEP
        : event.key === "ArrowRight"
          ? width + KEY_STEP
          : event.key === "Home"
            ? SIDEBAR_MIN
            : event.key === "End"
              ? SIDEBAR_MAX
              : null;
    if (next === null) return;
    event.preventDefault();
    updateLayout({ sidebarWidth: clamp(next) });
  };

  if (layout.sidebarCollapsed) {
    return (
      <div className="hidden shrink-0 flex-col items-center gap-1 border-r border-rule bg-surface py-2 lg:flex">
        <IconButton
          label="Show Codex, Musings and Chats"
          icon={<PanelLeftOpen size={16} aria-hidden />}
          onClick={() => {
            updateLayout({ sidebarCollapsed: false });
          }}
        />
      </div>
    );
  }
  return (
    <aside
      aria-label="Resources"
      data-testid="resource-sidebar"
      className="relative hidden shrink-0 flex-col border-r border-rule bg-surface lg:flex"
      style={{ width }}
    >
      <div className="flex justify-end px-1 pt-1">
        <IconButton
          label="Hide Codex, Musings and Chats"
          icon={<PanelLeftClose size={16} aria-hidden />}
          onClick={() => {
            updateLayout({ sidebarCollapsed: true });
          }}
        />
      </div>
      <SidebarPanels layout={layout} updateLayout={updateLayout} />
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        className="absolute top-0 -right-1 z-10 h-full w-2 cursor-col-resize touch-none hover:bg-accent/30 focus-visible:bg-accent/40"
      />
    </aside>
  );
}

function SidebarDrawer({
  open,
  onOpenChange,
  layout,
  updateLayout,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  layout: Layout;
  updateLayout: ReturnType<typeof useLayout>["updateLayout"];
}) {
  // Opening an entry or snippet from the drawer shows it in its own drawer instead.
  const { onPanelOpen } = useCodex();
  useEffect(
    () =>
      onPanelOpen(() => {
        onOpenChange(false);
      }),
    [onPanelOpen, onOpenChange],
  );
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-scrim lg:hidden" />
        <RadixDialog.Content className="fixed inset-y-0 left-0 z-50 flex w-[min(22rem,88vw)] flex-col border-r border-rule bg-surface shadow-dialog lg:hidden">
          <div className="flex items-center justify-between border-b border-rule px-3 py-2">
            <RadixDialog.Title className="font-semibold">Resources</RadixDialog.Title>
            <RadixDialog.Description className="sr-only">
              Codex, Musings and Chats for this novel
            </RadixDialog.Description>
            <RadixDialog.Close asChild>
              <IconButton
                label="Close resources"
                tooltip={false}
                icon={<PanelLeftClose size={16} aria-hidden />}
              />
            </RadixDialog.Close>
          </div>
          <SidebarPanels layout={layout} updateLayout={updateLayout} />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
