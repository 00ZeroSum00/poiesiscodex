"use client";

import { Segmented } from "@/components/ui/segmented.tsx";
import { ArrowLeftRight, ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import { WorldNav } from "@/features/chronology/chronology-workspace.tsx";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { EntryAvatar } from "@/features/codex/codex-ui.tsx";
import { GraphCanvas } from "@/features/graph/graph-canvas.tsx";
import type { GraphMemory } from "@/features/graph/graph-stage.ts";
import { PlaceSaver } from "@/features/graph/place-saver.ts";
import { SharedScenes } from "@/features/graph/shared-scenes.tsx";
import {
  NO_GRAPH_FILTERS,
  NO_KIND,
  adjacency,
  companions,
  filterGraph,
  mostShared,
  relationKinds,
  sceneCount,
  showsTogether,
  startingMinimum,
  type AdjacentDto,
  type CompanionDto,
  type FamilyFilter,
  type GraphDto,
  type GraphFilters,
  type GraphView,
  type LinkMode,
  type Point,
} from "@/shared/graph/graph.ts";
import { CODEX_TYPES, CODEX_TYPE_PLURAL, type CodexType } from "@/shared/schemas/codex.ts";

// World → Graph (P14-07, P17-06, ADR-130/131/139, EXN-005/014/015): the relations entered in
// the Codex and who appears together in scenes, as a moving graph and as an adjacency list. Both are drawn from one filtered set, so they always agree, and
// both reload whenever a Codex change is made in this window (e.g. in the entry panel).

type ViewMode = "graph" | "list";

const LINKS: { value: LinkMode; label: string }[] = [
  { value: "both", label: "Both" },
  { value: "relations", label: "Relations" },
  { value: "together", label: "Appear together" },
];
const NO_TYPES: ReadonlySet<CodexType> = new Set();

const count = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

export function GraphWorkspace({
  novelId,
  novelTitle,
  initialEntryId,
}: {
  novelId: string;
  novelTitle: string;
  initialEntryId: string | null;
}) {
  const codex = useOptionalCodex();
  const revision = codex?.revision ?? 0;
  const router = useRouter();
  const [graph, setGraph] = useState<GraphDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filters, setFilters] = useState<GraphFilters>(NO_GRAPH_FILTERS);
  const [mode, setMode] = useState<ViewMode>("graph");
  const [focusId, setFocusId] = useState<string | null>(initialEntryId);
  const latest = useRef(0);
  const placedInitial = useRef(false);
  const startedMinimum = useRef(false);
  const [memory] = useState<GraphMemory>(() => ({ positions: new Map(), pinned: new Set() }));
  const [emphasised, setEmphasised] = useState(NO_TYPES);
  const [pair, setPair] = useState<{ a: string; b: string } | null>(null);

  /** Where entries were put, as kept on the server (P18-03). */
  const [places, setPlaces] = useState<ReadonlyMap<string, Point>>(() => new Map());
  const [placeError, setPlaceError] = useState<string | null>(null);
  /** Raised to read the graph again after a place changed elsewhere. */
  const [reloads, setReloads] = useState(0);
  const [saver] = useState(
    () =>
      new PlaceSaver({
        put: async (entryId, at, expectedVersion) =>
          (
            await apiFetch<{ version: number }>(`/novels/${novelId}/graph/places`, {
              method: "PUT",
              body: { entryId, at, expectedVersion },
            })
          ).version,
        isConflict: (error) => error instanceof ApiClientError && error.code === "version_conflict",
        onConflict: () => {
          setPlaceError(
            "That entry was also moved in another window. The place kept there is shown now.",
          );
          setReloads((n) => n + 1);
        },
        onError: (_, error) => {
          setPlaceError(
            errorMessage(error, "The new place could not be kept. Drag the entry again to retry."),
          );
        },
      }),
  );

  const load = useCallback(() => {
    const request = ++latest.current;
    apiFetch<GraphDto>(`/novels/${novelId}/graph`)
      .then((data) => {
        if (request !== latest.current) return;
        saver.load(data.places);
        // A place still on its way to the server is newer than what was just read.
        setPlaces((current) => {
          const next = new Map<string, Point>();
          for (const { entryId, x, y } of data.places)
            if (!saver.unsaved.has(entryId)) next.set(entryId, { x, y });
          for (const id of saver.unsaved) {
            const p = current.get(id);
            if (p) next.set(id, p);
          }
          return next;
        });
        setGraph(data);
        setLoadError(null);
        // A long novel has thousands of pairs: start with those that share the most scenes.
        if (!startedMinimum.current) {
          startedMinimum.current = true;
          const minScenes = startingMinimum(data);
          setFilters((f) => ({ ...f, minScenes }));
        }
        // Opened from an entry ("Show in graph"): if it has no relation, still show it.
        if (!placedInitial.current && initialEntryId) {
          placedInitial.current = true;
          const linked = filterGraph(data, {
            ...NO_GRAPH_FILTERS,
            minScenes: startingMinimum(data),
          }).nodes.some((n) => n.id === initialEntryId);
          if (!linked && data.nodes.some((n) => n.id === initialEntryId))
            setFilters((f) => ({ ...f, unlinked: true }));
        }
      })
      .catch((error: unknown) => {
        if (request !== latest.current) return;
        setLoadError(errorMessage(error, "The graph could not be loaded."));
      });
  }, [novelId, initialEntryId, saver]);

  useEffect(() => {
    load();
  }, [load, revision, reloads]);

  // Text saved moments ago is still being checked for names: look again shortly.
  useEffect(() => {
    if (!graph || graph.pendingScenes === 0) return;
    const timer = setTimeout(load, 3000);
    return () => {
      clearTimeout(timer);
    };
  }, [graph, load]);

  const view = useMemo<GraphView>(
    () =>
      graph
        ? filterGraph(graph, filters)
        : { nodes: [], edges: [], together: [], togetherMatched: 0 },
    [graph, filters],
  );
  const adjacent = useMemo(() => adjacency(view), [view]);
  const company = useMemo(() => companions(view), [view]);
  const most = useMemo(() => (graph ? mostShared(graph) : 0), [graph]);
  const nameOf = (id: string) => graph?.nodes.find((n) => n.id === id)?.name ?? "";
  const kinds = useMemo(() => (graph ? relationKinds(graph) : []), [graph]);
  const types = useMemo(
    () => CODEX_TYPES.filter((t) => graph?.nodes.some((n) => n.type === t)),
    [graph],
  );
  const shownFocus = focusId && adjacent.has(focusId) ? focusId : null;

  const open = (id: string) => {
    if (codex) codex.openEntry(id, "mentions");
    else router.push(`/novels/${novelId}/write?openEntry=${encodeURIComponent(id)}`);
  };
  const place = (id: string, at: Point | null) => {
    setPlaceError(null);
    setPlaces((current) => {
      const next = new Map(current);
      if (at) next.set(id, at);
      else next.delete(id);
      return next;
    });
    saver.save(id, at);
  };
  const resetPlaces = async (): Promise<boolean> => {
    setPlaceError(null);
    try {
      await saver.idle();
      await apiFetch(`/novels/${novelId}/graph/places`, { method: "DELETE" });
    } catch (error) {
      setPlaceError(errorMessage(error, "The layout could not be reset. Try again."));
      return false;
    }
    saver.cleared();
    setPlaces(new Map());
    return true;
  };
  const openPair = (a: string, b: string) => {
    setPair({ a, b });
  };
  const set = (patch: Partial<GraphFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  };
  const filtered =
    filters.type !== "" ||
    filters.tagId !== "" ||
    filters.kind !== "" ||
    filters.family !== "all" ||
    filters.links !== "both" ||
    (showsTogether(filters) && filters.minScenes > 1);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-title font-semibold">Graph</h1>
        <p className="max-w-prose text-ink-muted">
          The relations you have entered between Codex entries, and who appears together in the
          scenes of this novel. Appearing together never makes a relation: add or change those on an
          entry’s Relations tab.
        </p>
      </div>
      <WorldNav novelId={novelId} current="graph" />

      <div className="flex flex-wrap items-end gap-3">
        <Segmented
          legend="View"
          name="graph-view"
          value={mode}
          onChange={setMode}
          options={[
            { value: "graph", label: "Graph" },
            { value: "list", label: "List" },
          ]}
        />
        <Segmented
          legend="Links"
          name="graph-links"
          value={filters.links}
          options={LINKS}
          onChange={(value) => {
            // Kind and family describe relations, so they go with them.
            set(
              value === "together" ? { links: value, kind: "", family: "all" } : { links: value },
            );
          }}
        />
        {showsTogether(filters) && most > 1 ? (
          <label className="flex flex-col gap-1">
            <span className="font-medium">
              Minimum shared scenes: <span className="tabular-nums">{filters.minScenes}</span>
            </span>
            <input
              type="range"
              min={1}
              max={most}
              step={1}
              value={filters.minScenes}
              aria-label="Minimum shared scenes"
              aria-valuetext={sceneCount(filters.minScenes)}
              className="h-8 w-52 accent-[var(--accent)]"
              onChange={(e) => {
                set({ minScenes: Number(e.target.value) });
              }}
            />
          </label>
        ) : null}
      </div>

      <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <legend className="sr-only">Filters</legend>
        <SelectField
          label="Entry type"
          value={filters.type}
          onChange={(e) => {
            set({ type: e.target.value as CodexType | "" });
          }}
          options={[
            { value: "", label: "All types" },
            ...types.map((t) => ({ value: t, label: CODEX_TYPE_PLURAL[t] })),
          ]}
        />
        <SelectField
          label="Tag"
          value={filters.tagId}
          onChange={(e) => {
            set({ tagId: e.target.value });
          }}
          options={[
            { value: "", label: "Any tag" },
            ...(graph?.tags ?? []).map((t) => ({ value: t.id, label: t.name })),
          ]}
        />
        <SelectField
          label="Relation kind"
          value={filters.kind}
          disabled={filters.links === "together"}
          onChange={(e) => {
            set({ kind: e.target.value });
          }}
          options={[
            { value: "", label: "All kinds" },
            ...kinds.map((k) => ({ value: k, label: k === NO_KIND ? "No kind given" : k })),
          ]}
        />
        <SelectField
          label="Family"
          value={filters.family}
          disabled={filters.links === "together"}
          onChange={(e) => {
            set({ family: e.target.value as FamilyFilter });
          }}
          options={[
            { value: "all", label: "All relations" },
            { value: "family", label: "Family links only" },
            { value: "other", label: "Other relations only" },
          ]}
        />
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input
            type="checkbox"
            checked={filters.unlinked}
            onChange={(e) => {
              set({ unlinked: e.target.checked });
            }}
          />
          Include entries without links
        </label>
      </fieldset>

      <div className="flex flex-col gap-3">
        {loadError ? (
          <p role="alert" className="text-danger">
            {loadError}{" "}
            <Button variant="ghost" onClick={load}>
              Try again
            </Button>
          </p>
        ) : graph === null ? (
          <p className="text-ink-muted">Loading the graph…</p>
        ) : view.nodes.length === 0 ? (
          <div className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-dashed border-rule p-4 text-ink-muted">
            <p>
              {graph.edges.length === 0 && graph.together.length === 0 && !filtered
                ? graph.nodes.length === 0
                  ? "No Codex entries yet. Add characters, places and more from the Codex in Write."
                  : "No links yet. Add relations on a Codex entry’s Relations tab, or name two entries in the same scene; they appear here."
                : "No entries or links match these filters."}
            </p>
            {filtered ? (
              <Button
                variant="ghost"
                className="self-start"
                onClick={() => {
                  setFilters({ ...NO_GRAPH_FILTERS, unlinked: filters.unlinked });
                }}
              >
                Clear filters
              </Button>
            ) : (
              <Link className="self-start underline" href={`/novels/${novelId}/write`}>
                Go to Write
              </Link>
            )}
          </div>
        ) : (
          <>
            {graph.pendingScenes > 0 && showsTogether(filters) ? (
              <p className="text-sm text-ink-muted" role="status">
                {`Still checking ${sceneCount(graph.pendingScenes)} for names; the links update by themselves.`}
              </p>
            ) : null}
            <p className="text-sm text-ink-muted" aria-live="polite">
              {`${count(view.nodes.length, "entry", "entries")}, ${count(view.edges.length, "relation", "relations")} and ${count(view.together.length, "appear-together link", "appear-together links")} shown.`}
              {view.togetherMatched > view.together.length
                ? ` These are the strongest of ${view.togetherMatched.toLocaleString("en")}: raise the minimum or filter to see a complete set.`
                : null}
              {most > 0 && filters.links === "both" && !showsTogether(filters)
                ? " A relation kind or family filter shows matching relations only."
                : null}
            </p>
            {placeError ? (
              <p role="alert" className="text-sm text-danger">
                {placeError}
              </p>
            ) : null}
            {mode === "graph" ? (
              <GraphCanvas
                title={novelTitle}
                places={places}
                onPlace={place}
                onReset={resetPlaces}
                view={view}
                adjacent={adjacent}
                company={company}
                memory={memory}
                emphasised={emphasised}
                onEmphasise={setEmphasised}
                focusId={shownFocus}
                onFocus={setFocusId}
                onOpen={open}
                onPair={openPair}
              />
            ) : (
              <AdjacencyList
                view={view}
                adjacent={adjacent}
                company={company}
                onPair={openPair}
                onOpen={open}
                onShow={(id) => {
                  setFocusId(id);
                  setMode("graph");
                }}
              />
            )}
          </>
        )}
      </div>
      {pair ? (
        <SharedScenes
          novelId={novelId}
          pair={pair}
          names={{ a: nameOf(pair.a), b: nameOf(pair.b) }}
          onClose={() => {
            setPair(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** The list equal of the graph: every shown entry with its shown links. */
function AdjacencyList({
  view,
  adjacent,
  company,
  onPair,
  onOpen,
  onShow,
}: {
  view: GraphView;
  adjacent: Map<string, AdjacentDto[]>;
  company: Map<string, CompanionDto[]>;
  onPair: (a: string, b: string) => void;
  onOpen: (id: string) => void;
  onShow: (id: string) => void;
}) {
  return (
    <ul aria-label="Relations by entry" className="flex flex-col gap-3">
      {view.nodes.map((node) => {
        const items = adjacent.get(node.id) ?? [];
        const beside = company.get(node.id) ?? [];
        return (
          <li
            key={node.id}
            className="rounded-[var(--radius-panel)] border border-rule p-3"
            data-entry={node.id}
          >
            <div className="flex flex-wrap items-center gap-2">
              <EntryAvatar type={node.type} thumbnail={null} color={node.color} size={22} />
              <h2 className="font-medium">
                <button
                  type="button"
                  className="text-left hover:underline"
                  onClick={() => {
                    onOpen(node.id);
                  }}
                >
                  {node.name}
                </button>
              </h2>
              {node.scope === "series" ? (
                <span className="rounded-full border border-rule px-1.5 text-label text-ink-muted">
                  Series
                </span>
              ) : null}
              <Button
                variant="ghost"
                className="ml-auto"
                aria-label={`Show in graph: ${node.name}`}
                onClick={() => {
                  onShow(node.id);
                }}
              >
                Show in graph
              </Button>
            </div>
            {items.length === 0 ? (
              beside.length === 0 ? (
                <p className="mt-1 text-sm text-ink-muted">No links shown.</p>
              ) : null
            ) : (
              <ul aria-label={`Relations of ${node.name}`} className="mt-2 flex flex-col gap-1">
                {items.map((item) => (
                  <li
                    key={`${item.edge.id}:${item.other.id}`}
                    className="flex flex-wrap items-center gap-1.5 text-sm"
                  >
                    <span aria-hidden className="text-ink-muted">
                      {item.edge.directional ? (
                        <ArrowRight
                          size={14}
                          className={item.edge.targetId === node.id ? "rotate-180" : ""}
                        />
                      ) : (
                        <ArrowLeftRight size={14} />
                      )}
                    </span>
                    <span className="text-ink-muted">{item.label}</span>{" "}
                    <button
                      type="button"
                      className="hover:underline"
                      onClick={() => {
                        onOpen(item.other.id);
                      }}
                    >
                      {item.other.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {beside.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-sm">
                <span className="text-ink-muted">Appears with</span>
                <ul
                  aria-label={`Entries that appear with ${node.name}`}
                  className="contents list-none"
                >
                  {beside.map((item) => (
                    <li key={item.other.id}>
                      <button
                        type="button"
                        className="rounded-full border border-dashed border-rule px-2 hover:bg-sunken"
                        onClick={() => {
                          onPair(node.id, item.other.id);
                        }}
                      >
                        {item.other.name}{" "}
                        <span className="text-ink-muted">· {sceneCount(item.scenes)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
