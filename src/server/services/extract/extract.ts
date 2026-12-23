import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  lockCodex,
  novelContext,
  ownerFor,
  visibleFrom,
  type NovelContext,
} from "@/server/services/codex/common.ts";
import { insertEntry } from "@/server/services/codex/entries.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import { createFromOutline } from "@/server/services/structure/templates.ts";
import { normalizeTerm } from "@/shared/codex/mentions.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import { CODEX_TYPE_LABEL } from "@/shared/schemas/codex.ts";
import type {
  ExtractCommitDto,
  ExtractItemDto,
  ExtractMatchDto,
  ExtractPreviewDto,
  ExtractPreviewInput,
  ExtractSource,
  extractCommitSchema,
} from "@/shared/schemas/extract.ts";
import {
  ENTRY_BATCH_MAX,
  ENTRY_DESCRIPTION_MAX,
  ENTRY_NAME_MAX,
  ENTRY_TEXT_MAX,
  parseEntries,
  type ParsedEntry,
} from "@/shared/text/entry-parser.ts";
import { OUTLINE_TEXT_MAX, parseOutline } from "@/shared/text/outline-parser.ts";
import type { z } from "zod";

// Extraction without AI (EXT-001, EXT-003, EXT-004, ADR-100). The text is read from its source
// on the server, parsed by the same deterministic parsers the browser shows, staged for the
// author, and committed in one transaction after the existing content. Nothing is replaced.

type CommitInput = z.output<typeof extractCommitSchema>;

interface SourceText {
  text: string;
  label: string;
}

/** Note-schema JSON as Markdown-like text, so headings and lists survive for the parsers. */
export function noteToText(doc: unknown): string {
  const blocks: string[] = [];
  const inline = (node: unknown): string => {
    if (typeof node !== "object" || node === null) return "";
    const n = node as { type?: string; text?: string; content?: unknown[] };
    if (n.type === "text") return n.text ?? "";
    if (n.type === "hardBreak") return "\n";
    return (n.content ?? []).map(inline).join("");
  };
  const walk = (node: unknown, prefix = "") => {
    if (typeof node !== "object" || node === null) return;
    const n = node as { type?: string; attrs?: { level?: number }; content?: unknown[] };
    switch (n.type) {
      case "heading":
        blocks.push(`${"#".repeat(Math.min(6, n.attrs?.level ?? 2))} ${inline(n)}`);
        return;
      case "paragraph":
        blocks.push(prefix + inline(n));
        return;
      case "bulletList":
      case "orderedList":
        (n.content ?? []).forEach((item, index) => {
          const mark = n.type === "orderedList" ? `${String(index + 1)}. ` : "- ";
          const content = (item as { content?: unknown[] }).content ?? [];
          content.forEach((child, i) => {
            walk(child, i === 0 ? prefix + mark : prefix + "  ");
          });
        });
        return;
      default:
        for (const child of n.content ?? []) walk(child, prefix);
    }
  };
  walk(doc);
  return blocks.join("\n");
}

async function sourceText(
  client: Db | Tx,
  actor: Actor,
  novel: NovelContext,
  source: ExtractSource,
  text: string | undefined,
): Promise<SourceText> {
  if (source.kind === "pasted") return { text: text ?? "", label: "Pasted text" };
  if (source.kind === "snippet") {
    const row = await client.snippet.findFirst({
      where: { id: source.id, deletedAt: null, ...visibleFrom(novel) },
      select: { title: true, doc: true },
    });
    if (!row) throw notFound();
    return { text: text ?? noteToText(row.doc), label: `Musing “${row.title}”` };
  }
  // A chat answer: only the actor's own conversations in this novel.
  const message = await client.chatMessage.findUnique({
    where: { id: source.id },
    select: {
      role: true,
      thread: { select: { novelId: true, userId: true, title: true } },
      run: { select: { output: true } },
    },
  });
  if (
    !message ||
    message.thread.novelId !== novel.id ||
    message.thread.userId !== actor.userId ||
    message.role !== "assistant"
  ) {
    throw notFound();
  }
  const output = message.run?.output ?? "";
  if (!output.trim() && text === undefined) {
    throw conflict("This answer has no text to extract from.", "run_empty");
  }
  return {
    text: text ?? output,
    label: `Chat answer in “${message.thread.title || "New conversation"}”`,
  };
}

function itemKeys(item: { name: string; aliases: string[] }): string[] {
  return [item.name, ...item.aliases].map((v) => normalizeTerm(v)).filter(Boolean);
}

/** Visible entries keyed by normalised name and alias (archived ones count; deleted do not). */
async function existingIndex(
  client: Db | Tx,
  novel: NovelContext,
): Promise<Map<string, ExtractMatchDto>> {
  const rows = await client.codexEntry.findMany({
    where: { deletedAt: null, ...visibleFrom(novel) },
    select: {
      id: true,
      name: true,
      type: true,
      aliases: { where: { isExclusion: false }, select: { normalized: true } },
    },
  });
  const index = new Map<string, ExtractMatchDto>();
  for (const row of rows) {
    const match = { id: row.id, name: row.name, type: row.type };
    index.set(normalizeTerm(row.name), match);
    for (const alias of row.aliases)
      if (!index.has(alias.normalized)) index.set(alias.normalized, match);
  }
  return index;
}

function problemsOf(item: ParsedEntry): string[] {
  const problems: string[] = [];
  if (!item.name) problems.push("Give it a name.");
  if (item.name.length > ENTRY_NAME_MAX)
    problems.push(`Keep the name under ${String(ENTRY_NAME_MAX)} characters.`);
  if (item.type === null) {
    problems.push(
      item.typeWritten
        ? `Choose a type: “${item.typeWritten}” is not one of ${Object.values(CODEX_TYPE_LABEL).join(", ")}.`
        : "Choose a type.",
    );
  }
  if (item.description.length > ENTRY_DESCRIPTION_MAX)
    problems.push(`Keep the description under ${String(ENTRY_DESCRIPTION_MAX)} characters.`);
  if (item.aliases.length > 50) problems.push("Up to 50 other names.");
  return problems;
}

export async function previewExtraction(
  client: Db,
  actor: Actor,
  novelId: string,
  input: ExtractPreviewInput,
): Promise<ExtractPreviewDto> {
  const novel = await novelContext(client, actor, novelId, "library.write");
  const { text, label } = await sourceText(client, actor, novel, input.source, input.text);
  if (!text.trim()) {
    throw new ApiError("invalid_request", "Paste some text first.", {
      details: { issues: [{ path: "text", message: "Paste some text first." }] },
    });
  }
  if (input.kind === "outline") {
    const outline = parseOutline(text.slice(0, OUTLINE_TEXT_MAX));
    return { kind: "outline", text, sourceLabel: label, items: [], outline };
  }
  const parsed = parseEntries(text.slice(0, ENTRY_TEXT_MAX)).slice(0, ENTRY_BATCH_MAX);
  const existing = await existingIndex(client, novel);
  const seen = new Map<string, number>();
  const items: ExtractItemDto[] = parsed.map((item, index) => {
    const keys = itemKeys(item);
    const duplicateOf = keys.map((k) => seen.get(k)).find((v) => v !== undefined) ?? null;
    for (const k of keys) if (!seen.has(k)) seen.set(k, index);
    const match = keys.map((k) => existing.get(k)).find((v) => v !== undefined) ?? null;
    return { ...item, problems: problemsOf(item), duplicateOf, existing: match };
  });
  return { kind: "entries", text, sourceLabel: label, items, outline: null };
}

function descriptionDoc(text: string): DocJson {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 0) return { type: "doc", content: [{ type: "paragraph" }] };
  return {
    type: "doc",
    content: paragraphs.map((p) => ({ type: "paragraph", content: [{ type: "text", text: p }] })),
  };
}

function sourceAudit(source: ExtractSource): Record<string, string> {
  return source.kind === "pasted"
    ? { sourceKind: "pasted" }
    : { sourceKind: source.kind, sourceId: source.id };
}

export async function commitExtraction(
  client: Db,
  actor: Actor,
  novelId: string,
  input: CommitInput,
  context: ServiceContext = {},
): Promise<ExtractCommitDto> {
  if (input.kind === "outline") {
    const novel = await novelContext(client, actor, novelId, "library.write");
    // Provenance: the source must exist and be the actor's to read.
    const original = await sourceText(client, actor, novel, input.source, undefined);
    const counts = parseOutline(input.text).counts;
    await createFromOutline(client, actor, novelId, input.text, context, {
      ...sourceAudit(input.source),
      edited: String(input.source.kind !== "pasted" && original.text !== input.text),
    });
    return {
      kind: "outline",
      created: counts.acts + counts.chapters + counts.scenes,
      entryIds: [],
    };
  }

  // Duplicates within the batch are refused (the preview marks them).
  const issues: { path: string; message: string }[] = [];
  const seen = new Map<string, number>();
  input.items.forEach((item, index) => {
    for (const key of itemKeys(item)) {
      const first = seen.get(key);
      if (first !== undefined && first !== index) {
        issues.push({
          path: `items.${String(index)}.name`,
          message: `Same name as item ${String(first + 1)}.`,
        });
        break;
      }
      seen.set(key, index);
    }
  });
  if (issues.length > 0) {
    throw new ApiError("invalid_request", "Two items have the same name.", { details: { issues } });
  }

  return client.$transaction(async (tx) => {
    const novel = await novelContext(tx, actor, novelId, "library.write");
    await sourceText(tx, actor, novel, input.source, undefined);
    const owner = ownerFor(novel, input.scope);
    await lockCodex(tx, owner);
    // Checked under the Codex lock, so a concurrent create cannot slip in a duplicate.
    const existing = await existingIndex(tx, novel);
    const clashes = input.items.flatMap((item, index) => {
      const match = itemKeys(item)
        .map((k) => existing.get(k))
        .find((v) => v !== undefined);
      return match
        ? [
            {
              path: `items.${String(index)}.name`,
              message: `“${match.name}” is already in the Codex.`,
            },
          ]
        : [];
    });
    if (clashes.length > 0) {
      throw conflict("Some entries are already in the Codex.", "entry_exists", { issues: clashes });
    }
    const entryIds: string[] = [];
    for (const item of input.items) {
      entryIds.push(
        await insertEntry(
          tx,
          actor,
          novel,
          owner,
          { type: item.type, name: item.name, aliases: item.aliases },
          descriptionDoc(item.description),
          context,
        ),
      );
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "extract.commit",
      objectType: "novel",
      objectId: novel.id,
      requestId: context.requestId,
      metadata: { kind: "entries", created: entryIds.length, ...sourceAudit(input.source) },
    });
    return { kind: "entries", created: entryIds.length, entryIds };
  });
}
