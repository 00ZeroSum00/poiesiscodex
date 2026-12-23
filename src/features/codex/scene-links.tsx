"use client";

import { X } from "lucide-react";
import { SelectField } from "@/components/ui/field.tsx";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { EntryAvatar } from "@/features/codex/codex-ui.tsx";
import { useEntryChoices } from "@/features/codex/use-codex-data.ts";
import { CODEX_TYPE_LABEL } from "@/shared/schemas/codex.ts";

// A scene's links to the Codex (CDX-012, ADR-062): the point-of-view character and manual
// references ("this scene involves…"), kept apart from detected mentions.

export function SceneLinksFields({
  povEntryId,
  referenceIds,
  disabled,
  onPovChange,
  onReferencesChange,
}: {
  povEntryId: string;
  referenceIds: string[];
  disabled: boolean;
  onPovChange: (id: string) => void;
  onReferencesChange: (ids: string[]) => void;
}) {
  const codex = useOptionalCodex();
  const entries = useEntryChoices();
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const characters = entries.filter((entry) => entry.type === "character");
  const addable = entries.filter((entry) => !referenceIds.includes(entry.id));

  return (
    <div className="flex flex-col gap-3">
      <SelectField
        label="Point-of-view character (Codex)"
        value={povEntryId}
        disabled={disabled}
        onChange={(event) => {
          onPovChange(event.target.value);
        }}
        options={[
          { value: "", label: characters.length ? "None" : "No character entries yet" },
          ...(povEntryId && !byId.has(povEntryId)
            ? [{ value: povEntryId, label: "(unavailable entry)" }]
            : []),
          ...characters.map((entry) => ({ value: entry.id, label: entry.name })),
        ]}
      />
      <fieldset className="flex flex-col gap-1.5">
        <legend className="font-medium">Codex references</legend>
        <p className="text-xs text-ink-muted">
          Entries this scene involves, even when they aren’t named in the text.
        </p>
        {referenceIds.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5">
            {referenceIds.map((id) => {
              const entry = byId.get(id);
              return (
                <li
                  key={id}
                  className="inline-flex items-center gap-1 rounded-full border border-rule py-0.5 pr-1 pl-0.5 text-xs"
                >
                  {entry ? (
                    <EntryAvatar
                      type={entry.type}
                      thumbnail={entry.thumbnail}
                      color={entry.color}
                      size={18}
                    />
                  ) : null}
                  {entry && codex ? (
                    <button
                      type="button"
                      className="hover:underline"
                      onClick={() => {
                        codex.openEntry(id);
                      }}
                    >
                      {entry.name}
                    </button>
                  ) : (
                    <span>{entry?.name ?? "Unavailable entry"}</span>
                  )}
                  {disabled ? null : (
                    <button
                      type="button"
                      aria-label={`Remove reference to ${entry?.name ?? "entry"}`}
                      className="rounded-full p-0.5 text-ink-muted hover:text-danger"
                      onClick={() => {
                        onReferencesChange(referenceIds.filter((value) => value !== id));
                      }}
                    >
                      <X size={12} aria-hidden />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        {disabled ? null : (
          <SelectField
            label="Add a reference"
            hideLabel
            value=""
            onChange={(event) => {
              if (event.target.value) onReferencesChange([...referenceIds, event.target.value]);
            }}
            options={[
              { value: "", label: addable.length ? "Add a reference…" : "No more entries to add" },
              ...addable.map((entry) => ({
                value: entry.id,
                label: `${entry.name} (${CODEX_TYPE_LABEL[entry.type]})`,
              })),
            ]}
          />
        )}
      </fieldset>
    </div>
  );
}
