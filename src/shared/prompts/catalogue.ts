// What each prompt type can use (ADR-088). The context engine fills these; a template may
// use only the names listed for its type, plus its own declared inputs (`input.<key>`).

export const PROMPT_TYPES = ["beat", "summary", "rewrite", "chat"] as const;
export type PromptTypeName = (typeof PROMPT_TYPES)[number];

export const PROMPT_TYPE_LABEL: Record<PromptTypeName, string> = {
  beat: "Scene beat completion",
  summary: "Scene summary",
  rewrite: "Text replacement",
  chat: "Workshop chat",
};

export const PROMPT_TYPE_HELP: Record<PromptTypeName, string> = {
  beat: "Writes prose for a scene beat, continuing from the text before it.",
  summary: "Summarises a scene from its prose.",
  rewrite: "Rewrites selected text: expand, shorten, rephrase or follow your instruction.",
  chat: "Answers questions about your story using the material you choose.",
};

export interface VariableInfo {
  name: string;
  label: string;
  /** Story data, inserted as delimited blocks (never instructions). */
  data: boolean;
}

const COMMON: VariableInfo[] = [
  { name: "novel.title", label: "Novel title", data: false },
  { name: "novel.pov", label: "Narrative point of view (e.g. third person limited)", data: false },
  { name: "novel.tense", label: "Narrative tense", data: false },
  { name: "codex", label: "Codex entries in context (as they stand at this point)", data: true },
  { name: "musings", label: "Musings in context", data: true },
  { name: "research", label: "Research passages you chose", data: true },
  { name: "outline", label: "Outline so far (titles and summaries)", data: true },
  { name: "request", label: "Your instruction for this run", data: false },
];

const SCENE: VariableInfo[] = [
  { name: "scene.title", label: "Scene title", data: false },
  { name: "scene.summary", label: "Scene summary", data: true },
  { name: "scene.pov", label: "Scene point-of-view character", data: false },
];

export const VARIABLES: Record<PromptTypeName, VariableInfo[]> = {
  beat: [
    ...COMMON,
    ...SCENE,
    { name: "beat", label: "The beat's instruction", data: false },
    { name: "prose.before", label: "Prose before the beat", data: true },
  ],
  summary: [...COMMON, ...SCENE, { name: "scene.text", label: "The scene's prose", data: true }],
  rewrite: [
    ...COMMON,
    ...SCENE,
    { name: "selection", label: "The selected text", data: true },
    { name: "prose.before", label: "Prose before the selection", data: true },
    { name: "prose.after", label: "Prose after the selection", data: true },
  ],
  chat: [
    ...COMMON,
    ...SCENE,
    { name: "prose.before", label: "Prose up to the chosen point", data: true },
    { name: "scenes", label: "Scenes you chose for this message", data: true },
  ],
};

export function variableNames(type: PromptTypeName): Set<string> {
  return new Set(VARIABLES[type].map((variable) => variable.name));
}

/** Components and personas may be included by any type, so they may use any name. */
export const ALL_VARIABLE_NAMES: ReadonlySet<string> = new Set(
  PROMPT_TYPES.flatMap((type) => VARIABLES[type].map((variable) => variable.name)),
);

/** Variables to list for a prompt type, or for components and personas (every variable). */
export function variableInfo(type: PromptTypeName | null): VariableInfo[] {
  if (type) return VARIABLES[type];
  const seen = new Map<string, VariableInfo>();
  for (const list of Object.values(VARIABLES))
    for (const v of list) if (!seen.has(v.name)) seen.set(v.name, v);
  return [...seen.values()];
}
