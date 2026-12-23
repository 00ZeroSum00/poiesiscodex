"use client";

import { monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { cn } from "@/components/ui/cn.ts";
import { SelectField } from "@/components/ui/field.tsx";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import { PlanDialogs } from "@/features/plan/plan-dialogs.tsx";
import {
  PlanContext,
  isDragData,
  type DropNodeData,
  type DropParentData,
  type PlanContextValue,
  type PlanDialog,
} from "@/features/plan/plan-shared.tsx";
import { MatrixView } from "@/features/plan/matrix-view.tsx";
import { CardSettings, StructureView } from "@/features/plan/plan-views.tsx";
import { useMatrix } from "@/features/plan/use-matrix.ts";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import {
  allChapters,
  counts,
  dropIntoParent,
  dropOnNode,
  filterStructure,
  isFiltering,
  NO_FILTER,
  numbering,
  type PlanFilter,
} from "@/features/plan/structure-ops.ts";
import { useStructure } from "@/features/plan/use-structure.ts";
import {
  SCENE_STATUS_LABEL,
  SCENE_STATUSES,
  type SceneStatus,
} from "@/shared/schemas/structure.ts";

// The Plan workspace (PLN-005…007, PLN-012, PLN-019): Grid and Outline over one store,
// with search and filters, collapsible acts and chapters, keyboard moves in every node's
// menu and drag and drop on the unfiltered view.

function plural(n: number, one: string, many: string) {
  return `${String(n)} ${n === 1 ? one : many}`;
}

function useCollapsed(novelId: string) {
  const key = `poiesis.plan.collapsed:${novelId}`;
  // UI state only (ADR-048). Reading storage during the first render is safe: nothing
  // that depends on it is drawn until the outline has loaded in the browser.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
      return Array.isArray(stored)
        ? new Set(stored.filter((value): value is string => typeof value === "string"))
        : new Set();
    } catch {
      return new Set();
    }
  });
  const save = useCallback(
    (next: Set<string>) => {
      setCollapsed(next);
      try {
        window.localStorage.setItem(key, JSON.stringify([...next]));
      } catch {
        // Storage may be full or blocked; collapsing still works for this visit.
      }
    },
    [key],
  );
  return [collapsed, save] as const;
}

export function PlanWorkspace({ novelId, canWrite }: { novelId: string; canWrite: boolean }) {
  const store = useStructure(novelId);
  const { layout, updateLayout } = useLayout();
  const view = layout.plan.view;
  const showSummaries = layout.plan.summaries;
  const { cardSize, arrangement, mentions: showMentions } = layout.plan;
  const [filter, setFilter] = useState<PlanFilter>(NO_FILTER);
  const [dialog, setDialog] = useState<PlanDialog | null>(null);
  const [collapsed, setCollapsed] = useCollapsed(novelId);
  const structure = store.structure;
  const codex = useOptionalCodex();
  const matrix = useMatrix(novelId, structure, codex?.revision ?? 0);
  const filtering = isFiltering(filter);
  const canReorder = canWrite && !filtering;

  const latest = useRef(structure);
  useEffect(() => {
    latest.current = structure;
  }, [structure]);
  const { move } = store;

  // One monitor turns any drop into the same move a keyboard user makes from the menu.
  useEffect(() => {
    if (!canReorder) return;
    return monitorForElements({
      canMonitor: ({ source }) => isDragData(source.data),
      onDrop: ({ source, location }) => {
        const current = latest.current;
        const target = location.current.dropTargets[0]?.data;
        if (!current || !target || !isDragData(source.data)) return;
        const { kind, id } = source.data;
        if (target.plan === "drop-node") {
          const data = target as unknown as DropNodeData;
          if (data.kind !== kind) return;
          const destination = dropOnNode(current, kind, id, data.id, data.edge);
          if (destination) void move(kind, id, destination);
        } else if (target.plan === "drop-parent" && kind !== "act") {
          const data = target as unknown as DropParentData;
          if (data.accepts !== kind) return;
          void move(kind, id, dropIntoParent(current, kind, id, data.id));
        }
      },
    });
  }, [canReorder, move]);

  const numbers = useMemo(
    () =>
      structure
        ? numbering(structure)
        : { acts: new Map<string, number>(), chapters: new Map<string, number>() },
    [structure],
  );
  const visible = useMemo(
    () => (structure ? filterStructure(structure, filter) : null),
    [filter, structure],
  );

  const toggleCollapsed = useCallback(
    (id: string) => {
      const next = new Set(collapsed);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setCollapsed(next);
    },
    [collapsed, setCollapsed],
  );

  const context = useMemo<PlanContextValue | null>(
    () =>
      structure
        ? {
            store,
            structure,
            numbers,
            canWrite,
            canReorder,
            showSummaries,
            cardSize,
            arrangement,
            showMentions,
            matrix,
            openDialog: setDialog,
            collapsed,
            toggleCollapsed,
          }
        : null,
    [
      arrangement,
      canReorder,
      canWrite,
      cardSize,
      collapsed,
      matrix,
      numbers,
      showMentions,
      showSummaries,
      store,
      structure,
      toggleCollapsed,
    ],
  );

  if (store.loadError && !structure) {
    return (
      <section className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-title font-semibold">Plan</h1>
        <p role="alert" className="mt-3 text-danger">
          {store.loadError}
        </p>
        <Button
          className="mt-3"
          onClick={() => {
            void store.reload();
          }}
        >
          Try again
        </Button>
      </section>
    );
  }
  if (!structure || !visible || !context) {
    return (
      <section className="mx-auto max-w-3xl px-4 py-8" aria-busy>
        <h1 className="text-title font-semibold">Plan</h1>
        <p className="mt-3 text-ink-muted">Loading the outline…</p>
      </section>
    );
  }

  const total = counts(structure);
  const shown = counts(visible);
  const empty = structure.acts.length === 0;
  const collapsibleIds = [
    ...structure.acts.map((a) => a.id),
    ...allChapters(structure).map((c) => c.id),
  ];
  const allCollapsed = collapsibleIds.length > 0 && collapsibleIds.every((id) => collapsed.has(id));

  return (
    <PlanContext.Provider value={context}>
      <section aria-labelledby="plan-heading" className="flex flex-col gap-4 px-4 py-5 sm:px-6">
        <header className="flex flex-wrap items-center gap-3">
          <div className="mr-auto">
            <h1 id="plan-heading" className="text-title font-semibold">
              Plan
            </h1>
            <p className="text-xs text-ink-muted" data-testid="plan-counts">
              {plural(total.acts, "act", "acts")} · {plural(total.chapters, "chapter", "chapters")}{" "}
              · {plural(total.scenes, "scene", "scenes")}
            </p>
          </div>
          <div
            role="group"
            aria-label="View"
            className="inline-flex rounded-[var(--radius-control)] border border-rule p-0.5"
          >
            {(
              [
                ["grid", "Grid", <BrandIcon key="g" name="layout" size={22} />],
                ["outline", "Outline", <BrandIcon key="o" name="story-outline" size={22} />],
                ["matrix", "Matrix", <BrandIcon key="m" name="character-network" size={22} />],
              ] as const
            ).map(([value, label, icon]) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => {
                  updateLayout({ plan: { view: value } });
                }}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-[calc(var(--radius-control)-2px)] px-2.5 text-control",
                  view === value
                    ? "bg-accent-wash font-medium text-ink"
                    : "text-ink-muted hover:bg-sunken",
                )}
              >
                {icon}
                {label}
              </button>
            ))}
          </div>
          {canWrite ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                icon={<BrandIcon name="chapter-stack" size={22} />}
                onClick={() => {
                  void store.createAct();
                }}
              >
                Add act
              </Button>
              <Button
                icon={<BrandIcon name="castle-blueprint" size={22} />}
                onClick={() => {
                  setDialog({ type: "templates" });
                }}
              >
                Templates
              </Button>
              <Button
                icon={<BrandIcon name="story-outline" size={22} />}
                onClick={() => {
                  setDialog({ type: "outline" });
                }}
              >
                From outline
              </Button>
              <Button
                icon={<BrandIcon name="package-import" size={22} />}
                onClick={() => {
                  setDialog({ type: "import" });
                }}
              >
                Import file
              </Button>
              <Button
                icon={<BrandIcon name="tag" size={22} />}
                onClick={() => {
                  setDialog({ type: "labels" });
                }}
              >
                Labels
              </Button>
              <Button
                icon={<BrandIcon name="archive-hall" size={22} />}
                onClick={() => {
                  setDialog({ type: "archive" });
                }}
              >
                Archive
              </Button>
            </div>
          ) : null}
        </header>

        {empty ? null : (
          <div className="flex flex-wrap items-center gap-3">
            <form
              role="search"
              className="min-w-48 flex-1"
              onSubmit={(e) => {
                e.preventDefault();
              }}
            >
              <label htmlFor="plan-search" className="sr-only">
                Search the outline
              </label>
              <div className="relative">
                <Search
                  size={14}
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-ink-muted"
                />
                <input
                  id="plan-search"
                  type="search"
                  placeholder="Search titles, summaries and POV"
                  value={filter.query}
                  onChange={(e) => {
                    setFilter((f) => ({ ...f, query: e.target.value }));
                  }}
                  className="h-9 w-full rounded-[var(--radius-control)] border border-control-rule bg-paper pr-2 pl-7 text-ink"
                />
              </div>
            </form>
            <SelectField
              label="Label"
              hideLabel
              value={filter.labelId ?? ""}
              options={[
                { value: "", label: "All labels" },
                ...structure.labels.map((l) => ({ value: l.id, label: l.name })),
              ]}
              onChange={(e) => {
                setFilter((f) => ({ ...f, labelId: e.target.value || null }));
              }}
            />
            <SelectField
              label="Status"
              hideLabel
              value={filter.status ?? ""}
              options={[
                { value: "", label: "All statuses" },
                ...SCENE_STATUSES.map((s) => ({ value: s, label: SCENE_STATUS_LABEL[s] })),
              ]}
              onChange={(e) => {
                setFilter((f) => ({
                  ...f,
                  status: (e.target.value || null) as SceneStatus | null,
                }));
              }}
            />
            <label className="inline-flex h-9 items-center gap-1.5">
              <input
                type="checkbox"
                checked={showSummaries}
                onChange={(e) => {
                  updateLayout({ plan: { summaries: e.target.checked } });
                }}
              />
              Summaries
            </label>
            {view === "grid" ? <CardSettings /> : null}
            <Button
              variant="ghost"
              onClick={() => {
                setCollapsed(allCollapsed ? new Set() : new Set(collapsibleIds));
              }}
            >
              {allCollapsed ? "Expand all" : "Collapse all"}
            </Button>
          </div>
        )}

        {filtering ? (
          <p
            role="status"
            className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] bg-sunken px-3 py-2"
          >
            Showing {plural(shown.scenes, "scene", "scenes")} of {String(total.scenes)}. Moving is
            turned off while filtering.
            <Button
              variant="ghost"
              onClick={() => {
                setFilter(NO_FILTER);
              }}
            >
              Clear filters
            </Button>
          </p>
        ) : null}

        {empty ? (
          <div className="rounded-[var(--radius-panel)] border border-dashed border-rule bg-surface px-6 py-10 text-center">
            <BrandIcon name="story-arc" size={72} className="mx-auto mb-3" />
            <h2 className="text-lg font-semibold">Start your outline</h2>
            <p className="mx-auto mt-1 max-w-prose text-ink-muted">
              Organise the story into acts, chapters and scenes. Start from a template or add an act
              and build it up.
            </p>
            {canWrite ? (
              <div className="mt-4 flex justify-center gap-2">
                <Button
                  variant="primary"
                  icon={<BrandIcon name="chapter-stack" size={22} />}
                  onClick={() => {
                    void store.createAct();
                  }}
                >
                  Add the first act
                </Button>
                <Button
                  icon={<BrandIcon name="castle-blueprint" size={22} />}
                  onClick={() => {
                    setDialog({ type: "templates" });
                  }}
                >
                  Use a template
                </Button>
                <Button
                  icon={<BrandIcon name="story-outline" size={22} />}
                  onClick={() => {
                    setDialog({ type: "outline" });
                  }}
                >
                  Paste an outline
                </Button>
                <Button
                  icon={<BrandIcon name="package-import" size={22} />}
                  onClick={() => {
                    setDialog({ type: "import" });
                  }}
                >
                  Import a manuscript
                </Button>
              </div>
            ) : null}
          </div>
        ) : visible.acts.length === 0 ? (
          <p className="text-ink-muted">Nothing matches these filters.</p>
        ) : view === "matrix" ? (
          <MatrixView structure={visible} matrix={matrix} />
        ) : (
          <StructureView structure={visible} layout={view} />
        )}

        <p aria-live="polite" className="sr-only" data-testid="plan-announcer">
          {store.announcement}
        </p>
      </section>
      <PlanDialogs
        dialog={dialog}
        onClose={() => {
          setDialog(null);
        }}
      />
    </PlanContext.Provider>
  );
}
