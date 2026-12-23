"use client";

import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import {
  ApiClientError,
  apiFetch,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import type { MapDto, MapLayerDto } from "@/shared/schemas/atlas.ts";

// Layers of a map (P14-05, ADR-129): which are shown now (this visit only), and — for editors
// — add, rename, shown at start, move up or down, delete (its markers and regions stay, on no
// layer). Every change answers with the whole map, which replaces the one shown.

export function LayersPanel({
  map,
  shown,
  onShownChange,
  canWrite,
  onMap,
  onStale,
}: {
  map: MapDto;
  /** Layers shown now; features on no layer are always shown. */
  shown: Set<string>;
  onShownChange: (layerId: string, visible: boolean) => void;
  canWrite: boolean;
  onMap: (map: MapDto) => void;
  onStale: () => void;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState<MapLayerDto | "new" | null>(null);
  const [deleting, setDeleting] = useState<MapLayerDto | null>(null);
  const [busy, setBusy] = useState(false);
  const unlayered = map.features.filter((f) => f.layerId === null).length;

  async function run(action: () => Promise<MapDto>, done: string) {
    setBusy(true);
    try {
      onMap(await action());
      toast.show({ title: done });
    } catch (error) {
      if (
        error instanceof ApiClientError &&
        (error.code === "version_conflict" || error.code === "conflict")
      ) {
        toast.show({ title: errorMessage(error), tone: "danger" });
        onStale();
      } else toast.show({ title: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  function move(index: number, by: number) {
    const order = [...map.layers];
    const [layer] = order.splice(index, 1);
    if (!layer) return;
    order.splice(index + by, 0, layer);
    void run(
      () =>
        apiFetch<MapDto>(`/maps/${map.id}/layers/order`, {
          method: "PUT",
          body: { layers: order.map((l) => ({ id: l.id, expectedVersion: l.version })) },
        }),
      `Moved “${layer.name}” ${by < 0 ? "up" : "down"}`,
    );
  }

  return (
    <section aria-labelledby="map-layers" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id="map-layers" className="font-semibold">
          Layers
        </h2>
        {canWrite ? (
          <Button
            variant="ghost"
            icon={<Plus size={14} aria-hidden />}
            onClick={() => {
              setEditing("new");
            }}
          >
            Add layer
          </Button>
        ) : null}
      </div>
      {map.layers.length === 0 ? (
        <p className="text-xs text-ink-muted">
          No layers. Layers group markers and regions you show or hide together, such as roads or
          battles.
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {map.layers.map((layer, index) => (
            <li key={layer.id} className="flex flex-wrap items-center gap-1">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input
                  type="checkbox"
                  checked={shown.has(layer.id)}
                  onChange={(e) => {
                    onShownChange(layer.id, e.target.checked);
                  }}
                />
                <span className="min-w-0 break-words">
                  Show {layer.name}{" "}
                  <span className="text-xs text-ink-muted">
                    ({String(layer.featureCount)}
                    {layer.shownByDefault ? "" : ", hidden at start"})
                  </span>
                </span>
              </label>
              {canWrite ? (
                <span className="flex items-center">
                  <Button
                    variant="ghost"
                    aria-label={`Move ${layer.name} up`}
                    icon={<ArrowUp size={14} aria-hidden />}
                    disabled={busy || index === 0}
                    onClick={() => {
                      move(index, -1);
                    }}
                  />
                  <Button
                    variant="ghost"
                    aria-label={`Move ${layer.name} down`}
                    icon={<ArrowDown size={14} aria-hidden />}
                    disabled={busy || index === map.layers.length - 1}
                    onClick={() => {
                      move(index, 1);
                    }}
                  />
                  <Button
                    variant="ghost"
                    aria-label={`Edit layer ${layer.name}`}
                    disabled={busy}
                    onClick={() => {
                      setEditing(layer);
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`Delete layer ${layer.name}`}
                    disabled={busy}
                    onClick={() => {
                      setDeleting(layer);
                    }}
                  >
                    Delete
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {unlayered > 0 && map.layers.length > 0 ? (
        <p className="text-xs text-ink-muted">{String(unlayered)} on no layer (always shown).</p>
      ) : null}

      {editing ? (
        <LayerDialog
          mapId={map.id}
          layer={editing === "new" ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(next, name) => {
            setEditing(null);
            onMap(next);
            toast.show({
              title: editing === "new" ? `Added layer “${name}”` : `Saved layer “${name}”`,
            });
          }}
          onStale={() => {
            setEditing(null);
            toast.show({
              title: "This layer was changed somewhere else. Your edit was not saved.",
              tone: "danger",
            });
            onStale();
          }}
        />
      ) : null}
      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete the layer “${deleting?.name ?? ""}”?`}
        description={
          deleting && deleting.featureCount > 0
            ? `Its ${String(deleting.featureCount)} markers and regions stay on the map, on no layer.`
            : "It has no markers or regions."
        }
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
              const layer = deleting;
              setDeleting(null);
              if (layer)
                void run(
                  () =>
                    apiFetch<MapDto>(`/map-layers/${layer.id}`, {
                      method: "DELETE",
                      body: { expectedVersion: layer.version },
                    }),
                  `Deleted layer “${layer.name}”`,
                );
            }}
          >
            Delete layer
          </Button>
        </div>
      </Dialog>
    </section>
  );
}

function LayerDialog({
  mapId,
  layer,
  onClose,
  onSaved,
  onStale,
}: {
  mapId: string;
  layer: MapLayerDto | null;
  onClose: () => void;
  onSaved: (map: MapDto, name: string) => void;
  onStale: () => void;
}) {
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [name, setName] = useState(layer?.name ?? "");
  const [shownByDefault, setShownByDefault] = useState(layer?.shownByDefault ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const map = layer
        ? await apiFetch<MapDto>(`/map-layers/${layer.id}`, {
            method: "PATCH",
            body: { expectedVersion: layer.version, name: name.trim(), shownByDefault },
          })
        : await apiFetch<MapDto>(`/maps/${mapId}/layers`, {
            method: "POST",
            body: { name: name.trim(), shownByDefault },
            headers: { "idempotency-key": idempotencyKey },
          });
      onSaved(map, name.trim());
    } catch (failure) {
      if (failure instanceof ApiClientError && failure.code === "version_conflict") onStale();
      else setError(errorMessage(failure, "The layer could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={layer ? `Edit layer “${layer.name}”` : "Add a layer"}
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void save(e)}>
        <TextField
          label="Layer name"
          value={name}
          maxLength={80}
          required
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={shownByDefault}
            onChange={(e) => {
              setShownByDefault(e.target.checked);
            }}
          />
          Shown when the map opens
        </label>
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            {layer ? "Save layer" : "Add layer"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
