import { z } from "zod";
import { ANSWER_WORDS_MAX, ANSWER_WORDS_MIN } from "@/shared/ai/answer-length.ts";
import { PROMPT_TYPES, type PromptTypeName } from "@/shared/prompts/catalogue.ts";
import { generationParametersSchema, type GenerationParametersDto } from "@/shared/schemas/ai.ts";
import { personaIdSchema } from "@/shared/schemas/personas.ts";

// Context preview and runs from it (ADR-090…092, CTX-001…012).

export const CONTEXT_MODES = ["scene", "novel_end"] as const;
export type ContextMode = (typeof CONTEXT_MODES)[number];

const text = (max: number) => z.string().max(max).default("");

export const contextRequestSchema = z
  .strictObject({
    task: z.enum(PROMPT_TYPES),
    /** Chat only: up to a scene, or the whole novel (spoilers). Other tasks use "scene". */
    mode: z.enum(CONTEXT_MODES).default("scene"),
    sceneId: z.uuid().nullable().default(null),
    modelId: z.uuid(),
    /** A prompt id or "builtin:…"; null uses the default for the task (PRM-006). */
    promptId: z.string().max(80).nullable().default(null),
    /** A persona to answer as (ADR-121); null keeps the prompt's own voice. */
    personaId: personaIdSchema.nullable().default(null),
    inputs: z
      .record(z.string().max(32), z.union([z.string().max(4000), z.number(), z.boolean()]))
      .default({}),
    request: text(8000),
    beat: text(4000),
    /** Rewrite: the selected text exactly as it appears in the scene. */
    selection: text(20000),
    /** Rewrite: which match of the selection is meant, 0 = the first (ADR-096). */
    occurrence: z.int().min(0).max(100_000).default(0),
    /** Beat: the beat block's id in the saved scene; its instruction and place come from there. */
    beatId: z.string().min(1).max(64).nullable().default(null),
    /** The scene content version the editor saved; another version is refused (409). */
    baseContentVersion: z.int().min(0).nullable().default(null),
    /** Chat: scenes the author chose; their prose is required (never silently dropped). */
    scenes: z.array(z.uuid()).max(50).default([]),
    /** Chat: the thread, the user message being answered again (or null for a new one) and
     * earlier messages the author chose (required). */
    thread: z
      .strictObject({
        id: z.uuid(),
        replyTo: z.uuid().nullable().default(null),
        messages: z.array(z.uuid()).max(100).default([]),
      })
      .nullable()
      .default(null),
    /** Entries and snippets the author chose; they are required (never silently dropped). */
    codex: z.array(z.uuid()).max(100).default([]),
    snippets: z.array(z.uuid()).max(50).default([]),
    /** Research passages the author chose (ADR-125); required, never gathered automatically. */
    research: z.array(z.uuid()).max(30).default([]),
    parameters: generationParametersSchema.default({}),
    /** Chat: about how many words the answer should have; null lets the model decide. */
    answerWords: z.int().min(ANSWER_WORDS_MIN).max(ANSWER_WORDS_MAX).nullable().default(null),
  })
  .refine((r) => r.answerWords === null || r.task === "chat", {
    error: "An answer length is for chats only.",
    path: ["answerWords"],
  })
  .refine((r) => r.task === "chat" || r.sceneId !== null, {
    error: "Choose a scene.",
    path: ["sceneId"],
  })
  .refine((r) => r.mode === "novel_end" || r.sceneId !== null, {
    error: "Choose a scene, or the whole novel.",
    path: ["sceneId"],
  })
  .refine((r) => r.task !== "rewrite" || r.selection.trim().length > 0, {
    error: "Paste the text to rewrite.",
    path: ["selection"],
  })
  .refine((r) => r.task !== "beat" || r.beatId !== null || r.beat.trim().length > 0, {
    error: "Write the beat to expand.",
    path: ["beat"],
  })
  .refine(
    (r) => r.task !== "chat" || (r.thread?.replyTo ?? null) !== null || r.request.trim().length > 0,
    {
      error: "Write a message.",
      path: ["request"],
    },
  );
export type ContextRequest = z.input<typeof contextRequestSchema>;
export type ContextRequestParsed = z.output<typeof contextRequestSchema>;

export const contextRunSchema = z.strictObject({
  context: contextRequestSchema,
  previewHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Must be true when the preview said the text leaves this computer (ADR-092). */
  confirmCloud: z.boolean().default(false),
});

export type ManifestItemType =
  | "instructions"
  | "request"
  | "beat"
  | "selection"
  | "scene_text"
  | "prose"
  | "scene_summary"
  | "codex"
  | "snippet"
  | "outline"
  | "message"
  | "persona"
  | "research";

export type ManifestReason =
  | "prompt"
  | "task"
  | "explicit"
  | "pov"
  | "reference"
  | "detected"
  | "always"
  | "window"
  | "outline"
  | "history";

export type ManifestStatus = "included" | "truncated" | "dropped" | "excluded";

export interface ManifestItem {
  /** Source id (scene, entry, snippet, prompt version) or the task part's name. */
  id: string;
  type: ManifestItemType;
  label: string;
  /** The source's version when it has one. */
  version: number | string | null;
  reason: ManifestReason;
  status: ManifestStatus;
  /** Why something was truncated, dropped or excluded. */
  note: string | null;
  /** Tokens, estimated (characters ÷ 3, rounded up). */
  estimate: number;
}

export interface ContextBudgetDto {
  /** The context the model is asked to use (Ollama receives it as num_ctx). */
  contextToUse: number;
  source: "owner" | "provider" | "assumed";
  reservedOutput: number;
  overhead: number;
  inputBudget: number;
  /** Estimated input tokens of the messages below. */
  estimate: number;
}

export interface ContextIssue {
  /** Blocking issues stop a run; the preview still shows what would be sent. */
  blocking: boolean;
  code:
    | "required_too_large"
    | "selection_not_found"
    | "beat_not_found"
    | "prompt_invalid"
    | "prompt_wrong_type"
    | "prompt_missing_variable"
    | "input_missing"
    | "model_unavailable"
    | "context_assumed"
    | "spoilers"
    | "ambiguous_alias"
    | "dropped_optional"
    | "truncated_prose"
    | "parameters_dropped"
    | "persona_model_unavailable"
    | "persona_model_other";
  message: string;
}

export interface ContextPreviewDto {
  task: PromptTypeName;
  mode: ContextMode;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  manifest: ManifestItem[];
  issues: ContextIssue[];
  budget: ContextBudgetDto;
  prompt: {
    id: string;
    ref: string;
    name: string;
    source: "explicit" | "novel" | "series" | "account" | "built-in";
  };
  /** The persona chosen (ADR-121): it filled the prompt's Writing partner place, or was added
   * at the start when the prompt has none. */
  persona: {
    id: string;
    ref: string;
    name: string;
    placement: "replaced" | "added";
  } | null;
  model: {
    id: string;
    name: string;
    providerName: string;
    location: "local" | "cloud";
    available: boolean;
  };
  parameters: GenerationParametersDto;
  /** True when there is nothing blocking: a run may start with this hash. */
  ready: boolean;
  previewHash: string;
}
