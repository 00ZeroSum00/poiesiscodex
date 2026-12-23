"use client";

import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  BookOpen,
  MoreHorizontal,
  Search,
  Settings,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Tabs as RadixTabs } from "radix-ui";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { PromptLibrary } from "@/features/prompts/prompt-library.tsx";
import type { BrandIconName } from "@/shared/ui/brand-icon-names.ts";
import { cn } from "@/components/ui/cn.ts";
import { SelectField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { ImportBundleDialog } from "@/features/library/bundle-dialogs.tsx";
import { CoverArt } from "@/features/library/cover-art.tsx";
import { neighbourFor, useLibraryActions } from "@/features/library/library-actions.ts";
import {
  CreateNovelDialog,
  CreateSeriesDialog,
  DetachDialog,
  PurgeDialog,
} from "@/features/library/library-dialogs.tsx";
import { useDebounced, useLibraryList } from "@/features/library/use-library-list.ts";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import {
  bookLabel,
  LIBRARY_SHOW,
  NOVEL_STATUSES,
  NOVEL_STATUS_LABEL,
  type LibraryShow,
  type NovelDto,
  type SeriesDto,
} from "@/shared/schemas/library.ts";
import { LIBRARY_TABS, type LibraryLayout } from "@/shared/schemas/preferences.ts";
import { AssetLibrary } from "@/features/assets/asset-library.tsx";
import { ResearchLibrary } from "@/features/research/research-library.tsx";

// The library (LIB-001…LIB-007, UI-004): novels, series and (from Phase 8) prompts.
// View choices — tab, sort, grouping, grid or list — are saved to the user's preferences
// so the library looks the same after a reload or on another browser.

const SHOW_LABEL: Record<LibraryShow, string> = {
  active: "Active",
  archived: "Archived",
  trash: "Trash",
};
const SORT_OPTIONS = [
  { value: "manual", label: "Manual order" },
  { value: "title", label: "Title A–Z" },
  { value: "updated", label: "Recently edited" },
  { value: "created", label: "Recently created" },
];
const GROUP_OPTIONS = [
  { value: "none", label: "No grouping" },
  { value: "series", label: "By series" },
  { value: "status", label: "By status" },
];
const TAB_ICON: Record<LibraryLayout["tab"], BrandIconName> = {
  novels: "book-collection",
  series: "book-series",
  images: "image-gallery",
  research: "research-books",
  prompts: "rune-input",
};
const TAB_LABEL: Record<LibraryLayout["tab"], string> = {
  novels: "Novels",
  series: "Series",
  images: "Images",
  research: "Research",
  prompts: "Prompts",
};

export function LibraryView({
  authorName,
  canWrite,
  canPurge,
  canManagePrompts,
}: {
  authorName: string;
  canWrite: boolean;
  canPurge: boolean;
  /** Owner only, as on the Prompts page (PRM-001). */
  canManagePrompts: boolean;
}) {
  const { layout, updateLayout } = useLayout();
  const library = layout.library;
  const setLibrary = (patch: Partial<LibraryLayout>) => {
    updateLayout({ library: patch });
  };
  const [newNovel, setNewNovel] = useState(false);
  const [newSeries, setNewSeries] = useState(false);
  const [importing, setImporting] = useState(false);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => {
    setVersion((value) => value + 1);
  }, []);

  return (
    <section
      aria-labelledby="library-heading"
      className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6 sm:px-6"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h1 id="library-heading" className="text-title font-semibold">
          Library
        </h1>
        {canWrite ? (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              variant="ghost"
              icon={<Upload size={16} aria-hidden />}
              onClick={() => {
                setImporting(true);
              }}
            >
              Import
            </Button>
            <Button
              variant="secondary"
              icon={<BrandIcon name="book-series" size={22} />}
              onClick={() => {
                setNewSeries(true);
              }}
            >
              New series
            </Button>
            <Button
              variant="primary"
              icon={<BrandIcon name="closed-book" size={22} />}
              onClick={() => {
                setNewNovel(true);
              }}
            >
              New novel
            </Button>
          </div>
        ) : null}
      </div>

      <ImportBundleDialog open={importing} onOpenChange={setImporting} onImported={bump} />

      <RadixTabs.Root
        value={library.tab}
        onValueChange={(value) => {
          const tab = LIBRARY_TABS.find((item) => item === value);
          if (tab) setLibrary({ tab });
        }}
        className="mt-4"
      >
        <RadixTabs.List
          aria-label="Library sections"
          className="flex flex-wrap gap-x-1 border-b border-rule"
        >
          {LIBRARY_TABS.map((tab) => (
            <RadixTabs.Trigger
              key={tab}
              value={tab}
              className="-mb-px border-b-2 border-transparent px-3 py-2 text-ink-muted hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink"
            >
              <span className="inline-flex items-center gap-2">
                <span className="hidden sm:inline-flex">
                  <BrandIcon name={TAB_ICON[tab]} size={22} />
                </span>
                {TAB_LABEL[tab]}
              </span>
            </RadixTabs.Trigger>
          ))}
        </RadixTabs.List>
        <RadixTabs.Content value="novels" className="pt-4">
          <NovelsPanel
            key={`novels-${String(version)}`}
            library={library}
            setLibrary={setLibrary}
            canWrite={canWrite}
            canPurge={canPurge}
            onCreateNovel={() => {
              setNewNovel(true);
            }}
            onCreateSeries={() => {
              setNewSeries(true);
            }}
          />
        </RadixTabs.Content>
        <RadixTabs.Content value="series" className="pt-4">
          <SeriesPanel
            key={`series-${String(version)}`}
            canWrite={canWrite}
            canPurge={canPurge}
            sort={library.sort}
            view={library.view}
            onCreateSeries={() => {
              setNewSeries(true);
            }}
          />
        </RadixTabs.Content>
        <RadixTabs.Content value="images" className="pt-4">
          <AssetLibrary canWrite={canWrite} canPurge={canPurge} />
        </RadixTabs.Content>
        <RadixTabs.Content value="research" className="pt-4">
          <ResearchLibrary canWrite={canWrite} canPurge={canPurge} />
        </RadixTabs.Content>
        <RadixTabs.Content value="prompts" className="pt-4">
          <p className="mb-4 max-w-2xl text-ink-muted">
            The instructions sent to AI models for each task. Nothing here contacts a model;
            previews and runs happen in a novel’s Workshop. Writing, planning and the Codex never
            need AI.
          </p>
          <PromptLibrary canManage={canManagePrompts} />
        </RadixTabs.Content>
      </RadixTabs.Root>

      <CreateNovelDialog
        open={newNovel}
        onOpenChange={setNewNovel}
        authorName={authorName}
        onCreated={bump}
      />
      <CreateSeriesDialog open={newSeries} onOpenChange={setNewSeries} onCreated={bump} />
    </section>
  );
}

function EmptyState({
  icon,
  title,
  children,
  actions,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-[var(--radius-panel)] border border-dashed border-rule bg-surface px-6 py-12 text-center">
      {icon}
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="max-w-md text-ink-muted">{children}</div>
      {actions ? <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div> : null}
    </div>
  );
}

function Toolbar({
  query,
  setQuery,
  show,
  setShow,
  children,
  label,
}: {
  query: string;
  setQuery: (value: string) => void;
  show: LibraryShow;
  setShow: (value: LibraryShow) => void;
  children?: ReactNode;
  label: string;
}) {
  return (
    <div className="flex flex-wrap items-end gap-2" role="search" aria-label={label}>
      <div className="relative min-w-48 flex-1">
        <label className="sr-only" htmlFor={`${label}-search`}>
          Search
        </label>
        <Search size={16} aria-hidden className="absolute top-2.5 left-2.5 text-ink-muted" />
        <input
          id={`${label}-search`}
          type="search"
          value={query}
          placeholder="Search titles, authors, descriptions"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          className="h-9 w-full rounded-[var(--radius-control)] border border-control-rule bg-paper pr-3 pl-8"
        />
      </div>
      <SelectField
        label="Show"
        hideLabel
        value={show}
        onChange={(event) => {
          const next = LIBRARY_SHOW.find((item) => item === event.target.value);
          if (next) setShow(next);
        }}
        options={LIBRARY_SHOW.map((value) => ({ value, label: SHOW_LABEL[value] }))}
      />
      {children}
    </div>
  );
}

function ViewToggle({
  view,
  onChange,
}: {
  view: LibraryLayout["view"];
  onChange: (view: LibraryLayout["view"]) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Layout"
      className="flex rounded-[var(--radius-control)] border border-rule"
    >
      {(["grid", "list"] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={view === value}
          aria-label={value === "grid" ? "Grid view" : "List view"}
          onClick={() => {
            onChange(value);
          }}
          className="flex h-9 w-9 items-center justify-center text-ink-muted aria-pressed:bg-accent-wash aria-pressed:text-ink"
        >
          <BrandIcon name={value === "grid" ? "layout" : "bullet-list"} size={24} />
        </button>
      ))}
    </div>
  );
}

// ---- Novels -------------------------------------------------------------------------------

interface Group {
  key: string;
  title: string;
  items: NovelDto[];
}

function groupNovels(items: NovelDto[], group: LibraryLayout["group"]): Group[] {
  if (group === "none") return [{ key: "all", title: "", items }];
  if (group === "status") {
    return NOVEL_STATUSES.map((status) => ({
      key: status,
      title: NOVEL_STATUS_LABEL[status],
      items: items.filter((novel) => novel.status === status),
    })).filter((entry) => entry.items.length > 0);
  }
  const bySeries = new Map<string, Group>();
  const standalone: NovelDto[] = [];
  for (const novel of items) {
    if (!novel.series) {
      standalone.push(novel);
      continue;
    }
    const entry = bySeries.get(novel.series.id) ?? {
      key: novel.series.id,
      title: novel.series.title,
      items: [],
    };
    entry.items.push(novel);
    bySeries.set(novel.series.id, entry);
  }
  const groups = [...bySeries.values()];
  for (const entry of groups) {
    entry.items.sort((a, b) => (a.series?.position ?? 0) - (b.series?.position ?? 0));
  }
  if (standalone.length > 0)
    groups.push({ key: "standalone", title: "Standalone novels", items: standalone });
  return groups;
}

function NovelsPanel({
  library,
  setLibrary,
  canWrite,
  canPurge,
  onCreateNovel,
  onCreateSeries,
}: {
  library: LibraryLayout;
  setLibrary: (patch: Partial<LibraryLayout>) => void;
  canWrite: boolean;
  canPurge: boolean;
  onCreateNovel: () => void;
  onCreateSeries: () => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [show, setShow] = useState<LibraryShow>("active");
  const q = useDebounced(query.trim(), 250);
  const list = useLibraryList<NovelDto>("/novels", {
    q,
    status,
    show,
    sort: library.sort,
    limit: "100",
  });
  const actions = useLibraryActions(list.reload);
  const [purge, setPurge] = useState<NovelDto | null>(null);
  const [detach, setDetach] = useState<NovelDto | null>(null);

  const filtered = q !== "" || status !== "";
  const canReorder =
    canWrite &&
    library.sort === "manual" &&
    library.group === "none" &&
    !filtered &&
    show === "active";
  const groups = useMemo(() => groupNovels(list.items, library.group), [list.items, library.group]);
  const ids = list.items.map((novel) => novel.id);

  async function restore(novel: NovelDto) {
    const outcome = await actions.novelLifecycle(novel, show === "trash" ? "untrash" : "unarchive");
    if (!outcome.ok && outcome.reason === "series_inactive") setDetach(novel);
  }

  return (
    <div className="flex flex-col gap-4">
      <Toolbar query={query} setQuery={setQuery} show={show} setShow={setShow} label="Novels">
        <SelectField
          label="Status"
          hideLabel
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
          }}
          options={[
            { value: "", label: "Any status" },
            ...NOVEL_STATUSES.map((value) => ({ value, label: NOVEL_STATUS_LABEL[value] })),
          ]}
        />
        <SelectField
          label="Sort"
          hideLabel
          value={library.sort}
          onChange={(event) => {
            setLibrary({ sort: event.target.value as LibraryLayout["sort"] });
          }}
          options={SORT_OPTIONS}
        />
        <SelectField
          label="Group"
          hideLabel
          value={library.group}
          onChange={(event) => {
            setLibrary({ group: event.target.value as LibraryLayout["group"] });
          }}
          options={GROUP_OPTIONS}
        />
        <ViewToggle
          view={library.view}
          onChange={(view) => {
            setLibrary({ view });
          }}
        />
      </Toolbar>

      {show === "trash" ? (
        <p className="text-xs text-ink-muted">
          Items in the trash stay until you delete them permanently. Restore puts them back where
          they were.
        </p>
      ) : null}

      {list.error ? (
        <p role="alert" className="text-danger">
          {list.error}{" "}
          <button type="button" className="underline" onClick={list.reload}>
            Try again
          </button>
        </p>
      ) : null}

      {!list.loading && list.items.length === 0 && !list.error ? (
        filtered ? (
          <EmptyState icon={<BrandIcon name="book-search" size={56} />} title="No matching novels">
            Try a different search or status.
          </EmptyState>
        ) : show === "active" ? (
          <EmptyState
            icon={<BrandIcon name="library" size={72} />}
            title="Welcome to your library"
            actions={
              canWrite ? (
                <>
                  <Button
                    variant="primary"
                    icon={<BrandIcon name="closed-book" size={22} />}
                    onClick={onCreateNovel}
                  >
                    Create your first novel
                  </Button>
                  <Button
                    variant="secondary"
                    icon={<BrandIcon name="book-series" size={22} />}
                    onClick={onCreateSeries}
                  >
                    Start a series
                  </Button>
                </>
              ) : undefined
            }
          >
            <p>
              Each novel is a project with its own plan, manuscript and Codex. Group novels into a
              series to keep them in reading order. Everything is stored on this server, works
              offline and never needs AI.
            </p>
          </EmptyState>
        ) : (
          <EmptyState
            icon={<BrandIcon name="archive-hall" size={56} />}
            title={`Nothing in ${SHOW_LABEL[show].toLowerCase()}`}
          >
            {show === "trash"
              ? "Novels you move to the trash appear here."
              : "Novels you archive appear here."}
          </EmptyState>
        )
      ) : null}

      <p role="status" aria-live="polite" className="sr-only">
        {list.loading ? "Loading novels" : `${String(list.items.length)} novels shown`}
      </p>

      {groups.map((group) => (
        <section
          key={group.key}
          aria-label={group.title || "Novels"}
          className="flex flex-col gap-2"
        >
          {group.title ? (
            <h2 className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
              {group.title}
            </h2>
          ) : null}
          <ul
            className={cn(
              library.view === "grid"
                ? "grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
                : "flex flex-col divide-y divide-rule rounded-[var(--radius-panel)] border border-rule",
            )}
          >
            {group.items.map((novel) => (
              <NovelCard
                key={novel.id}
                novel={novel}
                view={library.view}
                show={novelState(novel, show)}
                menu={
                  <NovelMenu
                    novel={novel}
                    show={novelState(novel, show)}
                    canWrite={canWrite}
                    canPurge={canPurge}
                    reorder={
                      canReorder
                        ? {
                            up: neighbourFor(ids, novel.id, -1),
                            down: neighbourFor(ids, novel.id, 1),
                            move: (afterId) => void actions.moveNovel(novel, afterId),
                          }
                        : null
                    }
                    onArchive={() => void actions.novelLifecycle(novel, "archive")}
                    onTrash={() => void actions.novelLifecycle(novel, "trash")}
                    onRestore={() => void restore(novel)}
                    onPurge={() => {
                      setPurge(novel);
                    }}
                  />
                }
              />
            ))}
          </ul>
        </section>
      ))}

      {list.hasMore ? (
        <div className="flex justify-center">
          <Button variant="secondary" busy={list.loading} onClick={list.loadMore}>
            Show more
          </Button>
        </div>
      ) : null}

      <PurgeDialog
        kind="novel"
        target={purge}
        onOpenChange={(open) => {
          if (!open) setPurge(null);
        }}
        onPurged={list.reload}
      />
      <DetachDialog
        target={
          detach ? { title: detach.title, seriesTitle: detach.series?.title ?? "its series" } : null
        }
        onOpenChange={(open) => {
          if (!open) setDetach(null);
        }}
        onConfirm={async () => {
          if (!detach) return;
          await actions.novelLifecycle(detach, show === "trash" ? "untrash" : "unarchive", true);
          setDetach(null);
        }}
      />
    </div>
  );
}

/** Which shelf a novel is on: its own state, or archived with its series. */
function novelState(novel: NovelDto, show: LibraryShow): LibraryShow {
  if (novel.deletedAt) return "trash";
  if (novel.archivedAt) return "archived";
  return show === "archived" ? "archived" : "active";
}

function StatusChip({ status }: { status: NovelDto["status"] }) {
  return (
    <span className="inline-flex rounded-full border border-rule px-2 text-label text-ink-muted">
      {NOVEL_STATUS_LABEL[status]}
    </span>
  );
}

function NovelCard({
  novel,
  view,
  show,
  menu,
}: {
  novel: NovelDto;
  view: LibraryLayout["view"];
  show: LibraryShow;
  menu: ReactNode;
}) {
  const href = show === "trash" ? null : `/novels/${novel.id}`;
  const seriesLine = novel.series ? `${novel.series.title} · ${bookLabel(novel.series)}` : null;
  const title = href ? (
    <Link href={href} className="font-semibold hover:underline">
      {novel.title}
    </Link>
  ) : (
    <span className="font-semibold">{novel.title}</span>
  );
  if (view === "list") {
    return (
      <li className="flex items-center gap-3 p-2" data-novel-id={novel.id}>
        <CoverArt cover={novel.cover} title={novel.title} className="w-10 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="truncate">{title}</div>
          <div className="truncate text-xs text-ink-muted">
            {[novel.authorName, seriesLine].filter(Boolean).join(" · ")}
          </div>
        </div>
        <StatusChip status={novel.status} />
        {menu}
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-2" data-novel-id={novel.id}>
      {href ? (
        <Link href={href} tabIndex={-1} aria-hidden className="block">
          <CoverArt cover={novel.cover} title={novel.title} />
        </Link>
      ) : (
        <CoverArt cover={novel.cover} title={novel.title} />
      )}
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 leading-snug">{title}</div>
          {novel.authorName ? (
            <div className="truncate text-xs text-ink-muted">{novel.authorName}</div>
          ) : null}
          {seriesLine ? <div className="truncate text-xs text-ink-muted">{seriesLine}</div> : null}
          <div className="mt-1">
            <StatusChip status={novel.status} />
          </div>
        </div>
        {menu}
      </div>
    </li>
  );
}

function NovelMenu({
  novel,
  show,
  canWrite,
  canPurge,
  reorder,
  onArchive,
  onTrash,
  onRestore,
  onPurge,
}: {
  novel: NovelDto;
  show: LibraryShow;
  canWrite: boolean;
  canPurge: boolean;
  reorder: {
    up: string | null | undefined;
    down: string | null | undefined;
    move: (afterId: string | null) => void;
  } | null;
  onArchive: () => void;
  onTrash: () => void;
  onRestore: () => void;
  onPurge: () => void;
}) {
  const router = useRouter();
  return (
    <Menu
      label={`Actions for ${novel.title}`}
      trigger={
        <IconButton
          label={`Actions for ${novel.title}`}
          icon={<MoreHorizontal size={16} aria-hidden />}
        />
      }
    >
      {show !== "trash" ? (
        <>
          <MenuItem
            icon={<BookOpen size={16} aria-hidden />}
            onSelect={() => {
              router.push(`/novels/${novel.id}`);
            }}
          >
            Open
          </MenuItem>
          <MenuItem
            icon={<Settings size={16} aria-hidden />}
            onSelect={() => {
              router.push(`/novels/${novel.id}/settings`);
            }}
          >
            Settings
          </MenuItem>
        </>
      ) : null}
      {reorder ? (
        <>
          <MenuSeparator />
          {reorder.up !== undefined ? (
            <MenuItem
              icon={<ArrowUp size={16} aria-hidden />}
              onSelect={() => {
                reorder.move(reorder.up ?? null);
              }}
            >
              Move up
            </MenuItem>
          ) : null}
          {reorder.down !== undefined ? (
            <MenuItem
              icon={<ArrowDown size={16} aria-hidden />}
              onSelect={() => {
                reorder.move(reorder.down ?? null);
              }}
            >
              Move down
            </MenuItem>
          ) : null}
        </>
      ) : null}
      {canWrite ? (
        <>
          <MenuSeparator />
          {show === "active" ? (
            <>
              <MenuItem icon={<Archive size={16} aria-hidden />} onSelect={onArchive}>
                Archive
              </MenuItem>
              <MenuItem icon={<Trash2 size={16} aria-hidden />} onSelect={onTrash} danger>
                Move to trash
              </MenuItem>
            </>
          ) : show === "archived" ? (
            <>
              <MenuItem icon={<ArchiveRestore size={16} aria-hidden />} onSelect={onRestore}>
                Restore from archive
              </MenuItem>
              <MenuItem icon={<Trash2 size={16} aria-hidden />} onSelect={onTrash} danger>
                Move to trash
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem icon={<Undo2 size={16} aria-hidden />} onSelect={onRestore}>
                Restore from trash
              </MenuItem>
              {canPurge ? (
                <MenuItem
                  icon={<Trash2 size={16} aria-hidden />}
                  onSelect={onPurge}
                  danger
                  opensDialog
                >
                  Delete permanently…
                </MenuItem>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </Menu>
  );
}

// ---- Series -------------------------------------------------------------------------------

function SeriesPanel({
  canWrite,
  canPurge,
  sort,
  view,
  onCreateSeries,
}: {
  canWrite: boolean;
  canPurge: boolean;
  sort: LibraryLayout["sort"];
  view: LibraryLayout["view"];
  onCreateSeries: () => void;
}) {
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<LibraryShow>("active");
  const q = useDebounced(query.trim(), 250);
  const list = useLibraryList<SeriesDto>("/series", { q, show, sort, limit: "100" });
  const actions = useLibraryActions(list.reload);
  const [purge, setPurge] = useState<SeriesDto | null>(null);
  const ids = list.items.map((series) => series.id);
  const canReorder = canWrite && sort === "manual" && q === "" && show === "active";
  const router = useRouter();

  return (
    <div className="flex flex-col gap-4">
      <Toolbar query={query} setQuery={setQuery} show={show} setShow={setShow} label="Series" />
      {list.error ? (
        <p role="alert" className="text-danger">
          {list.error}
        </p>
      ) : null}
      {!list.loading && list.items.length === 0 && !list.error ? (
        <EmptyState
          icon={<BrandIcon name="book-series" size={56} />}
          title={
            q
              ? "No matching series"
              : show === "active"
                ? "No series yet"
                : `Nothing in ${SHOW_LABEL[show].toLowerCase()}`
          }
          actions={
            canWrite && show === "active" && !q ? (
              <Button
                variant="primary"
                icon={<BrandIcon name="book-series" size={22} />}
                onClick={onCreateSeries}
              >
                New series
              </Button>
            ) : undefined
          }
        >
          A series keeps related novels together in reading order.
        </EmptyState>
      ) : null}
      <ul
        className={cn(
          view === "grid"
            ? "grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
            : "flex flex-col divide-y divide-rule rounded-[var(--radius-panel)] border border-rule",
        )}
      >
        {list.items.map((series) => {
          const up = neighbourFor(ids, series.id, -1);
          const down = neighbourFor(ids, series.id, 1);
          // Actions follow the series' own state, not the current filter.
          const state: LibraryShow = series.deletedAt
            ? "trash"
            : series.archivedAt
              ? "archived"
              : "active";
          const href = state === "trash" ? null : `/series/${series.id}`;
          const count = `${String(series.books.length)} ${series.books.length === 1 ? "book" : "books"}`;
          const menu = (
            <Menu
              label={`Actions for ${series.title}`}
              trigger={
                <IconButton
                  label={`Actions for ${series.title}`}
                  icon={<MoreHorizontal size={16} aria-hidden />}
                />
              }
            >
              {href ? (
                <MenuItem
                  icon={<BookOpen size={16} aria-hidden />}
                  onSelect={() => {
                    router.push(href);
                  }}
                >
                  Open series
                </MenuItem>
              ) : null}
              {canReorder && state === "active" && up !== undefined ? (
                <MenuItem
                  icon={<ArrowUp size={16} aria-hidden />}
                  onSelect={() => void actions.moveSeries(series, up)}
                >
                  Move up
                </MenuItem>
              ) : null}
              {canReorder && state === "active" && down !== undefined ? (
                <MenuItem
                  icon={<ArrowDown size={16} aria-hidden />}
                  onSelect={() => void actions.moveSeries(series, down)}
                >
                  Move down
                </MenuItem>
              ) : null}
              {canWrite ? <MenuSeparator /> : null}
              {canWrite && state === "active" ? (
                <MenuItem
                  icon={<Archive size={16} aria-hidden />}
                  onSelect={() => void actions.seriesLifecycle(series, "archive")}
                >
                  Archive series and its books
                </MenuItem>
              ) : null}
              {canWrite && state === "archived" ? (
                <MenuItem
                  icon={<ArchiveRestore size={16} aria-hidden />}
                  onSelect={() => void actions.seriesLifecycle(series, "unarchive")}
                >
                  Restore from archive
                </MenuItem>
              ) : null}
              {canWrite && state !== "trash" ? (
                <MenuItem
                  icon={<Trash2 size={16} aria-hidden />}
                  danger
                  onSelect={() => void actions.seriesLifecycle(series, "trash")}
                >
                  Move to trash
                </MenuItem>
              ) : null}
              {canWrite && state === "trash" ? (
                <MenuItem
                  icon={<Undo2 size={16} aria-hidden />}
                  onSelect={() => void actions.seriesLifecycle(series, "untrash")}
                >
                  Restore from trash
                </MenuItem>
              ) : null}
              {canPurge && state === "trash" ? (
                <MenuItem
                  icon={<Trash2 size={16} aria-hidden />}
                  danger
                  opensDialog
                  onSelect={() => {
                    setPurge(series);
                  }}
                >
                  Delete permanently…
                </MenuItem>
              ) : null}
            </Menu>
          );
          const title = href ? (
            <Link href={href} className="font-semibold hover:underline">
              {series.title}
            </Link>
          ) : (
            <span className="font-semibold">{series.title}</span>
          );
          return view === "list" ? (
            <li key={series.id} className="flex items-center gap-3 p-2" data-series-id={series.id}>
              <CoverArt cover={series.cover} title={series.title} className="w-10 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="truncate">{title}</div>
                <div className="text-xs text-ink-muted">{count}</div>
              </div>
              {menu}
            </li>
          ) : (
            <li key={series.id} className="flex flex-col gap-2" data-series-id={series.id}>
              <CoverArt cover={series.cover} title={series.title} />
              <div className="flex items-start gap-1">
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-2 leading-snug">{title}</div>
                  <div className="text-xs text-ink-muted">{count}</div>
                </div>
                {menu}
              </div>
            </li>
          );
        })}
      </ul>
      <PurgeDialog
        kind="series"
        target={purge}
        onOpenChange={(open) => {
          if (!open) setPurge(null);
        }}
        onPurged={list.reload}
      />
    </div>
  );
}
