"use client";

import { useCallback, useState } from "react";
import { SelectField } from "@/components/ui/field.tsx";
import type { ModelDto } from "@/shared/schemas/ai.ts";
import type { PersonaDto } from "@/shared/schemas/personas.ts";

// The Persona dropdown (ADR-121, PRM-016) in Write's AI dialog, Workshop chat and the context
// preview. A persona only changes the voice; choosing one with a preferred model switches the
// model picker to it when that model can be used, and otherwise says why and keeps the model.

/** Where a persona is chosen; each remembers its own choice for this browser tab. */
export type PersonaAction =
  "write-beat" | "write-rewrite" | "write-summary" | "chat" | "workshop-preview";

const remembered = new Map<PersonaAction, string>();

export function usePersonaChoice({
  action,
  personas,
  models,
  modelId,
  setModelId,
}: {
  action: PersonaAction | null;
  personas: PersonaDto[];
  models: ModelDto[];
  modelId: string | null;
  setModelId: (id: string) => void;
}) {
  const [chosen, setChosen] = useState<{ action: PersonaAction | null; id: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The last choice for this action, if that persona is still offered here.
  const raw = chosen?.action === action ? chosen.id : action ? (remembered.get(action) ?? "") : "";
  const personaId = raw && personas.some((p) => p.id === raw) ? raw : "";

  const choose = useCallback(
    (id: string) => {
      if (action) remembered.set(action, id);
      setChosen({ action, id });
      const persona = personas.find((p) => p.id === id);
      const preferred = persona?.model ?? null;
      if (!persona || !preferred) {
        setNotice(null);
        return;
      }
      const current = models.find((m) => m.id === modelId);
      const target = models.find((m) => m.id === preferred.id);
      if (preferred.usable && target?.usable) {
        if (target.id !== modelId) {
          setModelId(target.id);
          setNotice(`Model switched to ${target.displayName} for ${persona.name}.`);
        } else {
          setNotice(null);
        }
        return;
      }
      const reason = preferred.reason ?? "It isn't available.";
      setNotice(
        `${persona.name} is set to use ${preferred.name}, which can't be used now: ${reason}` +
          (current ? ` Keeping ${current.displayName}.` : ""),
      );
    },
    [action, personas, models, modelId, setModelId],
  );

  const reset = useCallback(() => {
    setNotice(null);
  }, []);

  return { personaId, choose, notice, reset };
}

export function PersonaField({
  personas,
  value,
  onChange,
  notice,
}: {
  personas: PersonaDto[];
  value: string;
  onChange: (personaId: string) => void;
  notice: string | null;
}) {
  const builtIn = personas.filter((p) => p.builtIn);
  const own = personas.filter((p) => !p.builtIn);
  const label = (p: PersonaDto) =>
    `${p.name}${p.builtIn ? "" : ` (${p.scopeLabel})`}${p.model ? ` · ${p.model.name}` : ""}`;
  return (
    <div className="flex flex-col gap-1">
      <SelectField
        label="Persona"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        hint="Changes the voice only: what context is sent stays the same."
        options={[
          { value: "", label: "Prompt's own voice" },
          ...builtIn.map((p) => ({ value: p.id, label: label(p) })),
          ...own.map((p) => ({ value: p.id, label: label(p) })),
        ]}
      />
      {notice && (
        <p role="status" className="text-xs text-ink-muted">
          {notice}
        </p>
      )}
    </div>
  );
}
