import { z } from "zod";
import { PROMPT_TYPES, type PromptTypeName } from "@/shared/prompts/catalogue.ts";
import { TEMPLATE_MAX_CHARS, type TemplateIssue } from "@/shared/prompts/template.ts";
import { generationParametersSchema } from "@/shared/schemas/ai.ts";

// Prompt library contracts (ADR-087…089, ADR-093).

export const PROMPT_KINDS = ["prompt", "component", "persona"] as const;
export type PromptKindName = (typeof PROMPT_KINDS)[number];
export const PROMPT_KIND_LABEL: Record<PromptKindName, string> = {
  prompt: "Prompt",
  component: "Component",
  persona: "Persona",
};

export const promptTypeSchema = z.enum(PROMPT_TYPES);

export const INPUT_KINDS = ["text", "longtext", "choice", "number", "boolean"] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

export const promptInputSchema = z
  .strictObject({
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,31}$/, { error: "Use lower-case letters, digits and _." }),
    label: z.string().trim().min(1).max(80),
    kind: z.enum(INPUT_KINDS),
    required: z.boolean().default(false),
    default: z
      .union([z.string().max(2000), z.number(), z.boolean()])
      .nullable()
      .default(null),
    options: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  })
  .refine((input) => input.kind !== "choice" || input.options.length > 0, {
    error: "A choice needs at least one option.",
  });
export type PromptInput = z.infer<typeof promptInputSchema>;

const inputsSchema = z
  .array(promptInputSchema)
  .max(20)
  .refine((list) => new Set(list.map((input) => input.key)).size === list.length, {
    error: "Two inputs have the same key.",
  });

const template = z.string().max(TEMPLATE_MAX_CHARS);

export const promptScopeSchema = z.discriminatedUnion("level", [
  z.strictObject({ level: z.literal("account") }),
  z.strictObject({ level: z.literal("series"), seriesId: z.uuid() }),
  z.strictObject({ level: z.literal("novel"), novelId: z.uuid() }),
]);
export type PromptScope = z.infer<typeof promptScopeSchema>;

const versionBody = {
  systemTemplate: template.default(""),
  userTemplate: template.default(""),
  inputs: inputsSchema.default([]),
  modelDefaults: generationParametersSchema.default({}),
};

export const promptCreateSchema = z
  .strictObject({
    kind: z.enum(PROMPT_KINDS),
    type: promptTypeSchema.nullable().default(null),
    scope: promptScopeSchema.default({ level: "account" }),
    name: z.string().trim().min(1).max(120),
    description: z.string().max(1000).default(""),
    category: z.string().trim().max(60).default(""),
    slug: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, { error: "Use lower-case letters, digits and hyphens." })
      .nullable()
      .default(null),
    ...versionBody,
  })
  .refine((p) => (p.kind === "prompt") === (p.type !== null), {
    error: "A prompt needs a type; components and personas have none.",
  })
  .refine((p) => p.kind === "prompt" || p.slug !== null, {
    error: "Components and personas need a short name to include them by.",
  });
export type PromptCreate = z.input<typeof promptCreateSchema>;

/** Saving text makes a new version; name, description and category change in place. */
export const promptUpdateSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
  category: z.string().trim().max(60).optional(),
  body: z.strictObject(versionBody).optional(),
  /** Make an older version current again (as a new version with its text). */
  restoreVersionId: z.uuid().optional(),
});
export type PromptUpdate = z.input<typeof promptUpdateSchema>;

export const promptCloneSchema = z.strictObject({
  scope: promptScopeSchema.default({ level: "account" }),
  name: z.string().trim().min(1).max(120).optional(),
});

export const promptDefaultSchema = z.strictObject({
  scope: promptScopeSchema,
  type: promptTypeSchema,
  /** A prompt id, "builtin:<name>", or null to remove the default at this scope. */
  promptId: z.string().max(80).nullable(),
});

export interface PromptVersionDto {
  id: string;
  number: number;
  systemTemplate: string;
  userTemplate: string;
  inputs: PromptInput[];
  modelDefaults: z.infer<typeof generationParametersSchema>;
  createdAt: string;
}

export interface PromptDto {
  /** A UUID, or "builtin:<name>" for a starter prompt. */
  id: string;
  builtIn: boolean;
  kind: PromptKindName;
  type: PromptTypeName | null;
  scope: PromptScope;
  scopeLabel: string;
  name: string;
  description: string;
  category: string;
  slug: string | null;
  clonedFrom: string | null;
  version: number;
  current: PromptVersionDto;
  /** Problems found when the current text is checked (empty when fine). */
  issues: TemplateIssue[];
  archived: boolean;
}

export interface PromptHistoryDto {
  versions: PromptVersionDto[];
}

export interface PromptDefaultDto {
  type: PromptTypeName;
  scope: PromptScope;
  promptId: string;
}

/** The prompt that applies for a type at a novel, and why (PRM-006). */
export interface EffectivePromptDto {
  type: PromptTypeName;
  promptId: string;
  source: "explicit" | "novel" | "series" | "account" | "built-in";
}

/** One prompt with the components it includes, as a portable JSON file (PRM-008). */
export const PROMPT_EXPORT_FORMAT = "poiesis-prompt";
export const promptExportSchema = z.strictObject({
  format: z.literal(PROMPT_EXPORT_FORMAT),
  formatVersion: z.literal(1),
  prompt: z.strictObject({
    kind: z.enum(PROMPT_KINDS),
    type: promptTypeSchema.nullable(),
    name: z.string().trim().min(1).max(120),
    description: z.string().max(1000),
    category: z.string().max(60),
    slug: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
      .nullable(),
    ...versionBody,
  }),
  components: z
    .array(
      z.strictObject({
        kind: z.enum(["component", "persona"]),
        name: z.string().trim().min(1).max(120),
        slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
        userTemplate: template,
      }),
    )
    .max(20)
    .default([]),
});
export type PromptExport = z.infer<typeof promptExportSchema>;

export const promptImportSchema = z.strictObject({
  scope: promptScopeSchema.default({ level: "account" }),
  file: promptExportSchema,
});
