"use client";

import { ChevronDown, Search } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import type { CollectionDto, ModelDto } from "@/shared/schemas/ai.ts";
import { PROVIDER_TYPE_LABEL } from "@/shared/schemas/ai.ts";

// Model picker (AI-018): a button showing the chosen model; it opens a searchable list of
// radio buttons grouped by collection, then by connection, with provider, local/cloud and
// availability. Each model is a button (pressed = chosen); Tab moves between them.

export function ModelBadges({ model }: { model: ModelDto }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs text-ink-muted">
      <span className="rounded-full border border-rule px-1.5">{model.connectionName}</span>
      <span
        className={`rounded-full border px-1.5 ${model.location === "cloud" ? "border-danger text-danger" : "border-rule"}`}
      >
        {model.location === "cloud" ? "Cloud" : "Local"}
      </span>
      {!model.usable && <span className="rounded-full border border-rule px-1.5">Unavailable</span>}
    </span>
  );
}

interface Group {
  key: string;
  label: string;
  models: ModelDto[];
}

export function ModelPicker({
  models,
  collections,
  value,
  onChange,
  label = "Model",
}: {
  models: ModelDto[];
  collections: CollectionDto[];
  value: string | null;
  onChange: (modelId: string) => void;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const name = useId();
  const selected = models.find((model) => model.id === value) ?? null;

  const groups = useMemo<Group[]>(() => {
    const q = query.trim().toLowerCase();
    const matches = (model: ModelDto) =>
      !q ||
      model.displayName.toLowerCase().includes(q) ||
      model.modelId.toLowerCase().includes(q) ||
      model.connectionName.toLowerCase().includes(q) ||
      PROVIDER_TYPE_LABEL[model.providerType].toLowerCase().includes(q);
    const byId = new Map(models.map((model) => [model.id, model]));
    const out: Group[] = [];
    for (const collection of collections) {
      const list = collection.modelIds
        .map((id) => byId.get(id))
        .filter((model): model is ModelDto => model !== undefined && matches(model));
      if (list.length > 0)
        out.push({ key: `c-${collection.id}`, label: collection.name, models: list });
    }
    const connections = new Map<string, Group>();
    for (const model of models) {
      if (!matches(model)) continue;
      const group = connections.get(model.connectionId) ?? {
        key: `p-${model.connectionId}`,
        label: `All models · ${model.connectionName}`,
        models: [],
      };
      group.models.push(model);
      connections.set(model.connectionId, group);
    }
    for (const group of connections.values()) {
      group.models.sort(
        (a, b) => Number(b.usable) - Number(a.usable) || a.displayName.localeCompare(b.displayName),
      );
      out.push(group);
    }
    return out;
  }, [models, collections, query]);

  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium" id={`${name}-label`}>
        {label}
      </span>
      <button
        type="button"
        aria-labelledby={`${name}-label ${name}-value`}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
        className="flex min-h-9 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-rule bg-paper px-2 py-1 text-left"
      >
        <span id={`${name}-value`} className="flex min-w-0 flex-col">
          {selected ? (
            <>
              <span className="truncate">{selected.displayName}</span>
              <ModelBadges model={selected} />
            </>
          ) : (
            <span className="text-ink-muted">Choose a model</span>
          )}
        </span>
        <ChevronDown size={16} aria-hidden />
      </button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
        title="Choose a model"
        wide
      >
        <div className="flex flex-col gap-3">
          <label className="flex items-center gap-2 rounded-[var(--radius-control)] border border-rule bg-paper px-2">
            <Search size={14} aria-hidden className="text-ink-muted" />
            <span className="sr-only">Find a model</span>
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder="Find a model"
              className="h-9 flex-1 bg-transparent outline-none"
            />
          </label>
          {groups.length === 0 ? (
            <p className="text-ink-muted">
              {models.length === 0
                ? "No models yet. Add a connection and refresh its models."
                : "No model matches."}
            </p>
          ) : (
            groups.map((group) => (
              <fieldset key={group.key} className="flex flex-col gap-1">
                <legend className="mb-1 text-xs font-semibold tracking-wide text-ink-muted uppercase">
                  {group.label}
                </legend>
                {group.models.map((model) => (
                  <button
                    type="button"
                    key={`${group.key}-${model.id}`}
                    aria-pressed={model.id === value}
                    disabled={!model.usable}
                    onClick={() => {
                      onChange(model.id);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={`flex items-start gap-2 rounded-[var(--radius-control)] border px-2 py-1.5 text-left hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-70 ${model.id === value ? "border-accent" : "border-transparent"}`}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{model.displayName}</span>
                      <ModelBadges model={model} />
                    </span>
                  </button>
                ))}
              </fieldset>
            ))
          )}
          <div className="flex justify-end">
            <Button
              variant="ghost"
              onClick={() => {
                setOpen(false);
              }}
            >
              Close
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
