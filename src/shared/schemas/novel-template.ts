import { z } from "zod";
import { choiceOptionSchema, codexTypeSchema, fieldKindSchema } from "@/shared/schemas/codex.ts";
import { exportDefaultsPatchSchema } from "@/shared/schemas/export.ts";
import { languageSchema, povSchema, tenseSchema } from "@/shared/schemas/library.ts";
import { labelColorSchema } from "@/shared/schemas/structure.ts";

// Novel templates (ADR-117, LIB-008): an outline template can also carry a novel's setup —
// its scene labels, its own Codex field definitions and its writing and export defaults.
// Never prose, Codex entries, snippets or series data.

export const TEMPLATE_SETUP_LIMITS = { labels: 50, fields: 50 } as const;

export const templateSetupSchema = z.strictObject({
  labels: z
    .array(z.strictObject({ name: z.string().trim().min(1).max(40), color: labelColorSchema }))
    .max(TEMPLATE_SETUP_LIMITS.labels)
    .default([]),
  fields: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(80),
        kind: fieldKindSchema,
        options: z.array(choiceOptionSchema).max(40).default([]),
        appliesTo: z.array(codexTypeSchema).max(6).default([]),
        aiVisible: z.boolean().default(true),
      }),
    )
    .max(TEMPLATE_SETUP_LIMITS.fields)
    .default([]),
  novel: z
    .strictObject({
      language: languageSchema.optional(),
      defaultPov: povSchema.nullable().optional(),
      defaultTense: tenseSchema.nullable().optional(),
      exportDefaults: exportDefaultsPatchSchema.optional(),
    })
    .default({}),
});
export type TemplateSetup = z.infer<typeof templateSetupSchema>;

export interface TemplateSetupSummary {
  labels: number;
  fields: number;
  /** Writing and export defaults are included. */
  settings: boolean;
}
