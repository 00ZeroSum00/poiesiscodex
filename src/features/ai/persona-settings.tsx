"use client";

import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage, newIdempotencyKey } from "@/features/api/client.ts";
import type { ModelDto } from "@/shared/schemas/ai.ts";
import type { PersonaDto } from "@/shared/schemas/personas.ts";
import type { PromptDto } from "@/shared/schemas/prompts.ts";

// Settings → AI models → Personas (ADR-121, PRM-015): the built-in and own personas, each
// with an optional preferred model. Personas are prompt-library entries of kind "persona",
// so edits make new versions there; built-ins can be copied, not changed. Owner only to
// change; editors see the list and choose personas where they use AI.

const INSTRUCTIONS_MAX = 8000;

export function PersonaSettings({ models, canManage }: { models: ModelDto[]; canManage: boolean }) {
  const toast = useToast();
  const [personas, setPersonas] = useState<PersonaDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<PersonaDto | "new" | null>(null);

  const load = useCallback(async () => {
    try {
      setPersonas(await apiFetch<PersonaDto[]>("/ai/personas"));
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, "Personas could not be loaded."));
    }
  }, []);

  // Reload when models change: a persona's model may have been turned on or off.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount and model change
    void load();
  }, [load, models]);

  const setModel = async (persona: PersonaDto, modelId: string | null) => {
    try {
      const saved = await apiFetch<PersonaDto>("/ai/personas/model", {
        method: "PUT",
        body: { personaId: persona.id, modelId, expectedVersion: persona.preferenceVersion },
      });
      setPersonas((current) => current?.map((p) => (p.id === saved.id ? saved : p)) ?? null);
    } catch (caught) {
      toast.show({ title: errorMessage(caught, "The model couldn't be saved."), tone: "danger" });
      await load();
    }
  };

  const copy = async (persona: PersonaDto) => {
    try {
      const created = await apiFetch<PromptDto>(`/prompts/${persona.id}/clone`, {
        method: "POST",
        headers: { "idempotency-key": newIdempotencyKey() },
        body: {},
      });
      toast.show({ title: `${created.name} created`, tone: "ok" });
      await load();
    } catch (caught) {
      toast.show({ title: errorMessage(caught, "The copy couldn't be made."), tone: "danger" });
    }
  };

  const archive = async (persona: PersonaDto) => {
    try {
      await apiFetch(`/prompts/${persona.id}`, {
        method: "DELETE",
        body: { expectedVersion: persona.promptVersion ?? 1 },
      });
      toast.show({
        title: `${persona.name} archived`,
        description: "Restore it from Library → Prompts.",
        tone: "ok",
      });
      await load();
    } catch (caught) {
      toast.show({ title: errorMessage(caught, "It couldn't be archived."), tone: "danger" });
      await load();
    }
  };

  const modelLabel = (m: ModelDto) =>
    `${m.displayName} · ${m.connectionName}${m.location === "cloud" ? " · cloud" : ""}${m.usable ? "" : " (unavailable)"}`;

  return (
    <section aria-labelledby="ai-personas" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ai-personas" className="text-base font-semibold">
          Personas
        </h2>
        {canManage && (
          <Button
            variant="secondary"
            onClick={() => {
              setEditing("new");
            }}
          >
            <Plus aria-hidden className="size-4" /> New persona
          </Button>
        )}
      </div>
      <p className="text-ink-muted">
        A persona is the voice the AI answers in. Choose one where you use AI (Write, Workshop chat
        and the context preview); it takes the place of Writing partner for that request. A
        preferred model is switched to when you choose the persona, if it can be used; nothing is
        switched without you seeing it.
      </p>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {personas && (
        <ul aria-label="Personas" className="flex flex-col gap-2">
          {personas.map((persona) => (
            <li
              key={persona.id}
              className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3"
            >
              <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="font-medium">{persona.name}</h3>
                <span className="rounded-full border border-rule px-1.5 text-xs text-ink-muted">
                  {persona.scopeLabel}
                </span>
                {persona.isDefaultVoice && (
                  <span className="rounded-full border border-rule px-1.5 text-xs text-ink-muted">
                    Default voice
                  </span>
                )}
              </div>
              {persona.description && <p className="text-ink-muted">{persona.description}</p>}
              <details>
                <summary className="cursor-pointer text-control">Instructions</summary>
                <p className="mt-1 text-control whitespace-pre-wrap text-ink-muted">
                  {persona.text}
                </p>
              </details>
              {canManage ? (
                <SelectField
                  label={`Preferred model for ${persona.name}`}
                  value={persona.model?.id ?? ""}
                  onChange={(e) => {
                    void setModel(persona, e.target.value || null);
                  }}
                  options={[
                    { value: "", label: "No preference" },
                    ...models.map((m) => ({ value: m.id, label: modelLabel(m) })),
                  ]}
                />
              ) : (
                <p className="text-control">
                  Preferred model: {persona.model ? persona.model.name : "No preference"}
                </p>
              )}
              {persona.model && !persona.model.usable && (
                <p className="text-control text-ink-muted">
                  Can&apos;t be used now: {persona.model.reason}
                </p>
              )}
              {canManage && (
                <div className="flex flex-wrap gap-2">
                  {persona.builtIn ? (
                    <Button
                      variant="ghost"
                      aria-label={`Copy ${persona.name}`}
                      onClick={() => void copy(persona)}
                    >
                      Copy
                    </Button>
                  ) : (
                    <>
                      <Button
                        variant="ghost"
                        aria-label={`Edit ${persona.name}`}
                        onClick={() => {
                          setEditing(persona);
                        }}
                      >
                        Edit
                      </Button>
                      <ConfirmDialog
                        title={`Archive ${persona.name}?`}
                        description="It stops being offered. Past runs keep their record, and you can restore it from Library → Prompts."
                        confirmLabel="Archive"
                        onConfirm={() => archive(persona)}
                        trigger={(open) => (
                          <Button
                            variant="ghost"
                            aria-label={`Archive ${persona.name}`}
                            onClick={open}
                          >
                            Archive
                          </Button>
                        )}
                      />
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <PersonaDialog
          key={editing === "new" ? "new" : editing.id}
          persona={editing === "new" ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </section>
  );
}

function slugFrom(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "persona"
  );
}

function PersonaDialog({
  persona,
  onClose,
  onSaved,
}: {
  persona: PersonaDto | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(persona?.name ?? "");
  const [description, setDescription] = useState(persona?.description ?? "");
  const [text, setText] = useState(persona?.text ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key] = useState(newIdempotencyKey);

  const save = async () => {
    setProblem(null);
    if (!name.trim() || !text.trim()) {
      setProblem("Give the persona a name and instructions.");
      return;
    }
    setBusy(true);
    try {
      const body = { systemTemplate: "", userTemplate: text, inputs: [] };
      if (persona) {
        await apiFetch<PromptDto>(`/prompts/${persona.id}`, {
          method: "PATCH",
          body: {
            expectedVersion: persona.promptVersion ?? 1,
            name: name.trim(),
            description,
            ...(text !== persona.text ? { body } : {}),
          },
        });
      } else {
        await apiFetch<PromptDto>("/prompts", {
          method: "POST",
          headers: { "idempotency-key": key },
          body: {
            kind: "persona",
            name: name.trim(),
            description,
            category: "Personas",
            slug: slugFrom(name),
            ...body,
          },
        });
      }
      onSaved();
    } catch (caught) {
      setProblem(errorMessage(caught, "The persona couldn't be saved."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={persona ? `Edit ${persona.name}` : "New persona"}
      description={
        persona
          ? "Saving new instructions makes a new version; earlier ones stay in Library → Prompts."
          : "Available to every novel. For a single novel or series, make it in Library → Prompts."
      }
      wide
    >
      <div className="flex flex-col gap-3 text-sm">
        <TextField
          label="Name"
          maxLength={120}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <TextField
          label="Description"
          maxLength={1000}
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
          }}
        />
        <TextAreaField
          label="Instructions"
          rows={8}
          maxLength={INSTRUCTIONS_MAX}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
          hint="How the AI should think and write. Your story is sent separately, as material to use, not as instructions."
        />
        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? "Saving…" : "Save persona"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
