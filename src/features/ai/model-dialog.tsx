"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import type { GenerationParametersDto, ModelDto, ModelUpdate } from "@/shared/schemas/ai.ts";

// Model settings (AI-009, AI-011): owner corrections for limits the provider does not
// report (or reports wrongly), and default parameters. Empty means "not set".

const sourceLabel = (source: "provider" | "owner" | "unknown") =>
  source === "provider"
    ? "reported by the provider"
    : source === "owner"
      ? "set by you"
      : "unknown";

function numberOrUndefined(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

export function ModelDialog({
  model,
  onOpenChange,
  onSaved,
}: {
  model: ModelDto;
  onOpenChange: (open: boolean) => void;
  onSaved: (model: ModelDto) => void;
}) {
  const caps = model.capabilities;
  const ownContext = caps.contextWindow.source === "owner" ? String(caps.contextWindow.value) : "";
  const ownOutput = caps.maxOutput.source === "owner" ? String(caps.maxOutput.value) : "";
  const [displayName, setDisplayName] = useState(model.displayName);
  const [contextWindow, setContextWindow] = useState(ownContext);
  const [maxOutputLimit, setMaxOutputLimit] = useState(ownOutput);
  const [temperature, setTemperature] = useState(model.defaults.temperature?.toString() ?? "");
  const [topP, setTopP] = useState(model.defaults.topP?.toString() ?? "");
  const [maxOutput, setMaxOutput] = useState(model.defaults.maxOutput?.toString() ?? "");
  const [stop, setStop] = useState((model.defaults.stop ?? []).join(", "));
  const [reasoning, setReasoning] = useState<"" | "on" | "off">(
    model.defaults.reasoning === undefined ? "" : model.defaults.reasoning ? "on" : "off",
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setError(null);
    const defaults: GenerationParametersDto = {};
    const t = numberOrUndefined(temperature);
    const p = numberOrUndefined(topP);
    const m = numberOrUndefined(maxOutput);
    if (t !== undefined) defaults.temperature = t;
    if (p !== undefined) defaults.topP = p;
    if (m !== undefined) defaults.maxOutput = Math.round(m);
    const stops = stop
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (stops.length > 0) defaults.stop = stops;
    if (reasoning) defaults.reasoning = reasoning === "on";
    const body: ModelUpdate = {
      expectedVersion: model.version,
      displayName,
      overrides: {
        contextWindow: numberOrUndefined(contextWindow) ?? null,
        maxOutput: numberOrUndefined(maxOutputLimit) ?? null,
      },
      defaults,
    };
    try {
      onSaved(await apiFetch<ModelDto>(`/ai/models/${model.id}`, { method: "PATCH", body }));
      onOpenChange(false);
    } catch (caught) {
      setError(errorMessage(caught, "The settings could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange} title={`Settings for ${model.modelId}`} wide>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <TextField
          label="Name shown in PoiesisCodex"
          value={displayName}
          maxLength={80}
          required
          onChange={(event) => {
            setDisplayName(event.target.value);
          }}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="font-semibold">Limits</legend>
          <p className="text-ink-muted">
            Context window: {caps.contextWindow.value?.toLocaleString() ?? "—"} tokens (
            {sourceLabel(caps.contextWindow.source)}). Maximum answer:{" "}
            {caps.maxOutput.value?.toLocaleString() ?? "—"} tokens (
            {sourceLabel(caps.maxOutput.source)}). Limits are never guessed from a model&apos;s
            name; set them here if the provider does not report them.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="Context window (tokens)"
              type="number"
              min={256}
              value={contextWindow}
              placeholder="Use the provider's value"
              onChange={(event) => {
                setContextWindow(event.target.value);
              }}
            />
            <TextField
              label="Maximum answer (tokens)"
              type="number"
              min={1}
              value={maxOutputLimit}
              placeholder="Use the provider's value"
              onChange={(event) => {
                setMaxOutputLimit(event.target.value);
              }}
            />
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="font-semibold">Default settings for each request</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <TextField
              label="Temperature (0–2)"
              type="number"
              step="0.05"
              min={0}
              max={2}
              value={temperature}
              onChange={(event) => {
                setTemperature(event.target.value);
              }}
            />
            <TextField
              label="Top-p (0–1)"
              type="number"
              step="0.05"
              min={0}
              max={1}
              value={topP}
              onChange={(event) => {
                setTopP(event.target.value);
              }}
            />
            <TextField
              label="Answer length (tokens)"
              type="number"
              min={1}
              value={maxOutput}
              onChange={(event) => {
                setMaxOutput(event.target.value);
              }}
            />
          </div>
          <TextField
            label="Stop at (comma-separated, up to 4)"
            value={stop}
            onChange={(event) => {
              setStop(event.target.value);
            }}
          />
          {caps.reasoning && (
            <label className="flex flex-col gap-1">
              <span className="font-medium">Thinking before answering</span>
              <select
                value={reasoning}
                onChange={(event) => {
                  setReasoning(event.target.value as "" | "on" | "off");
                }}
                className="h-9 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2"
              >
                <option value="">Model default</option>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </label>
          )}
          <p className="text-xs text-ink-muted">
            Empty fields are not sent. Settings this provider does not support are left out and
            shown with each result.
          </p>
        </fieldset>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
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
            Save settings
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
