import { z } from "zod";

// Project-data export choices (IO-008, ADR-110).

export const PROJECT_DATA_PARTS = ["codex", "snippets", "chats", "metadata"] as const;
export type ProjectDataPart = (typeof PROJECT_DATA_PARTS)[number];

export const PROJECT_DATA_LABEL: Record<ProjectDataPart, string> = {
  codex: "Codex (Markdown and JSON)",
  snippets: "Musings (Markdown)",
  chats: "Your Workshop chats (Markdown)",
  metadata: "Novel details and counts (JSON)",
};

export const projectDataQuerySchema = z.strictObject({
  /** Comma-separated parts, e.g. "codex,snippets". */
  parts: z
    .string()
    .max(100)
    .transform((value) =>
      value
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(PROJECT_DATA_PARTS)).min(1, "Choose at least one thing to export.")),
});
export type ProjectDataQuery = z.infer<typeof projectDataQuerySchema>;
