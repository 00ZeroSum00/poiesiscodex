"use client";

import { Download, Plus, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import {
  ApiClientError,
  apiFetch,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import {
  ALL_VARIABLE_NAMES,
  PROMPT_TYPE_HELP,
  PROMPT_TYPE_LABEL,
  PROMPT_TYPES,
  variableInfo,
  type PromptTypeName,
} from "@/shared/prompts/catalogue.ts";
import type { NovelDto, Page, SeriesDto } from "@/shared/schemas/library.ts";
import {
  INPUT_KINDS,
  PROMPT_KIND_LABEL,
  type PromptDefaultDto,
  type PromptDto,
  type PromptInput,
  type PromptScope,
  type PromptVersionDto,
} from "@/shared/schemas/prompts.ts";

// Prompt Library (ADR-093, PRM-001…013): prompts by type, components and personas; an
// editor whose saves are new versions; history with restore; copies; defaults; JSON files.

interface Scopes {
  novels: { id: string; title: string }[];
  series: { id: string; title: string }[];
}

const scopeKey = (scope: PromptScope) =>
  scope.level === "account"
    ? "account"
    : scope.level === "novel"
      ? `novel:${scope.novelId}`
      : `series:${scope.seriesId}`;

function scopeFromKey(key: string): PromptScope {
  const [level, id = ""] = key.split(":");
  if (level === "novel") return { level: "novel", novelId: id };
  if (level === "series") return { level: "series", seriesId: id };
  return { level: "account" };
}

function scopeOptions(scopes: Scopes, canManage: boolean) {
  return [
    ...(canManage ? [{ value: "account", label: "All novels" }] : []),
    ...scopes.series.map((s) => ({ value: `series:${s.id}`, label: `Series: ${s.title}` })),
    ...scopes.novels.map((n) => ({ value: `novel:${n.id}`, label: `Novel: ${n.title}` })),
  ];
}

function issueText(error: unknown): string[] {
  if (
    error instanceof ApiClientError &&
    typeof error.details === "object" &&
    error.details !== null
  ) {
    const issues = (
      error.details as { issues?: { message?: string; line?: number; column?: number }[] }
    ).issues;
    if (Array.isArray(issues) && issues.length > 0) {
      return issues.map((i) =>
        i.line
          ? `${i.message ?? ""} (line ${String(i.line)}, column ${String(i.column ?? 1)})`
          : (i.message ?? ""),
      );
    }
  }
  return [errorMessage(error)];
}

export function PromptLibrary({ canManage }: { canManage: boolean }) {
  const toast = useToast();
  const [prompts, setPrompts] = useState<PromptDto[] | null>(null);
  const [defaults, setDefaults] = useState<PromptDefaultDto[]>([]);
  const [scopes, setScopes] = useState<Scopes>({ novels: [], series: [] });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [list, defs, novels, series] = await Promise.all([
        apiFetch<PromptDto[]>(`/prompts${showArchived ? "?archived=1" : ""}`),
        apiFetch<PromptDefaultDto[]>("/prompts/defaults"),
        apiFetch<Page<NovelDto>>("/novels?limit=200"),
        apiFetch<Page<SeriesDto>>("/series?limit=200"),
      ]);
      setPrompts(list);
      setDefaults(defs);
      setScopes({
        novels: novels.items.map((n) => ({ id: n.id, title: n.title })),
        series: series.items.map((s) => ({ id: s.id, title: s.title })),
      });
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error, "The prompt library could not be loaded."));
    }
  }, [showArchived]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const selected = prompts?.find((p) => p.id === selectedId) ?? null;
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (prompts ?? []).filter(
      (p) =>
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q),
    );
    return [
      ...PROMPT_TYPES.map((type) => ({
        key: type,
        label: PROMPT_TYPE_LABEL[type],
        items: list.filter((p) => p.kind === "prompt" && p.type === type),
      })),
      { key: "component", label: "Components", items: list.filter((p) => p.kind === "component") },
      { key: "persona", label: "Personas", items: list.filter((p) => p.kind === "persona") },
    ];
  }, [prompts, query]);

  const accountDefault = (type: PromptTypeName | null) =>
    type
      ? defaults.find((d) => d.type === type && d.scope.level === "account")?.promptId
      : undefined;

  const replace = (updated: PromptDto) => {
    setPrompts((list) =>
      list
        ? list.some((p) => p.id === updated.id)
          ? list.map((p) => (p.id === updated.id ? updated : p))
          : [...list, updated]
        : list,
    );
    setSelectedId(updated.id);
  };

  const importFile = async (file: File) => {
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const created = await apiFetch<PromptDto>("/prompts/import", {
        method: "POST",
        body: {
          file: parsed,
          scope: canManage
            ? { level: "account" }
            : scopeFromKey(scopeOptions(scopes, false)[0]?.value ?? "account"),
        },
        headers: { "Idempotency-Key": newIdempotencyKey() },
      });
      await load();
      setSelectedId(created.id);
      toast.show({ title: `Imported “${created.name}”.`, tone: "ok" });
    } catch (error) {
      toast.show({
        title: "Import failed",
        description: issueText(error).join(" "),
        tone: "danger",
      });
    }
  };

  if (loadError)
    return (
      <p role="alert" className="text-danger">
        {loadError}
      </p>
    );
  if (!prompts) return <p className="text-ink-muted">Loading prompts…</p>;

  const library = (
    <div className="grid gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Button
            icon={<Plus size={16} aria-hidden />}
            onClick={() => {
              setCreating(true);
            }}
          >
            New
          </Button>
          <Button
            icon={<Upload size={16} aria-hidden />}
            onClick={() => fileInput.current?.click()}
          >
            Import
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            aria-label="Import a prompt file"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importFile(file);
            }}
          />
        </div>
        <TextField
          label="Search prompts"
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => {
              setShowArchived(e.target.checked);
            }}
          />
          Show archived
        </label>
        <nav aria-label="Prompts" className="flex flex-col gap-3">
          {groups.map((group) => (
            <section key={group.key} aria-labelledby={`group-${group.key}`}>
              <h2
                id={`group-${group.key}`}
                className="mb-1 text-xs font-semibold tracking-wide text-ink-muted uppercase"
              >
                {group.label}
              </h2>
              {group.items.length === 0 ? (
                <p className="text-sm text-ink-muted">None.</p>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {group.items.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        aria-pressed={p.id === selectedId}
                        onClick={() => {
                          setSelectedId(p.id);
                        }}
                        className="w-full rounded px-2 py-1.5 text-left hover:bg-sunken aria-pressed:bg-sunken aria-pressed:font-medium"
                      >
                        <span className="block truncate">{p.name}</span>
                        <span className="block truncate text-xs text-ink-muted">
                          {p.builtIn ? "Built in" : p.scopeLabel}
                          {accountDefault(p.type) === p.id ? " · Default" : ""}
                          {p.archived ? " · Archived" : ""}
                          {p.issues.length > 0 ? " · Needs fixing" : ""}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </nav>
      </div>
      <div className="min-w-0">
        {selected ? (
          <PromptDetail
            key={`${selected.id}:${String(selected.version)}`}
            prompt={selected}
            scopes={scopes}
            canManage={canManage}
            onChanged={replace}
            onArchived={() => {
              setSelectedId(null);
              void load();
            }}
            onCopied={(copy) => {
              replace(copy);
              toast.show({ title: `Made “${copy.name}”.`, tone: "ok" });
            }}
          />
        ) : (
          <div className="rounded-[var(--radius-panel)] border border-dashed border-rule p-6 text-ink-muted">
            <p>
              Choose a prompt to see or edit it. Built-in prompts can be copied and the copies
              changed.
            </p>
            <p className="mt-2">
              Story text is always sent between clear markers and is never treated as instructions.
            </p>
          </div>
        )}
      </div>
      <NewPromptDialog
        open={creating}
        onOpenChange={setCreating}
        scopes={scopes}
        canManage={canManage}
        onCreated={(created) => {
          setCreating(false);
          replace(created);
        }}
      />
    </div>
  );

  return (
    <Tabs
      label="Prompt library"
      tabs={[
        { value: "library", label: "Prompts", content: library },
        {
          value: "defaults",
          label: "Defaults",
          content: (
            <PromptDefaults
              prompts={prompts}
              defaults={defaults}
              scopes={scopes}
              canManage={canManage}
              onChanged={setDefaults}
            />
          ),
        },
      ]}
    />
  );
}

function NewPromptDialog({
  open,
  onOpenChange,
  scopes,
  canManage,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scopes: Scopes;
  canManage: boolean;
  onCreated: (prompt: PromptDto) => void;
}) {
  const options = scopeOptions(scopes, canManage);
  const [kind, setKind] = useState<"prompt" | "component" | "persona">("prompt");
  const [type, setType] = useState<PromptTypeName>("chat");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [scope, setScope] = useState(options[0]?.value ?? "account");
  const [error, setError] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError([]);
    try {
      const created = await apiFetch<PromptDto>("/prompts", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: {
          kind,
          type: kind === "prompt" ? type : null,
          name,
          slug: kind === "prompt" ? null : slug,
          scope: scopeFromKey(scope),
          userTemplate: kind === "prompt" ? (type === "chat" ? "{{request}}" : "") : "",
        },
      });
      setName("");
      setSlug("");
      onCreated(created);
    } catch (caught) {
      setError(issueText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New prompt"
      description="Start an empty prompt, component or persona."
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <SelectField
          label="Kind"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as typeof kind);
          }}
          options={(["prompt", "component", "persona"] as const).map((k) => ({
            value: k,
            label: PROMPT_KIND_LABEL[k],
          }))}
        />
        {kind === "prompt" ? (
          <SelectField
            label="Used for"
            value={type}
            onChange={(e) => {
              setType(e.target.value as PromptTypeName);
            }}
            options={PROMPT_TYPES.map((t) => ({ value: t, label: PROMPT_TYPE_LABEL[t] }))}
            hint={PROMPT_TYPE_HELP[type]}
          />
        ) : (
          <TextField
            label="Short name"
            value={slug}
            onChange={(e) => {
              setSlug(e.target.value);
            }}
            hint="Lower-case letters, digits and hyphens. Include it in a prompt with {{> short-name}}."
            required
          />
        )}
        <TextField
          label="Name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          required
          maxLength={120}
        />
        <SelectField
          label="Available in"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value);
          }}
          options={options}
        />
        {error.length > 0 && (
          <ul role="alert" className="list-disc pl-5 text-danger">
            {error.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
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
          <Button type="submit" variant="primary" busy={busy} disabled={options.length === 0}>
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PromptDetail({
  prompt,
  scopes,
  canManage,
  onChanged,
  onArchived,
  onCopied,
}: {
  prompt: PromptDto;
  scopes: Scopes;
  canManage: boolean;
  onChanged: (prompt: PromptDto) => void;
  onArchived: () => void;
  onCopied: (copy: PromptDto) => void;
}) {
  const toast = useToast();
  const readOnly =
    prompt.builtIn || prompt.archived || (prompt.scope.level === "account" && !canManage);
  const [name, setName] = useState(prompt.name);
  const [description, setDescription] = useState(prompt.description);
  const [category, setCategory] = useState(prompt.category);
  const [system, setSystem] = useState(prompt.current.systemTemplate);
  const [user, setUser] = useState(prompt.current.userTemplate);
  const [inputs, setInputs] = useState<PromptInput[]>(prompt.current.inputs);
  const [temperature, setTemperature] = useState(
    prompt.current.modelDefaults.temperature?.toString() ?? "",
  );
  const [maxOutput, setMaxOutput] = useState(
    prompt.current.modelDefaults.maxOutput?.toString() ?? "",
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<PromptVersionDto[] | null>(null);
  const [copyScope, setCopyScope] = useState(
    scopeOptions(scopes, canManage)[0]?.value ?? "account",
  );
  const isPrompt = prompt.kind === "prompt";
  const variables = isPrompt && prompt.type ? variableInfo(prompt.type) : variableInfo(null);

  const save = async () => {
    setBusy(true);
    setErrors([]);
    try {
      const updated = await apiFetch<PromptDto>(`/prompts/${prompt.id}`, {
        method: "PATCH",
        body: {
          expectedVersion: prompt.version,
          name,
          description,
          category,
          body: {
            systemTemplate: isPrompt ? system : "",
            userTemplate: user,
            inputs: isPrompt ? inputs : [],
            modelDefaults: {
              ...(temperature.trim() ? { temperature: Number(temperature) } : {}),
              ...(maxOutput.trim() ? { maxOutput: Number(maxOutput) } : {}),
            },
          },
        },
      });
      onChanged(updated);
      toast.show({ title: `Saved as version ${String(updated.current.number)}.`, tone: "ok" });
    } catch (caught) {
      setErrors(issueText(caught));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      const created = await apiFetch<PromptDto>(`/prompts/${encodeURIComponent(prompt.id)}/clone`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: { scope: scopeFromKey(copyScope) },
      });
      onCopied(created);
    } catch (caught) {
      toast.show({ title: "Could not copy", description: errorMessage(caught), tone: "danger" });
    }
  };

  const showHistory = async () => {
    try {
      setHistory(
        await apiFetch<PromptVersionDto[]>(`/prompts/${encodeURIComponent(prompt.id)}/history`),
      );
    } catch (caught) {
      toast.show({
        title: "Could not load history",
        description: errorMessage(caught),
        tone: "danger",
      });
    }
  };

  const restore = async (version: PromptVersionDto) => {
    try {
      const updated = await apiFetch<PromptDto>(`/prompts/${prompt.id}`, {
        method: "PATCH",
        body: { expectedVersion: prompt.version, restoreVersionId: version.id },
      });
      onChanged(updated);
      toast.show({
        title: `Version ${String(version.number)} restored as version ${String(updated.current.number)}.`,
        tone: "ok",
      });
    } catch (caught) {
      toast.show({ title: "Could not restore", description: errorMessage(caught), tone: "danger" });
    }
  };

  return (
    <section aria-labelledby="prompt-title" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id="prompt-title" className="text-lg font-semibold break-words">
            {prompt.name}
          </h2>
          <p className="text-sm text-ink-muted">
            {PROMPT_KIND_LABEL[prompt.kind]}
            {prompt.type ? ` · ${PROMPT_TYPE_LABEL[prompt.type]}` : ""}
            {prompt.slug ? ` · {{> ${prompt.slug}}}` : ""} ·{" "}
            {prompt.builtIn ? "Built in" : prompt.scopeLabel} · version {prompt.current.number}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={`/api/v1/prompts/${encodeURIComponent(prompt.id)}/export`}
            download
            className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-control)] border border-rule px-3 hover:bg-sunken"
          >
            <Download size={16} aria-hidden /> Export
          </a>
          {!prompt.builtIn && <Button onClick={() => void showHistory()}>History</Button>}
          {!prompt.builtIn && !readOnly && (
            <ConfirmDialog
              trigger={(open) => (
                <Button variant="danger" onClick={open}>
                  Archive
                </Button>
              )}
              title={`Archive “${prompt.name}”?`}
              description="It leaves the library and stops being a default. Its versions are kept, so earlier runs still name them."
              confirmLabel="Archive prompt"
              danger
              onConfirm={async () => {
                try {
                  await apiFetch(`/prompts/${prompt.id}`, {
                    method: "DELETE",
                    body: { expectedVersion: prompt.version },
                  });
                  onArchived();
                } catch (caught) {
                  toast.show({
                    title: "Could not archive",
                    description: errorMessage(caught),
                    tone: "danger",
                  });
                }
              }}
            />
          )}
        </div>
      </header>

      {prompt.issues.length > 0 && (
        <div role="alert" className="rounded border border-danger p-3 text-danger">
          <p className="font-medium">This prompt needs fixing before it can run:</p>
          <ul className="list-disc pl-5">
            {prompt.issues.map((i) => (
              <li key={i.message}>{i.message}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-2 rounded border border-rule p-3">
        <SelectField
          label="Copy to"
          value={copyScope}
          onChange={(e) => {
            setCopyScope(e.target.value);
          }}
          options={scopeOptions(scopes, canManage)}
        />
        <Button onClick={() => void copy()}>Make a copy</Button>
      </div>

      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={readOnly} className="flex flex-col gap-3">
          <legend className="sr-only">Prompt details</legend>
          <TextField
            label="Name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            maxLength={120}
            required
          />
          <TextField
            label="Description"
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
            }}
            maxLength={1000}
          />
          <TextField
            label="Category"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
            }}
            maxLength={60}
          />
          {isPrompt && (
            <TextAreaField
              label="Instructions (system message)"
              value={system}
              onChange={(e) => {
                setSystem(e.target.value);
              }}
              rows={6}
              className="font-mono text-sm"
              hint="How the model should behave. Sent first."
            />
          )}
          <TextAreaField
            label={isPrompt ? "Request (user message)" : "Text"}
            value={user}
            onChange={(e) => {
              setUser(e.target.value);
            }}
            rows={10}
            className="font-mono text-sm"
            hint={
              isPrompt
                ? "What to do, with variables for the story material."
                : "Inserted wherever a prompt includes it."
            }
          />
          {isPrompt && <InputsEditor inputs={inputs} onChange={setInputs} />}
          {isPrompt && (
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                label="Temperature"
                type="number"
                min={0}
                max={2}
                step={0.05}
                value={temperature}
                onChange={(e) => {
                  setTemperature(e.target.value);
                }}
                hint="Empty uses the model's setting."
              />
              <TextField
                label="Answer length (tokens)"
                type="number"
                min={1}
                max={32768}
                value={maxOutput}
                onChange={(e) => {
                  setMaxOutput(e.target.value);
                }}
                hint="Room kept for the answer. Empty means 1,024."
              />
            </div>
          )}
        </fieldset>
        {errors.length > 0 && (
          <ul role="alert" className="list-disc pl-5 text-danger">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
        {!readOnly && (
          <div className="flex justify-end">
            <Button type="submit" variant="primary" busy={busy}>
              Save new version
            </Button>
          </div>
        )}
        {readOnly && (
          <p className="text-sm text-ink-muted">
            {prompt.builtIn
              ? "Built-in prompts can’t be changed. Make a copy to edit it."
              : prompt.archived
                ? "Archived prompts can’t be changed."
                : "Only the workspace owner can change prompts for all novels."}
          </p>
        )}
      </form>

      <details className="rounded border border-rule p-3">
        <summary className="cursor-pointer font-medium">Variables you can use</summary>
        <p className="mt-2 text-sm text-ink-muted">
          Insert with <code>{"{{name}}"}</code>; test with{" "}
          <code>{"{{#if name}}…{{else}}…{{/if}}"}</code>; include a component or persona with{" "}
          <code>{"{{> short-name}}"}</code>; inputs are <code>{"{{input.key}}"}</code>. Write{" "}
          <code>{"\\{{"}</code> for literal braces.
        </p>
        <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
          {variables.map((v) => (
            <li key={v.name}>
              <code>{`{{${v.name}}}`}</code> — {v.label}
              {v.data ? " (story material, delimited)" : ""}
            </li>
          ))}
        </ul>
        {!isPrompt && (
          <p className="mt-2 text-sm text-ink-muted">
            Components may use any of the {ALL_VARIABLE_NAMES.size} variables; a prompt only fills
            those its type has.
          </p>
        )}
      </details>

      <Dialog
        open={history !== null}
        onOpenChange={(open) => {
          if (!open) setHistory(null);
        }}
        title={`History of “${prompt.name}”`}
        description="Every save is kept. Restoring makes a new version with the old text."
        wide
      >
        <ol className="flex flex-col gap-2">
          {(history ?? []).map((v) => (
            <li
              key={v.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-rule p-2"
            >
              <span>
                Version {v.number} · {new Date(v.createdAt).toLocaleString()}
                {v.number === prompt.current.number ? " · current" : ""}
              </span>
              {v.number !== prompt.current.number && !readOnly && (
                <Button
                  onClick={() => {
                    setHistory(null);
                    void restore(v);
                  }}
                >
                  Restore version {v.number}
                </Button>
              )}
            </li>
          ))}
        </ol>
      </Dialog>
    </section>
  );
}

function InputsEditor({
  inputs,
  onChange,
}: {
  inputs: PromptInput[];
  onChange: (inputs: PromptInput[]) => void;
}) {
  const update = (index: number, patch: Partial<PromptInput>) => {
    onChange(inputs.map((input, i) => (i === index ? { ...input, ...patch } : input)));
  };
  return (
    <fieldset className="flex flex-col gap-2 rounded border border-rule p-3">
      <legend className="px-1 font-medium">Inputs</legend>
      <p className="text-sm text-ink-muted">
        Values the author fills in when running the prompt, used as {"{{input.key}}"}.
      </p>
      {inputs.map((input, index) => (
        <div key={index} className="grid gap-2 rounded bg-sunken p-2 sm:grid-cols-2">
          <TextField
            label="Key"
            value={input.key}
            onChange={(e) => {
              update(index, { key: e.target.value });
            }}
          />
          <TextField
            label="Label"
            value={input.label}
            onChange={(e) => {
              update(index, { label: e.target.value });
            }}
          />
          <SelectField
            label="Kind"
            value={input.kind}
            onChange={(e) => {
              update(index, { kind: e.target.value as PromptInput["kind"] });
            }}
            options={INPUT_KINDS.map((k) => ({ value: k, label: k }))}
          />
          <TextField
            label="Default"
            value={input.default === null ? "" : String(input.default)}
            onChange={(e) => {
              update(index, { default: e.target.value === "" ? null : e.target.value });
            }}
          />
          {input.kind === "choice" && (
            <TextField
              label="Options (comma-separated)"
              value={input.options.join(", ")}
              onChange={(e) => {
                update(index, {
                  options: e.target.value
                    .split(",")
                    .map((o) => o.trim())
                    .filter(Boolean),
                });
              }}
            />
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={input.required}
              onChange={(e) => {
                update(index, { required: e.target.checked });
              }}
            />
            Required
          </label>
          <div className="sm:col-span-2">
            <Button
              variant="ghost"
              onClick={() => {
                onChange(inputs.filter((_, i) => i !== index));
              }}
            >
              Remove input “{input.label || input.key}”
            </Button>
          </div>
        </div>
      ))}
      <div>
        <Button
          onClick={() => {
            onChange([
              ...inputs,
              {
                key: `input_${String(inputs.length + 1)}`,
                label: "New input",
                kind: "text",
                required: false,
                default: null,
                options: [],
              },
            ]);
          }}
        >
          Add input
        </Button>
      </div>
    </fieldset>
  );
}

function PromptDefaults({
  prompts,
  defaults,
  scopes,
  canManage,
  onChanged,
}: {
  prompts: PromptDto[];
  defaults: PromptDefaultDto[];
  scopes: Scopes;
  canManage: boolean;
  onChanged: (defaults: PromptDefaultDto[]) => void;
}) {
  const toast = useToast();
  const options = scopeOptions(scopes, canManage);
  const [scope, setScope] = useState(options[0]?.value ?? "account");
  const current = (type: PromptTypeName) =>
    defaults.find((d) => d.type === type && scopeKey(d.scope) === scope)?.promptId ?? "";
  const visible = (p: PromptDto) => {
    if (p.builtIn || p.scope.level === "account") return true;
    if (scope.startsWith("novel:")) {
      const novelId = scope.slice(6);
      return p.scope.level === "novel" ? p.scope.novelId === novelId : true; // the server checks series membership
    }
    return p.scope.level === "series" && scope === `series:${p.scope.seriesId}`;
  };
  const set = async (type: PromptTypeName, promptId: string) => {
    try {
      onChanged(
        await apiFetch<PromptDefaultDto[]>("/prompts/defaults", {
          method: "PUT",
          body: { scope: scopeFromKey(scope), type, promptId: promptId || null },
        }),
      );
      toast.show({ title: "Default saved.", tone: "ok" });
    } catch (caught) {
      toast.show({
        title: "Could not save the default",
        description: errorMessage(caught),
        tone: "danger",
      });
    }
  };
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <p className="text-ink-muted">
        Which prompt each task uses when you don’t choose one. A novel’s choice wins over its
        series’, which wins over the choice for all novels; otherwise the built-in prompt is used.
      </p>
      <SelectField
        label="Defaults for"
        value={scope}
        onChange={(e) => {
          setScope(e.target.value);
        }}
        options={options}
      />
      {PROMPT_TYPES.map((type) => (
        <SelectField
          key={`${scope}-${type}`}
          label={PROMPT_TYPE_LABEL[type]}
          value={current(type)}
          onChange={(e) => void set(type, e.target.value)}
          options={[
            {
              value: "",
              label: scope === "account" ? "Built-in default" : "Use the next level's default",
            },
            ...prompts
              .filter((p) => p.kind === "prompt" && p.type === type && !p.archived && visible(p))
              .map((p) => ({ value: p.id, label: `${p.name}${p.builtIn ? " (built in)" : ""}` })),
          ]}
        />
      ))}
    </div>
  );
}
