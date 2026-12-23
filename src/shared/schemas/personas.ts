import { z } from "zod";

// Personas chosen per AI action, each with an optional preferred model (ADR-121, PRM-015/016).

/** "builtin:<slug>" or a persona prompt's id. */
export const personaIdSchema = z
  .string()
  .max(80)
  .refine((value) => /^builtin:[a-z0-9-]+$/.test(value) || z.uuid().safeParse(value).success, {
    error: "Choose a persona.",
  });

export const personaModelUpdateSchema = z.strictObject({
  personaId: personaIdSchema,
  /** null clears the preference. */
  modelId: z.uuid().nullable(),
  /** The preference's version as shown; 0 when there was none. */
  expectedVersion: z.int().min(0),
});
export type PersonaModelUpdate = z.infer<typeof personaModelUpdateSchema>;

export interface PersonaModelDto {
  id: string;
  name: string;
  connectionName: string;
  /** Usable now; when not, `reason` says why (the run keeps the current model). */
  usable: boolean;
  reason: string | null;
}

export interface PersonaDto {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  /** "Built in", "All novels", a series or a novel title. */
  scopeLabel: string;
  /** The prompts' own voice (Writing partner) when nothing is chosen. */
  isDefaultVoice: boolean;
  /** The persona's instructions, as sent. */
  text: string;
  model: PersonaModelDto | null;
  /** The persona prompt's version, for edits in the prompt library (null for built-ins). */
  promptVersion: number | null;
  /** The short name it is included by ({{> slug}}). */
  slug: string;
  /** The model preference's version; 0 when there is none. */
  preferenceVersion: number;
}
