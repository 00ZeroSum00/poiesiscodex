"use client";

import { ArrowDown, ArrowUp, Plus, RefreshCw, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog.tsx";
import { TextAreaField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ConnectionDialog } from "@/features/ai/connection-dialog.tsx";
import { ModelDialog } from "@/features/ai/model-dialog.tsx";
import { ModelBadges, ModelPicker } from "@/features/ai/model-picker.tsx";
import { PersonaSettings } from "@/features/ai/persona-settings.tsx";
import { useRun } from "@/features/ai/use-run.ts";
import { apiFetch, errorMessage, newIdempotencyKey } from "@/features/api/client.ts";
import { desktopBridge, useEdition } from "@/features/edition/edition.tsx";
import type {
  AiStatusDto,
  CollectionDto,
  ConnectionDto,
  ConnectionTestDto,
  DiscoveryDto,
  ModelDto,
  RunDto,
} from "@/shared/schemas/ai.ts";
import { PROVIDER_TYPE_LABEL, RUN_PROMPT_MAX, writesText } from "@/shared/schemas/ai.ts";

// Settings → AI models (Phase 7). AI is optional: nothing here is needed for writing, and
// nothing is sent to a model until the owner runs one.

interface Data {
  status: AiStatusDto;
  connections: ConnectionDto[] | null;
  models: ModelDto[];
  collections: CollectionDto[];
}

/** The Docker edition has this in its settings file; here the program asks and remembers it. */
function CloudSwitch({ allowed, onChanged }: { allowed: boolean; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      busy={busy}
      onClick={() => {
        setBusy(true);
        void (desktopBridge()?.setCloudAi(!allowed) ?? Promise.reject(new Error("no bridge")))
          .then(onChanged)
          .catch(() => {
            toast.show({ title: "Cloud AI wasn't changed", tone: "danger" });
          })
          .finally(() => {
            setBusy(false);
          });
      }}
    >
      {allowed ? "Turn cloud AI off" : "Allow cloud AI…"}
    </Button>
  );
}

export function AiSettings({ canManage }: { canManage: boolean }) {
  const inWindowsProgram = useEdition() === "windows";
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [status, models, collections, connections] = await Promise.all([
        apiFetch<AiStatusDto>("/ai/status"),
        apiFetch<ModelDto[]>("/ai/models"),
        apiFetch<CollectionDto[]>("/ai/collections"),
        canManage ? apiFetch<ConnectionDto[]>("/ai/connections") : Promise.resolve(null),
      ]);
      setData({ status, models, collections, connections });
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error, "AI settings could not be loaded."));
    }
  }, [canManage]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount
    void load();
  }, [load]);

  if (loadError) {
    return (
      <p role="alert" className="text-danger">
        {loadError}
      </p>
    );
  }
  if (!data) return <p className="text-ink-muted">Loading AI settings…</p>;

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="ai-intro" className="flex flex-col gap-2">
        <h2 id="ai-intro" className="text-base font-semibold">
          AI is optional
        </h2>
        <p className="text-ink-muted">
          Writing, planning, the Codex and export never need AI. Nothing is sent to a model until
          you choose one and run it. Local models (such as Ollama on this computer) keep your text
          here.
        </p>
        <ul className="flex flex-col gap-1 text-control">
          <li>
            Cloud AI on this {inWindowsProgram ? "computer" : "server"}:{" "}
            <strong>{data.status.cloudAllowed ? "allowed (per connection)" : "off"}</strong>
          </li>
          {inWindowsProgram && canManage ? (
            <li>
              <CloudSwitch allowed={data.status.cloudAllowed} onChanged={load} />
            </li>
          ) : null}
          {!data.status.encryptionKey && (
            <li className="text-danger">
              DATA_ENCRYPTION_KEY is not set, so API keys cannot be saved. Local connections without
              a key work.
            </li>
          )}
        </ul>
      </section>
      {canManage && data.connections && (
        <Connections
          status={data.status}
          connections={data.connections}
          onChanged={() => void load()}
        />
      )}
      <Models
        models={data.models}
        canManage={canManage}
        onChanged={(model) => {
          setData(
            (current) =>
              current && {
                ...current,
                models: current.models.map((m) => (m.id === model.id ? model : m)),
              },
          );
        }}
      />
      {(canManage || data.collections.length > 0) && (
        <Collections
          models={data.models}
          collections={data.collections}
          canManage={canManage}
          onChanged={(collections) => {
            setData((current) => current && { ...current, collections });
          }}
        />
      )}
      <PersonaSettings models={data.models} canManage={canManage} />
      <TryModel models={data.models} collections={data.collections} />
    </div>
  );
}

// ----- Connections -----------------------------------------------------------------------

function Connections({
  status,
  connections,
  onChanged,
}: {
  status: AiStatusDto;
  connections: ConnectionDto[];
  onChanged: () => void;
}) {
  const toast = useToast();
  const [dialog, setDialog] = useState<{ editing: ConnectionDto | null; key: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});

  const test = async (connection: ConnectionDto) => {
    setBusy(`test-${connection.id}`);
    try {
      const result = await apiFetch<ConnectionTestDto>(`/ai/connections/${connection.id}/test`, {
        method: "POST",
      });
      setResults((r) => ({
        ...r,
        [connection.id]: result.ok
          ? `Connected${result.detail ? ` — ${result.detail}` : ""}.`
          : (result.message ?? "Not connected."),
      }));
    } catch (error) {
      setResults((r) => ({ ...r, [connection.id]: errorMessage(error) }));
    } finally {
      setBusy(null);
    }
  };

  const refresh = async (connection: ConnectionDto) => {
    setBusy(`models-${connection.id}`);
    try {
      const result = await apiFetch<DiscoveryDto>(`/ai/connections/${connection.id}/models`, {
        method: "POST",
      });
      setResults((r) => ({
        ...r,
        [connection.id]: `${String(result.models.filter((m) => m.available).length)} models found (${String(result.added)} new${result.missing ? `, ${String(result.missing)} no longer listed` : ""}).`,
      }));
      onChanged();
    } catch (error) {
      setResults((r) => ({ ...r, [connection.id]: errorMessage(error) }));
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (connection: ConnectionDto) => {
    try {
      await apiFetch(`/ai/connections/${connection.id}`, {
        method: "PATCH",
        body: { expectedVersion: connection.version, enabled: !connection.enabled },
      });
      onChanged();
    } catch (error) {
      toast.show({ title: errorMessage(error), tone: "danger" });
    }
  };

  return (
    <section aria-labelledby="ai-connections" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ai-connections" className="text-base font-semibold">
          Connections
        </h2>
        <Button
          icon={<Plus size={14} aria-hidden />}
          onClick={() => {
            setDialog({ editing: null, key: Date.now() });
          }}
        >
          Add connection
        </Button>
      </div>
      {connections.length === 0 ? (
        <p className="text-ink-muted">
          No connections. Add your local Ollama to start (the address is usually
          http://127.0.0.1:11434).
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {connections.map((connection) => (
            <li
              key={connection.id}
              aria-label={connection.name}
              className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                  <span className="font-semibold">{connection.name}</span>
                  <span className="text-xs break-all text-ink-muted">
                    {PROVIDER_TYPE_LABEL[connection.type]}
                    {connection.baseUrl ? ` · ${connection.baseUrl}` : ""} ·{" "}
                    {connection.location === "cloud" ? "Cloud" : "Local"} · {connection.modelCount}{" "}
                    models ·{" "}
                    {connection.secretState === "ok"
                      ? "key saved"
                      : connection.secretState === "unreadable"
                        ? "key unreadable — re-enter it"
                        : "no key"}
                  </span>
                </div>
                <label className="flex items-center gap-2 text-control">
                  <input
                    type="checkbox"
                    checked={connection.enabled}
                    onChange={() => void toggle(connection)}
                  />
                  On
                </label>
              </div>
              {results[connection.id] !== undefined ? (
                <p role="status" className="text-control">
                  {results[connection.id]}
                </p>
              ) : connection.lastTest ? (
                <p className="text-xs text-ink-muted">
                  Last check {new Date(connection.lastTest.at).toLocaleString()}:{" "}
                  {connection.lastTest.ok ? "connected" : (connection.lastTest.error ?? "failed")}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  busy={busy === `test-${connection.id}`}
                  onClick={() => void test(connection)}
                >
                  Test connection
                </Button>
                <Button
                  icon={<RefreshCw size={14} aria-hidden />}
                  busy={busy === `models-${connection.id}`}
                  onClick={() => void refresh(connection)}
                >
                  Refresh models
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setDialog({ editing: connection, key: Date.now() });
                  }}
                >
                  Edit
                </Button>
                <ConfirmDialog
                  title={`Remove ${connection.name}?`}
                  description="Its models leave the lists and any running generation stops. Past results stay in history."
                  confirmLabel="Remove connection"
                  danger
                  onConfirm={async () => {
                    try {
                      await apiFetch(`/ai/connections/${connection.id}`, {
                        method: "DELETE",
                        body: { expectedVersion: connection.version },
                      });
                      onChanged();
                    } catch (error) {
                      toast.show({ title: errorMessage(error), tone: "danger" });
                    }
                  }}
                  trigger={(open) => (
                    <Button variant="ghost" onClick={open}>
                      Remove
                    </Button>
                  )}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {dialog && (
        <ConnectionDialog
          key={dialog.key}
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          status={status}
          editing={dialog.editing}
          onSaved={() => {
            onChanged();
          }}
        />
      )}
    </section>
  );
}

// ----- Models ----------------------------------------------------------------------------

function Models({
  models,
  canManage,
  onChanged,
}: {
  models: ModelDto[];
  canManage: boolean;
  onChanged: (model: ModelDto) => void;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState<ModelDto | null>(null);
  const toggle = async (model: ModelDto) => {
    try {
      onChanged(
        await apiFetch<ModelDto>(`/ai/models/${model.id}`, {
          method: "PATCH",
          body: { expectedVersion: model.version, enabled: !model.enabled },
        }),
      );
    } catch (error) {
      toast.show({ title: errorMessage(error), tone: "danger" });
    }
  };
  const context = (model: ModelDto) => {
    const c = model.capabilities.contextWindow;
    return c.value === null
      ? "unknown"
      : `${c.value.toLocaleString()}${c.source === "owner" ? " (set by you)" : ""}`;
  };
  return (
    <section aria-labelledby="ai-models" className="flex flex-col gap-3">
      <h2 id="ai-models" className="text-base font-semibold">
        Models
      </h2>
      {models.length === 0 ? (
        <p className="text-ink-muted">No models yet. Use “Refresh models” on a connection.</p>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-panel)] border border-rule">
          <table className="w-full text-left text-control">
            <caption className="sr-only">Models from your connections</caption>
            <thead className="bg-sunken text-xs text-ink-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Model
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Context (tokens)
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Details
                </th>
                {canManage && (
                  <th scope="col" className="px-3 py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {models.map((model) => (
                <tr key={model.id}>
                  <th scope="row" className="px-3 py-2 align-top font-normal">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium break-all">{model.displayName}</span>
                      <ModelBadges model={model} />
                    </span>
                  </th>
                  <td className="px-3 py-2 align-top">{context(model)}</td>
                  <td className="px-3 py-2 align-top text-ink-muted">
                    {[
                      model.capabilities.parameterSize,
                      model.capabilities.quantization,
                      model.capabilities.reasoning ? "thinking" : null,
                      model.available ? null : "no longer listed",
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </td>
                  {canManage && (
                    <td className="px-3 py-2 align-top">
                      <span className="flex flex-wrap items-center justify-end gap-2">
                        <label className="flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={model.enabled}
                            onChange={() => void toggle(model)}
                            aria-label={`Use ${model.displayName}`}
                          />
                          On
                        </label>
                        <Button
                          variant="ghost"
                          aria-label={`Settings for ${model.displayName}`}
                          onClick={() => {
                            setEditing(model);
                          }}
                        >
                          Settings
                        </Button>
                      </span>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <ModelDialog
          key={editing.id}
          model={editing}
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
          onSaved={onChanged}
        />
      )}
    </section>
  );
}

// ----- Collections -----------------------------------------------------------------------

function Collections({
  models,
  collections,
  canManage,
  onChanged,
}: {
  models: ModelDto[];
  collections: CollectionDto[];
  canManage: boolean;
  onChanged: (collections: CollectionDto[]) => void;
}) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<CollectionDto | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);
  const byId = new Map(models.map((m) => [m.id, m]));

  const create = async () => {
    try {
      const created = await apiFetch<CollectionDto>("/ai/collections", {
        method: "POST",
        headers: { "idempotency-key": key },
        body: { name },
      });
      onChanged([...collections, created]);
      setName("");
      setKey(newIdempotencyKey());
    } catch (error) {
      toast.show({ title: errorMessage(error), tone: "danger" });
    }
  };
  const move = async (collection: CollectionDto, direction: "up" | "down") => {
    try {
      onChanged(
        await apiFetch<CollectionDto[]>(`/ai/collections/${collection.id}/move`, {
          method: "POST",
          body: { expectedVersion: collection.version, direction },
        }),
      );
    } catch (error) {
      toast.show({ title: errorMessage(error), tone: "danger" });
    }
  };

  return (
    <section aria-labelledby="ai-collections" className="flex flex-col gap-3">
      <h2 id="ai-collections" className="text-base font-semibold">
        Collections
      </h2>
      <p className="text-ink-muted">
        Short lists of models for different jobs, shown first in the model picker.
      </p>
      {collections.length > 0 && (
        <ul className="flex flex-col gap-2">
          {collections.map((collection, index) => (
            <li
              key={collection.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-panel)] border border-rule p-2"
            >
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">{collection.name}</span>
                <span className="text-xs text-ink-muted">
                  {collection.modelIds
                    .map((id) => byId.get(id)?.displayName)
                    .filter(Boolean)
                    .join(", ") || "No models yet"}
                </span>
              </span>
              {canManage && (
                <span className="flex items-center gap-1">
                  <IconButton
                    label={`Move ${collection.name} up`}
                    icon={<ArrowUp size={14} aria-hidden />}
                    disabled={index === 0}
                    onClick={() => void move(collection, "up")}
                  />
                  <IconButton
                    label={`Move ${collection.name} down`}
                    icon={<ArrowDown size={14} aria-hidden />}
                    disabled={index === collections.length - 1}
                    onClick={() => void move(collection, "down")}
                  />
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setEditing(collection);
                    }}
                  >
                    Choose models
                  </Button>
                  <ConfirmDialog
                    title={`Delete the collection ${collection.name}?`}
                    description="Only the list is removed; the models stay."
                    confirmLabel="Delete collection"
                    danger
                    onConfirm={async () => {
                      try {
                        await apiFetch(`/ai/collections/${collection.id}`, {
                          method: "DELETE",
                          body: { expectedVersion: collection.version },
                        });
                        onChanged(collections.filter((c) => c.id !== collection.id));
                      } catch (error) {
                        toast.show({ title: errorMessage(error), tone: "danger" });
                      }
                    }}
                    trigger={(open) => (
                      <IconButton
                        label={`Delete ${collection.name}`}
                        icon={<Trash2 size={14} aria-hidden />}
                        onClick={open}
                      />
                    )}
                  />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) void create();
          }}
        >
          <div className="min-w-48 flex-1">
            <TextField
              label="New collection"
              value={name}
              maxLength={80}
              placeholder="For example: Drafting"
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </div>
          <Button type="submit" disabled={!name.trim()}>
            Create collection
          </Button>
        </form>
      )}
      {editing && (
        <CollectionModels
          collection={editing}
          models={models}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(saved) => {
            onChanged(collections.map((c) => (c.id === saved.id ? saved : c)));
          }}
        />
      )}
    </section>
  );
}

function CollectionModels({
  collection,
  models,
  onClose,
  onSaved,
}: {
  collection: CollectionDto;
  models: ModelDto[];
  onClose: () => void;
  onSaved: (collection: CollectionDto) => void;
}) {
  const [chosen, setChosen] = useState<string[]>(collection.modelIds);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Models in ${collection.name}`}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void apiFetch<CollectionDto>(`/ai/collections/${collection.id}`, {
            method: "PATCH",
            body: { expectedVersion: collection.version, modelIds: chosen },
          })
            .then((saved) => {
              onSaved(saved);
              onClose();
            })
            .catch((caught: unknown) => {
              setError(errorMessage(caught));
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <fieldset className="flex flex-col gap-1">
          <legend className="sr-only">Models</legend>
          {models.map((model) => (
            <label key={model.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(model.id)}
                onChange={(event) => {
                  setChosen((list) =>
                    event.target.checked
                      ? [...list, model.id]
                      : list.filter((id) => id !== model.id),
                  );
                }}
              />
              <span className="break-all">{model.displayName}</span>
            </label>
          ))}
        </fieldset>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ----- Try a model -----------------------------------------------------------------------

const STATUS_LABEL: Record<RunDto["status"], string> = {
  queued: "Waiting for the model…",
  running: "Writing…",
  completed: "Finished",
  canceled: "Stopped",
  failed: "Failed",
  interrupted: "Interrupted",
};

function seconds(from: string | null, to: string | null): string | null {
  if (!from || !to) return null;
  return `${((new Date(to).getTime() - new Date(from).getTime()) / 1000).toFixed(1)} s`;
}

function TryModel({
  models: all,
  collections,
}: {
  models: ModelDto[];
  collections: CollectionDto[];
}) {
  const models = all.filter(writesText);
  const usable = models.filter((m) => m.usable);
  const [modelId, setModelId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [system, setSystem] = useState("");
  const { run, error, starting, active, start, stop } = useRun();
  const chosen = models.find((m) => m.id === (modelId ?? usable[0]?.id)) ?? null;

  return (
    <section aria-labelledby="ai-try" className="flex flex-col gap-3">
      <h2 id="ai-try" className="text-base font-semibold">
        Try a model
      </h2>
      <p className="text-ink-muted">
        Send a short test request. Use made-up text: this is for checking a model, not for your
        manuscript. The answer is shown here only.
      </p>
      <ModelPicker
        models={models}
        collections={collections}
        value={chosen?.id ?? null}
        onChange={setModelId}
      />
      {chosen && (
        <p className="text-xs text-ink-muted" data-testid="try-destination">
          Sent to {chosen.connectionName} (
          {chosen.providerType === "mock"
            ? "test provider on this server"
            : chosen.location === "cloud"
              ? "cloud — leaves this computer"
              : "local"}
          ).
        </p>
      )}
      <details>
        <summary className="cursor-pointer">Instructions for the model (optional)</summary>
        <div className="mt-2">
          <TextAreaField
            label="Instructions"
            rows={2}
            maxLength={8000}
            value={system}
            onChange={(event) => {
              setSystem(event.target.value);
            }}
          />
        </div>
      </details>
      <TextAreaField
        label="Request"
        rows={3}
        maxLength={RUN_PROMPT_MAX}
        value={prompt}
        onChange={(event) => {
          setPrompt(event.target.value);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          busy={starting}
          disabled={!chosen?.usable || !prompt.trim() || active}
          onClick={() => {
            if (!chosen) return;
            void start({
              modelId: chosen.id,
              prompt,
              ...(system.trim() ? { system } : {}),
            });
          }}
        >
          Generate
        </Button>
        <Button
          icon={<Square size={12} aria-hidden />}
          disabled={!active}
          onClick={() => void stop()}
        >
          Stop
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {run && (
        <div
          className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3"
          data-testid="try-result"
        >
          <p role="status" className="text-control font-medium" data-testid="try-status">
            {STATUS_LABEL[run.status]}
            {run.status === "queued" && run.queuePosition
              ? ` (${String(run.queuePosition)} ahead)`
              : ""}
            {run.errorMessage && run.status !== "completed" && run.status !== "canceled"
              ? ` — ${run.errorMessage}`
              : ""}
          </p>
          {run.reasoning && (
            <details>
              <summary className="cursor-pointer text-control">The model&apos;s thinking</summary>
              <p className="mt-1 text-control whitespace-pre-wrap text-ink-muted">
                {run.reasoning}
              </p>
            </details>
          )}
          <p className="whitespace-pre-wrap" data-testid="try-output" aria-live="off">
            {run.output || (run.status === "running" || run.status === "queued" ? "…" : "")}
          </p>
          <p className="text-xs text-ink-muted">
            {run.modelName} · {run.providerName}
            {seconds(run.startedAt, run.firstTokenAt)
              ? ` · first words after ${String(seconds(run.startedAt, run.firstTokenAt))}`
              : ""}
            {seconds(run.startedAt, run.finishedAt)
              ? ` · total ${String(seconds(run.startedAt, run.finishedAt))}`
              : ""}
            {run.usage && (run.usage.inputTokens !== null || run.usage.outputTokens !== null)
              ? ` · tokens in/out ${String(run.usage.inputTokens ?? "?")}/${String(run.usage.outputTokens ?? "?")} (reported by the provider)`
              : ` · about ${String(run.inputTokensEstimate)} tokens sent (estimate)`}
            {run.droppedParameters.length > 0
              ? ` · not supported, not sent: ${run.droppedParameters.join(", ")}`
              : ""}
          </p>
        </div>
      )}
    </section>
  );
}
