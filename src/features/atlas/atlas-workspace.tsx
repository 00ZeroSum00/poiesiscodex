"use client";

import { MapPin, Pentagon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import { FeatureDialog } from "@/features/atlas/feature-dialog.tsx";
import { LayersPanel } from "@/features/atlas/layers-panel.tsx";
import { MapViewer, type MapViewerHandle } from "@/features/atlas/map-viewer.tsx";
import { WorldNav } from "@/features/chronology/chronology-workspace.tsx";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { LABEL_SWATCH } from "@/features/plan/plan-shared.tsx";
import { labelPoint, pointsProblem, type MapPoint } from "@/shared/atlas/geometry.ts";
import { libraryImageUrl } from "@/shared/schemas/assets.ts";
import type {
  MapDto,
  MapFeatureDto,
  MapFeatureKind,
  MapSummaryDto,
} from "@/shared/schemas/atlas.ts";

// World → Atlas (P14-05, ADR-129, EXN-004): a map from the Library with its layers, markers
// and regions. Place a marker by clicking or by entering a position; draw a region point by
// point (clicks, or Enter at the crosshair); show and hide layers. The list of markers and
// regions beside the picture is its accessible equal: everything on the map is in it.

type Placing =
  | { mode: "marker" }
  | { mode: "region"; points: MapPoint[] }
  | { mode: "move"; feature: MapFeatureDto }
  | { mode: "redraw"; feature: MapFeatureDto; points: MapPoint[] };

interface DialogState {
  feature: MapFeatureDto | null;
  kind: MapFeatureKind;
  points: MapPoint[];
}

const percent = (fraction: number) => `${(Math.round(fraction * 1000) / 10).toFixed(1)}%`;

function whereText(feature: MapFeatureDto): string {
  const p = feature.points[0];
  if (feature.kind === "marker" && p)
    return `Marker at ${percent(p.x)} across, ${percent(p.y)} down`;
  return `Region of ${String(feature.points.length)} points`;
}

export function AtlasWorkspace({
  novelId,
  canWrite,
  initialMapId,
  initialFeatureId,
}: {
  novelId: string;
  canWrite: boolean;
  initialMapId: string | null;
  initialFeatureId: string | null;
}) {
  const toast = useToast();
  const codex = useOptionalCodex();
  const viewer = useRef<MapViewerHandle>(null);
  const [maps, setMaps] = useState<MapSummaryDto[] | null>(null);
  const [mapId, setMapId] = useState<string | null>(initialMapId);
  const [map, setMap] = useState<MapDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shown, setShown] = useState<Set<string>>(new Set());
  const shownFor = useRef<{ mapId: string; known: Set<string> } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialFeatureId);
  const pendingFocus = useRef<string | null>(initialFeatureId);
  const [placing, setPlacing] = useState<Placing | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [deleting, setDeleting] = useState<MapFeatureDto | null>(null);

  // The maps this novel can see.
  useEffect(() => {
    let live = true;
    apiFetch<MapSummaryDto[]>(`/novels/${novelId}/maps`)
      .then((list) => {
        if (!live) return;
        setMaps(list);
        setMapId((current) =>
          current && list.some((m) => m.id === current) ? current : (list[0]?.id ?? null),
        );
      })
      .catch((error: unknown) => {
        if (live) setLoadError(errorMessage(error, "The maps could not be loaded."));
      });
    return () => {
      live = false;
    };
  }, [novelId]);

  /** Shows a map (fresh from the server); layers keep the visibility chosen this visit. */
  const showMap = useCallback((next: MapDto) => {
    const previous = shownFor.current;
    const known = previous?.mapId === next.id ? previous.known : new Set<string>();
    setShown((current) => {
      const result = new Set(previous?.mapId === next.id ? current : []);
      for (const layer of next.layers) {
        if (!known.has(layer.id) && layer.shownByDefault) result.add(layer.id);
      }
      for (const id of result) if (!next.layers.some((l) => l.id === id)) result.delete(id);
      return result;
    });
    shownFor.current = { mapId: next.id, known: new Set(next.layers.map((l) => l.id)) };
    setMap(next);
  }, []);

  const latest = useRef(0);
  const loadMap = useCallback(
    (id: string) => {
      const request = ++latest.current;
      apiFetch<MapDto>(`/maps/${id}`)
        .then((next) => {
          if (request !== latest.current) return;
          showMap(next);
          setLoadError(null);
        })
        .catch((error: unknown) => {
          if (request === latest.current)
            setLoadError(errorMessage(error, "The map could not be loaded."));
        });
    },
    [showMap],
  );

  useEffect(() => {
    if (!mapId) return;
    loadMap(mapId);
    // The address names the map, so a link or reload comes back to it.
    const params = new URLSearchParams(window.location.search);
    params.set("map", mapId);
    params.delete("feature");
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [mapId, loadMap]);

  // A feature named in the address (from "On maps") is brought into view once the map shows.
  useEffect(() => {
    const id = pendingFocus.current;
    const feature = id ? map?.features.find((f) => f.id === id) : undefined;
    if (!feature || !map) return;
    pendingFocus.current = null;
    if (feature.layerId && !shown.has(feature.layerId)) {
      setShown((current) => new Set(current).add(feature.layerId ?? ""));
    }
    const timer = setTimeout(() => {
      viewer.current?.centreOn(
        feature.kind === "marker"
          ? (feature.points[0] ?? { x: 0.5, y: 0.5 })
          : labelPoint(feature.points),
        2,
      );
    }, 50);
    return () => {
      clearTimeout(timer);
    };
  }, [map, shown]);

  // Starting to place focuses the map for keyboard placing — after the instructions above it
  // have been drawn, so the map doesn't shift under the pointer afterwards.
  const placingMode = placing?.mode ?? null;
  useEffect(() => {
    if (placingMode) viewer.current?.focus();
  }, [placingMode]);

  const visible = useMemo(
    () => map?.features.filter((f) => f.layerId === null || shown.has(f.layerId)) ?? [],
    [map, shown],
  );
  const selected = map?.features.find((f) => f.id === selectedId) ?? null;
  const editable = canWrite && map !== null && !map.archived && !map.trashed;
  const layerName = (id: string | null) =>
    id === null ? "No layer" : (map?.layers.find((l) => l.id === id)?.name ?? "No layer");

  const stale = useCallback(() => {
    toast.show({
      title: "This map was changed somewhere else. Your change was not saved.",
      description: "The latest version is shown.",
      tone: "danger",
    });
    if (mapId) loadMap(mapId);
  }, [toast, mapId, loadMap]);

  async function savePoints(feature: MapFeatureDto, points: MapPoint[], done: string) {
    try {
      await apiFetch<MapFeatureDto>(`/map-features/${feature.id}`, {
        method: "PATCH",
        body: { expectedVersion: feature.version, points },
      });
      toast.show({ title: done });
      setSelectedId(feature.id);
      if (mapId) loadMap(mapId);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "version_conflict") stale();
      else toast.show({ title: errorMessage(error), tone: "danger" });
    }
  }

  function place(point: MapPoint) {
    if (!placing) return;
    if (placing.mode === "marker") {
      setPlacing(null);
      setDialog({ feature: null, kind: "marker", points: [point] });
    } else if (placing.mode === "move") {
      setPlacing(null);
      void savePoints(placing.feature, [point], `Moved “${placing.feature.label}”`);
    } else {
      setPlacing({ ...placing, points: [...placing.points, point] });
    }
  }

  function finishRegion() {
    if (placing?.mode === "region") {
      setDialog({ feature: null, kind: "region", points: placing.points });
      setPlacing(null);
    } else if (placing?.mode === "redraw") {
      const { feature, points } = placing;
      setPlacing(null);
      void savePoints(feature, points, `Redrew “${feature.label}”`);
    }
  }

  function focusFeature(feature: MapFeatureDto) {
    setSelectedId(feature.id);
    if (feature.layerId && !shown.has(feature.layerId))
      setShown((current) => new Set(current).add(feature.layerId ?? ""));
    viewer.current?.centreOn(
      feature.kind === "marker"
        ? (feature.points[0] ?? { x: 0.5, y: 0.5 })
        : labelPoint(feature.points),
      2,
    );
  }

  const draft = placing?.mode === "region" || placing?.mode === "redraw" ? placing.points : [];
  const draftProblem = draft.length > 0 ? pointsProblem("region", draft) : null;

  if (loadError && !map) {
    return (
      <Frame novelId={novelId}>
        <p role="alert" className="text-danger">
          {loadError}
        </p>
      </Frame>
    );
  }
  if (maps === null) {
    return (
      <Frame novelId={novelId}>
        <p className="text-ink-muted">Loading maps…</p>
      </Frame>
    );
  }
  if (maps.length === 0) {
    return (
      <Frame novelId={novelId}>
        <div className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-dashed border-rule p-4 text-ink-muted">
          <p>No maps yet.</p>
          <p>
            A map is an image from your library with <strong>Map</strong> ticked. Add one in{" "}
            <Link className="underline" href="/">
              Library → Images
            </Link>{" "}
            (or tick Map on an image you have), for the whole library, its series or this novel.
          </p>
        </div>
      </Frame>
    );
  }

  return (
    <Frame novelId={novelId}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1 sm:max-w-sm">
          <SelectField
            label="Map"
            value={mapId ?? ""}
            onChange={(e) => {
              setPlacing(null);
              setSelectedId(null);
              setMapId(e.target.value);
            }}
            options={maps.map((m) => ({ value: m.id, label: m.title }))}
          />
        </div>
        {editable && !placing ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              icon={<MapPin size={14} aria-hidden />}
              onClick={() => {
                setSelectedId(null);
                setPlacing({ mode: "marker" });
              }}
            >
              Add marker
            </Button>
            <Button
              variant="secondary"
              icon={<Pentagon size={14} aria-hidden />}
              onClick={() => {
                setSelectedId(null);
                setPlacing({ mode: "region", points: [] });
              }}
            >
              Draw region
            </Button>
          </div>
        ) : null}
      </div>
      {map?.archived || map?.trashed ? (
        <p className="max-w-prose text-ink-muted">
          This map is {map.trashed ? "in the trash" : "archived"} in the library; restore it there
          to change it.
        </p>
      ) : null}

      {placing ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-panel)] border border-accent bg-accent-wash p-2"
        >
          <span className="min-w-0 flex-1">
            {placing.mode === "marker"
              ? "Click the map where the marker goes, or press Enter on the map to place it at the crosshair."
              : placing.mode === "move"
                ? `Click the new place for “${placing.feature.label}”, or press Enter on the map for the crosshair.`
                : `Click each corner in turn, or press Enter on the map at the crosshair. ${String(draft.length)} ${draft.length === 1 ? "point" : "points"}${draftProblem && draft.length >= 3 ? `: ${draftProblem}` : "."}`}
          </span>
          {placing.mode === "marker" ? (
            <Button
              variant="ghost"
              onClick={() => {
                setPlacing(null);
                setDialog({ feature: null, kind: "marker", points: [{ x: 0.5, y: 0.5 }] });
              }}
            >
              Enter a position…
            </Button>
          ) : null}
          {placing.mode === "region" || placing.mode === "redraw" ? (
            <>
              <Button
                variant="ghost"
                disabled={draft.length === 0}
                onClick={() => {
                  setPlacing({ ...placing, points: placing.points.slice(0, -1) });
                }}
              >
                Undo point
              </Button>
              <Button variant="primary" disabled={draftProblem !== null} onClick={finishRegion}>
                Finish region
              </Button>
            </>
          ) : null}
          <Button
            variant="ghost"
            onClick={() => {
              setPlacing(null);
            }}
          >
            Cancel
          </Button>
        </div>
      ) : null}

      {map ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <MapViewer
            ref={viewer}
            title={map.title}
            altText={map.altText}
            src={libraryImageUrl(map.assetId, "original")}
            width={map.width}
            height={map.height}
            features={visible}
            selectedId={selectedId}
            placing={placing?.mode ?? null}
            draft={draft}
            onPlace={place}
            onSelect={setSelectedId}
            onEscape={
              placing
                ? () => {
                    setPlacing(null);
                  }
                : undefined
            }
          />
          <div className="flex min-w-0 flex-col gap-5">
            {selected ? (
              <section
                aria-label={`Selected: ${selected.label}`}
                className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3"
              >
                <h2 className="font-semibold break-words">{selected.label}</h2>
                <p className="text-xs text-ink-muted">
                  {whereText(selected)} · {layerName(selected.layerId)}
                </p>
                {selected.notes ? <p className="whitespace-pre-wrap">{selected.notes}</p> : null}
                <FeatureLinks feature={selected} novelId={novelId} openEntry={codex?.openEntry} />
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      focusFeature(selected);
                    }}
                  >
                    Show on map
                  </Button>
                  {editable ? (
                    <>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setDialog({
                            feature: selected,
                            kind: selected.kind,
                            points: selected.points,
                          });
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setPlacing(
                            selected.kind === "marker"
                              ? { mode: "move", feature: selected }
                              : { mode: "redraw", feature: selected, points: [] },
                          );
                        }}
                      >
                        {selected.kind === "marker" ? "Move" : "Redraw"}
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setDeleting(selected);
                        }}
                      >
                        Delete
                      </Button>
                    </>
                  ) : null}
                </div>
              </section>
            ) : null}
            <LayersPanel
              map={map}
              shown={shown}
              onShownChange={(id, on) => {
                setShown((current) => {
                  const next = new Set(current);
                  if (on) next.add(id);
                  else next.delete(id);
                  return next;
                });
              }}
              canWrite={editable}
              onMap={showMap}
              onStale={stale}
            />
            <FeatureList map={map} shown={shown} selectedId={selectedId} onChoose={focusFeature} />
          </div>
        </div>
      ) : (
        <p className="text-ink-muted">Loading the map…</p>
      )}

      {dialog && map ? (
        <FeatureDialog
          novelId={novelId}
          map={map}
          feature={dialog.feature}
          kind={dialog.kind}
          points={dialog.points}
          onClose={() => {
            setDialog(null);
          }}
          onSaved={(saved) => {
            toast.show({
              title: dialog.feature ? `Saved “${saved.label}”` : `Added “${saved.label}”`,
            });
            setDialog(null);
            setSelectedId(saved.id);
            loadMap(map.id);
          }}
          onStale={() => {
            setDialog(null);
            stale();
          }}
        />
      ) : null}
      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete “${deleting?.label ?? ""}”?`}
        description="The marker or region and its links are deleted. The entries and scenes it was linked to stay. This can't be undone."
      >
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setDeleting(null);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              const feature = deleting;
              setDeleting(null);
              if (!feature || !map) return;
              apiFetch(`/map-features/${feature.id}`, {
                method: "DELETE",
                body: { expectedVersion: feature.version },
              })
                .then(() => {
                  toast.show({ title: `Deleted “${feature.label}”` });
                  setSelectedId(null);
                  loadMap(map.id);
                })
                .catch((error: unknown) => {
                  if (error instanceof ApiClientError && error.code === "version_conflict") stale();
                  else toast.show({ title: errorMessage(error), tone: "danger" });
                });
            }}
          >
            Delete
          </Button>
        </div>
      </Dialog>
    </Frame>
  );
}

function Frame({ novelId, children }: { novelId: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-title font-semibold">Atlas</h1>
        <p className="text-ink-muted">
          Your maps, with markers and regions linked to Codex entries and scenes.
        </p>
      </div>
      <WorldNav novelId={novelId} current="atlas" />
      {children}
    </div>
  );
}

function FeatureLinks({
  feature,
  novelId,
  openEntry,
}: {
  feature: MapFeatureDto;
  novelId: string;
  openEntry: ((id: string) => void) | undefined;
}) {
  const here = feature.scenes.filter((s) => s.novelId === novelId);
  const elsewhere = feature.scenes.length - here.length;
  if (feature.entries.length === 0 && feature.scenes.length === 0) return null;
  return (
    <ul aria-label={`Linked to ${feature.label}`} className="flex flex-wrap gap-1.5 text-xs">
      {feature.entries.map((entry) => (
        <li key={entry.id} className="rounded-full border border-rule px-2 py-0.5">
          {openEntry && entry.available ? (
            <button
              type="button"
              className="hover:underline"
              onClick={() => {
                openEntry(entry.id);
              }}
            >
              {entry.name}
            </button>
          ) : (
            <span className={entry.available ? "" : "text-ink-muted line-through"}>
              {entry.name}
            </span>
          )}
        </li>
      ))}
      {here.map((scene) => (
        <li key={scene.id} className="rounded-full border border-dashed border-rule px-2 py-0.5">
          <Link className="hover:underline" href={`/novels/${novelId}/write?scene=${scene.id}`}>
            Scene: {scene.title || "Untitled scene"}
          </Link>
        </li>
      ))}
      {elsewhere > 0 ? (
        <li className="px-1 py-0.5 text-ink-muted">
          and {String(elsewhere)} {elsewhere === 1 ? "scene" : "scenes"} in other books
        </li>
      ) : null}
    </ul>
  );
}

/** Every marker and region, by layer: the list equal of the picture. */
function FeatureList({
  map,
  shown,
  selectedId,
  onChoose,
}: {
  map: MapDto;
  shown: Set<string>;
  selectedId: string | null;
  onChoose: (feature: MapFeatureDto) => void;
}) {
  const groups = [
    ...map.layers.map((layer) => ({ id: layer.id, name: layer.name })),
    { id: null, name: map.layers.length > 0 ? "No layer" : "" },
  ]
    .map((group) => ({
      ...group,
      features: map.features
        .filter((f) => f.layerId === group.id)
        .sort((a, b) => a.label.localeCompare(b.label)),
    }))
    .filter((group) => group.features.length > 0);
  return (
    <section aria-labelledby="map-features" className="flex flex-col gap-2">
      <h2 id="map-features" className="font-semibold">
        Markers and regions{" "}
        <span className="text-xs font-normal text-ink-muted">({String(map.features.length)})</span>
      </h2>
      {map.features.length === 0 ? (
        <p className="text-xs text-ink-muted">None yet.</p>
      ) : (
        groups.map((group) => (
          <div key={group.id ?? "none"} className="flex flex-col gap-1">
            {group.name ? (
              <h3 className="text-xs font-semibold text-ink-muted">
                {group.name}
                {group.id && !shown.has(group.id) ? " (hidden)" : ""}
              </h3>
            ) : null}
            <ul
              aria-label={group.name ? `On ${group.name}` : "Markers and regions"}
              className="flex flex-col"
            >
              {group.features.map((feature) => (
                <li key={feature.id}>
                  <button
                    type="button"
                    aria-pressed={feature.id === selectedId}
                    className={`flex w-full items-start gap-2 rounded-[var(--radius-control)] px-2 py-1 text-left hover:bg-sunken ${feature.id === selectedId ? "bg-accent-wash" : ""}`}
                    onClick={() => {
                      onChoose(feature);
                    }}
                  >
                    <span
                      aria-hidden
                      className={`mt-1 h-3 w-3 shrink-0 border border-rule ${feature.kind === "marker" ? "rounded-full" : "rounded-sm"}`}
                      style={{
                        background: feature.color ? LABEL_SWATCH[feature.color] : "var(--accent)",
                      }}
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="break-words">{feature.label}</span>
                      <span className="text-xs text-ink-muted">
                        {feature.kind === "marker" ? "Marker" : "Region"}
                        {feature.entries.length + feature.scenes.length > 0
                          ? ` · ${String(feature.entries.length + feature.scenes.length)} linked`
                          : ""}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
