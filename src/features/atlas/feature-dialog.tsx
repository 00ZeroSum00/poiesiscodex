"use client";

import { useId, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import {
  ApiClientError,
  apiFetch,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import { LinkPicker, useSceneChoices } from "@/features/chronology/event-dialog.tsx";
import { useEntryChoices } from "@/features/codex/use-codex-data.ts";
import { pointsProblem, type MapPoint } from "@/shared/atlas/geometry.ts";
import type { MapDto, MapFeatureDto, MapFeatureKind } from "@/shared/schemas/atlas.ts";
import { LABEL_COLORS, LABEL_COLOR_NAME, type LabelColor } from "@/shared/schemas/structure.ts";

// Add or edit a marker or region (P14-05, ADR-129): label, layer, colour, a marker's position
// as percentages across and down the picture (the keyboard's way to place one), linked
// entries and scenes, and notes. A region's shape is drawn on the map.

const percent = (fraction: number) => String(Math.round(fraction * 10000) / 100);

function fractionOf(text: string): number | null {
  const value = Number(text.trim().replace(",", "."));
  if (text.trim() === "" || !Number.isFinite(value) || value < 0 || value > 100) return null;
  return value / 100;
}

export function FeatureDialog({
  novelId,
  map,
  feature,
  kind,
  points,
  onClose,
  onSaved,
  onStale,
}: {
  novelId: string;
  map: MapDto;
  /** The feature to edit; null to add one. */
  feature: MapFeatureDto | null;
  kind: MapFeatureKind;
  /** Where a new feature goes (a marker's point or a region's outline). */
  points: MapPoint[];
  onClose: () => void;
  onSaved: (feature: MapFeatureDto) => void;
  onStale: () => void;
}) {
  const formId = useId();
  const entries = useEntryChoices();
  const scenes = useSceneChoices(novelId);
  const [idempotencyKey] = useState(newIdempotencyKey);
  const start = feature?.points ?? points;
  const [label, setLabel] = useState(feature?.label ?? "");
  const [layerId, setLayerId] = useState(feature?.layerId ?? "");
  const [color, setColor] = useState<LabelColor | "">(feature?.color ?? "");
  const [across, setAcross] = useState(percent(start[0]?.x ?? 0.5));
  const [down, setDown] = useState(percent(start[0]?.y ?? 0.5));
  const [entryIds, setEntryIds] = useState(feature?.entries.map((e) => e.id) ?? []);
  const [sceneIds, setSceneIds] = useState(feature?.scenes.map((s) => s.id) ?? []);
  const [notes, setNotes] = useState(feature?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const x = fractionOf(across);
  const y = fractionOf(down);
  const shape: MapPoint[] | null =
    kind === "marker" ? (x === null || y === null ? null : [{ x, y }]) : start;
  const shapeProblem =
    shape === null
      ? "Enter both positions as percentages from 0 to 100."
      : pointsProblem(kind, shape);
  const ready = label.trim() !== "" && shapeProblem === null;
  const noun = kind === "marker" ? "marker" : "region";

  const entryName = (id: string) =>
    entries.find((e) => e.id === id)?.name ??
    feature?.entries.find((e) => e.id === id)?.name ??
    "Unavailable entry";
  const sceneName = (id: string) =>
    scenes.find((s) => s.id === id)?.label ??
    feature?.scenes.find((s) => s.id === id)?.title ??
    "Scene in another book";

  async function save(submit: SubmitEvent<HTMLFormElement>) {
    submit.preventDefault();
    if (!ready || !shape) return;
    setBusy(true);
    setError(null);
    const moved =
      !feature ||
      shape.length !== feature.points.length ||
      shape.some((p, i) => {
        const before = feature.points[i];
        return !before || p.x !== before.x || p.y !== before.y;
      });
    const body = {
      label: label.trim(),
      notes: notes.trim(),
      color: color || null,
      layerId: layerId || null,
      entryIds,
      sceneIds,
    };
    try {
      const saved = feature
        ? await apiFetch<MapFeatureDto>(`/map-features/${feature.id}`, {
            method: "PATCH",
            body: {
              ...body,
              ...(moved ? { points: shape } : {}),
              expectedVersion: feature.version,
            },
          })
        : await apiFetch<MapFeatureDto>(`/maps/${map.id}/features`, {
            method: "POST",
            body: { ...body, kind, points: shape },
            headers: { "idempotency-key": idempotencyKey },
          });
      onSaved(saved);
    } catch (failure) {
      if (failure instanceof ApiClientError && failure.code === "version_conflict") onStale();
      else setError(errorMessage(failure, `The ${noun} could not be saved.`));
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
      title={
        feature ? `Edit “${feature.label}”` : kind === "marker" ? "Add a marker" : "Add a region"
      }
      description={`On ${map.title}.`}
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => void save(e)}>
        <TextField
          label="Label"
          value={label}
          maxLength={120}
          required
          onChange={(e) => {
            setLabel(e.target.value);
          }}
        />
        {kind === "marker" ? (
          <fieldset className="flex flex-col gap-1">
            <legend className="font-medium">Position</legend>
            <p className="text-xs text-ink-muted">
              As a percentage of the picture: 0 across is the left edge, 0 down the top.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <TextField
                label="Across (%)"
                inputMode="decimal"
                value={across}
                onChange={(e) => {
                  setAcross(e.target.value);
                }}
              />
              <TextField
                label="Down (%)"
                inputMode="decimal"
                value={down}
                onChange={(e) => {
                  setDown(e.target.value);
                }}
              />
            </div>
          </fieldset>
        ) : (
          <p className="text-ink-muted">
            {String(start.length)} points. To change the shape, choose <strong>Redraw</strong> and
            draw it again on the map.
          </p>
        )}
        {shapeProblem ? <p className="text-xs text-danger">{shapeProblem}</p> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Layer"
            value={layerId}
            onChange={(e) => {
              setLayerId(e.target.value);
            }}
            options={[
              { value: "", label: "No layer (always shown)" },
              ...map.layers.map((layer) => ({ value: layer.id, label: layer.name })),
            ]}
          />
          <SelectField
            label="Colour"
            value={color}
            onChange={(e) => {
              setColor(e.target.value as LabelColor | "");
            }}
            options={[
              { value: "", label: "Default" },
              ...LABEL_COLORS.map((value) => ({ value, label: LABEL_COLOR_NAME[value] })),
            ]}
          />
        </div>
        <LinkPicker
          legend="Codex entries"
          noun="entry"
          chosen={entryIds}
          nameOf={entryName}
          choices={entries
            .filter((e) => !e.archivedAt && !entryIds.includes(e.id))
            .map((e) => ({ id: e.id, label: e.name }))}
          onChange={setEntryIds}
        />
        <LinkPicker
          legend="Scenes"
          noun="scene"
          chosen={sceneIds}
          nameOf={sceneName}
          choices={scenes.filter((s) => !sceneIds.includes(s.id))}
          onChange={setSceneIds}
        />
        <TextAreaField
          label="Notes"
          rows={3}
          maxLength={5000}
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value);
          }}
        />
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!ready}>
            {feature ? `Save ${noun}` : `Add ${noun}`}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
