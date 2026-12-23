"use client";

import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import type { PromptInput } from "@/shared/schemas/prompts.ts";

// The chosen prompt's inputs (PRM-004, WSH-003): one field each. Values are sent with the
// preview and validated there; nothing is filled in silently except the prompt's defaults.

export function PromptInputFields({
  inputs,
  values,
  onChange,
}: {
  inputs: PromptInput[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  if (inputs.length === 0) return null;
  const set = (key: string, value: string) => {
    onChange({ ...values, [key]: value });
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-medium">Prompt inputs</legend>
      {inputs.map((input) =>
        input.kind === "choice" ? (
          <SelectField
            key={input.key}
            label={input.label}
            value={values[input.key] ?? (input.default === null ? "" : String(input.default))}
            onChange={(e) => {
              set(input.key, e.target.value);
            }}
            options={[
              ...(input.required ? [] : [{ value: "", label: "—" }]),
              ...input.options.map((o) => ({ value: o, label: o })),
            ]}
          />
        ) : input.kind === "longtext" ? (
          <TextAreaField
            key={input.key}
            label={input.label}
            rows={2}
            value={values[input.key] ?? ""}
            onChange={(e) => {
              set(input.key, e.target.value);
            }}
          />
        ) : (
          <TextField
            key={input.key}
            label={input.label}
            required={input.required}
            value={values[input.key] ?? ""}
            onChange={(e) => {
              set(input.key, e.target.value);
            }}
          />
        ),
      )}
    </fieldset>
  );
}
