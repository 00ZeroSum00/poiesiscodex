"use client";

import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { useEffect, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { ApiClientError, apiFetch, conflictReason, errorMessage } from "@/features/api/client.ts";
import { useCodex } from "@/features/codex/codex-context.tsx";
import {
  CODEX_TYPE_LABEL,
  CODEX_TYPES,
  FIELD_KIND_LABEL,
  FIELD_KINDS,
  type CodexType,
  type FieldDto,
  type FieldImpactDto,
  type FieldKind,
  type Scope,
} from "@/shared/schemas/codex.ts";

// Custom fields (CDX-007, ADR-058): add, rename, reorder, change kind, archive or delete.
// A change that affects stored values is first refused by the server with its impact,
// shown here before the author confirms.

interface Pending {
  field: FieldDto;
  body: Record<string, unknown>;
  method: "PATCH" | "DELETE";
  impact: FieldImpactDto;
  what: string;
}

const optionId = (label: string, taken: Set<string>) => {
  const base =
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 30) || "option";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${String(n)}`;
  return id;
};

export function FieldManager({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { novelId, inSeries, changed, readOnly } = useCodex();
  const [fields, setFields] = useState<FieldDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    apiFetch<FieldDto[]>(`/novels/${novelId}/codex/fields`)
      .then((list) => {
        if (live) setFields(list);
      })
      .catch((failure: unknown) => {
        if (live) setError(errorMessage(failure, "Couldn't load the fields."));
      });
    return () => {
      live = false;
    };
  }, [open, novelId, tick]);
  const load = () => {
    setTick((n) => n + 1);
  };

  const run = async (
    field: FieldDto,
    method: "PATCH" | "DELETE",
    body: Record<string, unknown>,
    what: string,
  ) => {
    setError(null);
    try {
      await apiFetch(`/codex/fields/${field.id}`, {
        method,
        body: { expectedVersion: field.version, ...body },
      });
      setPending(null);
      changed();
      load();
    } catch (failure) {
      if (conflictReason(failure) === "confirm_required" && failure instanceof ApiClientError) {
        const impact = (failure.details as { impact?: FieldImpactDto } | undefined)?.impact;
        if (impact) {
          setPending({ field, body: { ...body, confirm: true }, method, impact, what });
          return;
        }
      }
      setError(errorMessage(failure, "Couldn't change the field."));
      load();
    }
  };

  const list = fields ?? [];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Custom fields"
      wide
      description="Extra details you can fill in on Codex entries."
    >
      <div className="flex flex-col gap-4">
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
        {fields === null ? <p className="text-ink-muted">Loading…</p> : null}
        {fields?.length === 0 ? <p className="text-ink-muted">No custom fields yet.</p> : null}
        <ul className="flex flex-col divide-y divide-rule">
          {list.map((field, index) => (
            <FieldRow
              key={`${field.id}:${String(field.version)}`}
              field={field}
              readOnly={readOnly}
              first={index === 0}
              last={index === list.length - 1}
              onMove={(delta) => {
                const target = delta < 0 ? list[index - 2] : list[index + 1];
                void run(field, "PATCH", { afterId: target?.id ?? null }, "move");
              }}
              onChange={(body, what) => void run(field, "PATCH", body, what)}
              onDelete={() => void run(field, "DELETE", {}, "delete")}
            />
          ))}
        </ul>
        {pending ? (
          <div
            role="alertdialog"
            aria-label="Confirm field change"
            className="rounded-[var(--radius-panel)] border border-warn bg-surface p-3"
          >
            <p className="font-medium">
              {pending.what === "delete"
                ? `Delete “${pending.field.label}”?`
                : `Change “${pending.field.label}”?`}
            </p>
            <p className="mt-1 text-ink-muted">
              {pending.impact.values} stored value(s) affected
              {pending.impact.converted ? `, ${String(pending.impact.converted)} converted` : ""}
              {pending.impact.cleared ? `, ${String(pending.impact.cleared)} cleared` : ""}
              {pending.impact.progressions
                ? `, ${String(pending.impact.progressions)} story change(s) archived`
                : ""}
              . Each affected entry keeps its previous state in its history.
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setPending(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => void run(pending.field, pending.method, pending.body, pending.what)}
              >
                {pending.what === "delete" ? "Delete field" : "Apply change"}
              </Button>
            </div>
          </div>
        ) : null}
        {readOnly ? null : (
          <NewField
            inSeries={inSeries}
            novelId={novelId}
            onCreated={() => {
              changed();
              load();
            }}
          />
        )}
      </div>
    </Dialog>
  );
}

function FieldRow({
  field,
  readOnly,
  first,
  last,
  onMove,
  onChange,
  onDelete,
}: {
  field: FieldDto;
  readOnly: boolean;
  first: boolean;
  last: boolean;
  onMove: (delta: -1 | 1) => void;
  onChange: (body: Record<string, unknown>, what: string) => void;
  onDelete: () => void;
}) {
  const [label, setLabel] = useState(field.label);
  const [newOption, setNewOption] = useState("");
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-40 flex-1">
          <TextField
            label="Field name"
            value={label}
            maxLength={80}
            disabled={readOnly}
            onChange={(event) => {
              setLabel(event.target.value);
            }}
            onBlur={() => {
              if (label.trim() && label.trim() !== field.label)
                onChange({ label: label.trim() }, "rename");
            }}
          />
        </div>
        <SelectField
          label="Kind"
          value={field.kind}
          disabled={readOnly}
          onChange={(event) => {
            onChange({ kind: event.target.value }, "kind");
          }}
          options={FIELD_KINDS.map((kind) => ({ value: kind, label: FIELD_KIND_LABEL[kind] }))}
        />
        <div className="flex items-center gap-0.5 pb-0.5">
          <IconButton
            label={`Move ${field.label} up`}
            icon={<ArrowUp size={15} aria-hidden />}
            disabled={readOnly || first}
            onClick={() => {
              onMove(-1);
            }}
          />
          <IconButton
            label={`Move ${field.label} down`}
            icon={<ArrowDown size={15} aria-hidden />}
            disabled={readOnly || last}
            onClick={() => {
              onMove(1);
            }}
          />
          <IconButton
            label={`Delete ${field.label}`}
            icon={<Trash2 size={15} aria-hidden />}
            disabled={readOnly}
            onClick={onDelete}
          />
        </div>
      </div>
      <p className="text-xs text-ink-muted">
        {field.scope.kind === "series" ? "Series field" : "This novel"} ·{" "}
        {field.appliesTo.length
          ? field.appliesTo.map((t) => CODEX_TYPE_LABEL[t]).join(", ")
          : "All types"}{" "}
        · {field.valueCount} value(s){field.archivedAt ? " · Archived" : ""}{" "}
        {readOnly ? null : (
          <button
            type="button"
            className="underline"
            onClick={() => {
              onChange({ archived: field.archivedAt === null }, "archive");
            }}
          >
            {field.archivedAt ? "Restore" : "Archive"}
          </button>
        )}
      </p>
      {field.kind === "choice" ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {field.options.map((option) => (
            <span
              key={option.id}
              className="inline-flex items-center gap-1 rounded-full border border-rule px-2 py-0.5 text-xs"
            >
              {option.label}
              {readOnly ? null : (
                <button
                  type="button"
                  aria-label={`Remove option ${option.label}`}
                  className="text-ink-muted hover:text-danger"
                  onClick={() => {
                    onChange(
                      { options: field.options.filter((o) => o.id !== option.id) },
                      "options",
                    );
                  }}
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {readOnly ? null : (
            <form
              className="flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                const text = newOption.trim();
                if (!text) return;
                const id = optionId(text, new Set(field.options.map((o) => o.id)));
                onChange(
                  { options: [...field.options, { id, label: text, color: "slate" }] },
                  "options",
                );
                setNewOption("");
              }}
            >
              <label className="sr-only" htmlFor={`opt-${field.id}`}>
                New option for {field.label}
              </label>
              <input
                id={`opt-${field.id}`}
                value={newOption}
                maxLength={60}
                placeholder="Add option"
                onChange={(event) => {
                  setNewOption(event.target.value);
                }}
                className="h-7 w-28 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2 text-xs"
              />
            </form>
          )}
        </div>
      ) : null}
    </li>
  );
}

function NewField({
  inSeries,
  novelId,
  onCreated,
}: {
  inSeries: boolean;
  novelId: string;
  onCreated: () => void;
}) {
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<FieldKind>("text");
  const [scope, setScope] = useState<Scope>("novel");
  const [appliesTo, setAppliesTo] = useState<CodexType | "">("");
  const [options, setOptions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const taken = new Set<string>();
      const choiceOptions =
        kind === "choice"
          ? options
              .split(",")
              .map((value) => value.trim())
              .filter(Boolean)
              .map((text) => {
                const id = optionId(text, taken);
                taken.add(id);
                return { id, label: text, color: "slate" as const };
              })
          : undefined;
      await apiFetch(`/novels/${novelId}/codex/fields`, {
        method: "POST",
        body: {
          label,
          kind,
          scope,
          ...(appliesTo ? { appliesTo: [appliesTo] } : {}),
          ...(choiceOptions ? { options: choiceOptions } : {}),
        },
      });
      setLabel("");
      setOptions("");
      onCreated();
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't add the field."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-2 border-t border-rule pt-3"
    >
      <h3 className="font-semibold">Add a field</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          label="Name"
          value={label}
          maxLength={80}
          required
          onChange={(event) => {
            setLabel(event.target.value);
          }}
        />
        <SelectField
          label="Kind"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as FieldKind);
          }}
          options={FIELD_KINDS.map((k) => ({ value: k, label: FIELD_KIND_LABEL[k] }))}
        />
        <SelectField
          label="For"
          value={appliesTo}
          onChange={(event) => {
            setAppliesTo(event.target.value as CodexType | "");
          }}
          options={[
            { value: "", label: "All types" },
            ...CODEX_TYPES.map((t) => ({ value: t, label: CODEX_TYPE_LABEL[t] })),
          ]}
        />
        {inSeries ? (
          <SelectField
            label="Belongs to"
            value={scope}
            onChange={(event) => {
              setScope(event.target.value as Scope);
            }}
            options={[
              { value: "novel", label: "This novel only" },
              { value: "series", label: "The whole series" },
            ]}
          />
        ) : null}
      </div>
      {kind === "choice" ? (
        <TextField
          label="Options"
          hint="Separated by commas."
          value={options}
          onChange={(event) => {
            setOptions(event.target.value);
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={busy} disabled={!label.trim()}>
          Add field
        </Button>
      </div>
    </form>
  );
}
