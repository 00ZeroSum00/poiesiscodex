import { z } from "zod";
import { codexTypeSchema, type CodexType } from "@/shared/schemas/codex.ts";
import type { OutlineParse } from "@/shared/text/outline-parser.ts";
import {
  ENTRY_BATCH_MAX,
  ENTRY_DESCRIPTION_MAX,
  ENTRY_NAME_MAX,
  ENTRY_TEXT_MAX,
} from "@/shared/text/entry-parser.ts";
import { OUTLINE_TEXT_MAX } from "@/shared/text/outline-parser.ts";

// Extraction without AI (EXT-001, EXT-003, EXT-004, ADR-100).

/** Where the text came from. A chat answer or snippet is read on the server (provenance). */
export const extractSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("chat_message"), id: z.uuid() }),
  z.strictObject({ kind: z.literal("snippet"), id: z.uuid() }),
  z.strictObject({ kind: z.literal("pasted") }),
]);
export type ExtractSource = z.infer<typeof extractSourceSchema>;

export const extractPreviewSchema = z.strictObject({
  kind: z.enum(["entries", "outline"]),
  source: extractSourceSchema,
  /** Required for pasted text; for other sources, the author's edited copy (optional). */
  text: z.string().max(Math.max(ENTRY_TEXT_MAX, OUTLINE_TEXT_MAX)).optional(),
});
export type ExtractPreviewInput = z.infer<typeof extractPreviewSchema>;

export const extractEntrySchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, "Give it a name.")
    .max(ENTRY_NAME_MAX, `Keep the name under ${String(ENTRY_NAME_MAX)} characters.`),
  type: codexTypeSchema,
  aliases: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  description: z
    .string()
    .trim()
    .max(
      ENTRY_DESCRIPTION_MAX,
      `Keep the description under ${String(ENTRY_DESCRIPTION_MAX)} characters.`,
    )
    .default(""),
});

export const extractCommitSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("entries"),
    source: extractSourceSchema,
    scope: z.enum(["novel", "series"]).default("novel"),
    items: z.array(extractEntrySchema).min(1, "Choose at least one entry.").max(ENTRY_BATCH_MAX),
  }),
  z.strictObject({
    kind: z.literal("outline"),
    source: extractSourceSchema,
    text: z.string().min(1).max(OUTLINE_TEXT_MAX),
  }),
]);
export type ExtractCommitInput = z.input<typeof extractCommitSchema>;

export interface ExtractMatchDto {
  id: string;
  name: string;
  type: CodexType;
}

export interface ExtractItemDto {
  name: string;
  type: CodexType | null;
  typeWritten: string | null;
  aliases: string[];
  description: string;
  /** Why it cannot be added as it is (the author can fix it in the preview). */
  problems: string[];
  /** Index of an earlier item with the same name or alias in this text. */
  duplicateOf: number | null;
  /** An entry with this name or alias already visible from the novel. */
  existing: ExtractMatchDto | null;
}

export interface ExtractPreviewDto {
  kind: "entries" | "outline";
  /** The text that was read (the source's text unless the author edited it). */
  text: string;
  sourceLabel: string;
  items: ExtractItemDto[];
  outline: OutlineParse | null;
}

export interface ExtractCommitDto {
  kind: "entries" | "outline";
  created: number;
  entryIds: string[];
}
