import "server-only";
import { createHash } from "node:crypto";
import { createZip } from "@/server/archive/zip.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { notFound } from "@/server/http/errors.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { exportFileName } from "@/server/services/manuscript/export.ts";
import { docToMarkdown, escapeMarkdown } from "@/shared/editor/markdown.ts";
import { readExportDefaults } from "@/shared/schemas/export.ts";
import {
  CODEX_TYPE_PLURAL,
  CODEX_VISIBILITY_LABEL,
  PROGRESSION_OPERATION_LABEL,
  SNIPPET_VISIBILITY_LABEL,
} from "@/shared/schemas/codex.ts";
import type { ProjectDataPart, ProjectDataQuery } from "@/shared/schemas/project-data.ts";
import { proseText } from "@/shared/text/word-count.ts";

// Project-data exports (IO-008, IO-011, ADR-110): the novel's Codex (Markdown and JSON), its
// snippets (Markdown), the author's own Workshop chats (Markdown) and its metadata (JSON).
// One part downloads as one file; several come as one ZIP with a manifest. Everything is
// read with an explicit allow-list of columns, so credentials, sessions, AI settings, other
// people's chats and other novels' data can never be included.

export const PROJECT_DATA_FORMAT = "poiesis-project-data";
export const PROJECT_DATA_VERSION = 1;

interface ExportFile {
  name: string;
  contentType: string;
  body: string;
}

const MD = "text/markdown; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";

const date = (value: Date) => value.toISOString().slice(0, 10);
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function isDoc(value: unknown): value is { type: "doc" } {
  return (
    typeof value === "object" && value !== null && (value as { type?: unknown }).type === "doc"
  );
}

interface NovelScope {
  id: string;
  workspaceId: string;
  title: string;
  seriesId: string | null;
}

async function novelScope(client: Db, actor: Actor, novelId: string): Promise<NovelScope> {
  const novel = await client.novel.findUnique({
    where: { id: novelId },
    select: {
      id: true,
      workspaceId: true,
      title: true,
      deletedAt: true,
      series: { select: { id: true, deletedAt: true } },
    },
  });
  if (!novel || novel.deletedAt) throw notFound();
  assertCan(actor, "library.read", { type: "novel", id: novel.id, workspaceId: novel.workspaceId });
  return {
    id: novel.id,
    workspaceId: novel.workspaceId,
    title: novel.title,
    seriesId: novel.series && !novel.series.deletedAt ? novel.series.id : null,
  };
}

/** The entries, fields and snippets a novel uses: its own and its series'. */
function ownerWhere(scope: NovelScope) {
  return {
    workspaceId: scope.workspaceId,
    OR: [{ novelId: scope.id }, ...(scope.seriesId ? [{ seriesId: scope.seriesId }] : [])],
  };
}

async function codexFiles(
  client: Db,
  scope: NovelScope,
): Promise<{ files: ExportFile[]; count: number }> {
  const where = ownerWhere(scope);
  const [entries, fields] = await Promise.all([
    client.codexEntry.findMany({
      where: { ...where, deletedAt: null },
      orderBy: [{ type: "asc" }, { name: "asc" }],
      select: {
        id: true,
        novelId: true,
        type: true,
        category: true,
        name: true,
        description: true,
        research: true,
        links: true,
        color: true,
        aiVisibility: true,
        archivedAt: true,
        createdAt: true,
        updatedAt: true,
        aliases: { select: { value: true }, orderBy: { value: "asc" } },
        tags: { select: { tag: { select: { name: true } } } },
        fieldValues: { select: { fieldId: true, value: true } },
        outgoing: { select: { targetId: true, kind: true, directional: true, notes: true } },
        progressions: {
          where: { archivedAt: null },
          orderBy: [{ anchorSceneId: "asc" }, { sequence: "asc" }],
          select: {
            anchorSceneId: true,
            operation: true,
            fieldId: true,
            value: true,
            note: true,
            sequence: true,
          },
        },
      },
    }),
    client.codexFieldDefinition.findMany({
      where,
      orderBy: { rank: "asc" },
      select: {
        id: true,
        label: true,
        kind: true,
        options: true,
        appliesTo: true,
        archivedAt: true,
      },
    }),
  ]);
  const names = new Map(entries.map((entry) => [entry.id, entry.name]));
  const fieldMap = new Map(fields.map((field) => [field.id, field]));
  // Progression anchors are named by their scene, from this novel only.
  const anchorIds = [
    ...new Set(entries.flatMap((e) => e.progressions.map((p) => p.anchorSceneId))),
  ];
  const anchors = new Map(
    (
      await client.scene.findMany({
        where: { id: { in: anchorIds }, novelId: scope.id },
        select: { id: true, title: true },
      })
    ).map((scene) => [scene.id, scene.title || "Untitled scene"]),
  );

  const valueText = (fieldId: string | null, value: unknown): string => {
    const field = fieldId ? fieldMap.get(fieldId) : undefined;
    if (isDoc(value)) return proseText(value, { purpose: "words" }).replace(/\s+/g, " ").trim();
    if (typeof value === "string") {
      if (field?.kind === "choice") {
        const options = Array.isArray(field.options)
          ? (field.options as { id?: string; label?: string }[])
          : [];
        return options.find((option) => option.id === value)?.label ?? value;
      }
      if (field?.kind === "entry_ref") return names.get(value) ?? "(an entry not in this export)";
      return value;
    }
    return value === null || value === undefined ? "" : JSON.stringify(value);
  };

  const md: string[] = [`# Codex — ${escapeMarkdown(scope.title)}`, ""];
  let currentType = "";
  for (const entry of entries) {
    if (entry.type !== currentType) {
      currentType = entry.type;
      md.push(`## ${CODEX_TYPE_PLURAL[entry.type]}`, "");
    }
    md.push(`### ${escapeMarkdown(entry.name)}${entry.archivedAt ? " (archived)" : ""}`, "");
    const facts: string[] = [];
    if (entry.category) facts.push(`- Category: ${escapeMarkdown(entry.category)}`);
    if (entry.aliases.length > 0)
      facts.push(`- Also called: ${entry.aliases.map((a) => escapeMarkdown(a.value)).join(", ")}`);
    if (entry.tags.length > 0)
      facts.push(`- Tags: ${entry.tags.map((t) => escapeMarkdown(t.tag.name)).join(", ")}`);
    facts.push(`- Given to AI: ${CODEX_VISIBILITY_LABEL[entry.aiVisibility]}`);
    for (const value of entry.fieldValues) {
      const field = fieldMap.get(value.fieldId);
      const text = valueText(value.fieldId, value.value);
      if (field && text) facts.push(`- ${escapeMarkdown(field.label)}: ${escapeMarkdown(text)}`);
    }
    md.push(...facts, "");
    const description = docToMarkdown(entry.description);
    if (description) md.push(description, "");
    const research = docToMarkdown(entry.research);
    if (research) md.push("#### Research", "", research, "");
    const links = Array.isArray(entry.links)
      ? (entry.links as { label?: string; url?: string }[])
      : [];
    if (links.length > 0) {
      md.push(
        "#### Links",
        "",
        ...links.map(
          (link) => `- [${escapeMarkdown(link.label || link.url || "")}](${link.url ?? ""})`,
        ),
        "",
      );
    }
    const relations = entry.outgoing.filter((relation) => names.has(relation.targetId));
    if (relations.length > 0) {
      md.push(
        "#### Relations",
        "",
        ...relations.map(
          (relation) =>
            `- ${relation.kind ? `${escapeMarkdown(relation.kind)}: ` : ""}${escapeMarkdown(names.get(relation.targetId) ?? "")}${relation.directional ? "" : " (both ways)"}${relation.notes ? ` — ${escapeMarkdown(relation.notes)}` : ""}`,
        ),
        "",
      );
    }
    const progressions = entry.progressions.filter((p) => anchors.has(p.anchorSceneId));
    if (progressions.length > 0) {
      md.push(
        "#### Changes during the story",
        "",
        ...progressions.map((p) => {
          const field = p.fieldId ? fieldMap.get(p.fieldId)?.label : undefined;
          const value = valueText(p.fieldId, p.value);
          return `- From “${escapeMarkdown(anchors.get(p.anchorSceneId) ?? "")}”: ${PROGRESSION_OPERATION_LABEL[p.operation]}${field ? ` (${escapeMarkdown(field)})` : ""}${value ? ` — ${escapeMarkdown(value)}` : ""}${p.note ? ` (${escapeMarkdown(p.note)})` : ""}`;
        }),
        "",
      );
    }
  }
  if (entries.length === 0) md.push("This novel has no Codex entries.", "");

  const data = {
    format: `${PROJECT_DATA_FORMAT}.codex`,
    version: PROJECT_DATA_VERSION,
    novel: { id: scope.id, title: scope.title },
    fields: fields.map((field) => ({
      id: field.id,
      label: field.label,
      kind: field.kind,
      options: field.options,
      appliesTo: field.appliesTo,
      archived: field.archivedAt !== null,
    })),
    entries: entries.map((entry) => ({
      id: entry.id,
      scope: entry.novelId ? "novel" : "series",
      type: entry.type,
      category: entry.category,
      name: entry.name,
      aliases: entry.aliases.map((a) => a.value),
      tags: entry.tags.map((t) => t.tag.name),
      color: entry.color,
      aiVisibility: entry.aiVisibility,
      archived: entry.archivedAt !== null,
      description: entry.description,
      research: entry.research,
      links: entry.links,
      fields: entry.fieldValues.filter((v) => fieldMap.has(v.fieldId)),
      relations: entry.outgoing.filter((relation) => names.has(relation.targetId)),
      progressions: entry.progressions.filter((p) => anchors.has(p.anchorSceneId)),
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
    })),
  };
  return {
    files: [
      { name: "codex.md", contentType: MD, body: `${md.join("\n").trimEnd()}\n` },
      { name: "codex.json", contentType: JSON_TYPE, body: json(data) },
    ],
    count: entries.length,
  };
}

async function snippetsFile(
  client: Db,
  scope: NovelScope,
): Promise<{ file: ExportFile; count: number }> {
  const snippets = await client.snippet.findMany({
    where: { ...ownerWhere(scope), deletedAt: null },
    orderBy: [{ pinned: "desc" }, { title: "asc" }],
    select: {
      title: true,
      doc: true,
      category: true,
      starred: true,
      pinned: true,
      aiVisibility: true,
      archivedAt: true,
      updatedAt: true,
      novelId: true,
    },
  });
  const md: string[] = [`# Musings — ${escapeMarkdown(scope.title)}`, ""];
  for (const snippet of snippets) {
    md.push(
      `## ${escapeMarkdown(snippet.title || "Untitled musing")}${snippet.archivedAt ? " (archived)" : ""}`,
      "",
    );
    const facts = [
      snippet.category ? `Category: ${escapeMarkdown(snippet.category)}` : "",
      snippet.novelId ? "" : "From the series",
      snippet.pinned ? "Pinned" : "",
      snippet.starred ? "Starred" : "",
      `Given to AI: ${SNIPPET_VISIBILITY_LABEL[snippet.aiVisibility]}`,
      `Updated ${date(snippet.updatedAt)}`,
    ].filter(Boolean);
    md.push(`*${facts.join(" · ")}*`, "");
    const body = docToMarkdown(snippet.doc);
    if (body) md.push(body, "");
  }
  if (snippets.length === 0) md.push("This novel has no musings.", "");
  return {
    file: { name: "musings.md", contentType: MD, body: `${md.join("\n").trimEnd()}\n` },
    count: snippets.length,
  };
}

/** Only the actor's own conversations: chats are private to their author (ADR-095). */
async function chatsFile(
  client: Db,
  actor: Actor,
  scope: NovelScope,
): Promise<{ file: ExportFile; count: number }> {
  const threads = await client.chatThread.findMany({
    where: { novelId: scope.id, userId: actor.userId, workspaceId: scope.workspaceId },
    orderBy: { createdAt: "asc" },
    select: {
      title: true,
      archivedAt: true,
      createdAt: true,
      messages: {
        orderBy: { seq: "asc" },
        select: {
          role: true,
          content: true,
          selected: true,
          createdAt: true,
          run: { select: { output: true, modelName: true } },
        },
      },
    },
  });
  const md: string[] = [`# Workshop chats — ${escapeMarkdown(scope.title)}`, ""];
  for (const thread of threads) {
    md.push(
      `## ${escapeMarkdown(thread.title || "Untitled chat")} (${date(thread.createdAt)})${thread.archivedAt ? " (archived)" : ""}`,
      "",
    );
    // As in a single chat's export (WSH-006): the author's messages and the chosen answers.
    for (const message of thread.messages) {
      const text =
        message.role === "user"
          ? message.content
          : message.selected
            ? (message.run?.output.trim() ?? "")
            : "";
      if (!text) continue;
      const who = message.role === "user" ? "You" : `Answer (${message.run?.modelName ?? "model"})`;
      md.push(
        `**${who}** · ${message.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC`,
        "",
      );
      // Kept as written, set off as a quote so it cannot become headings of this file.
      md.push(
        text
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n"),
        "",
      );
    }
  }
  if (threads.length === 0) md.push("You have no Workshop chats in this novel.", "");
  return {
    file: { name: "chats.md", contentType: MD, body: `${md.join("\n").trimEnd()}\n` },
    count: threads.length,
  };
}

async function metadataFile(client: Db, scope: NovelScope): Promise<ExportFile> {
  const novel = await client.novel.findUniqueOrThrow({
    where: { id: scope.id },
    select: {
      id: true,
      title: true,
      subtitle: true,
      authorName: true,
      penName: true,
      description: true,
      status: true,
      language: true,
      exportDefaults: true,
      archivedAt: true,
      createdAt: true,
      updatedAt: true,
      series: { select: { title: true, deletedAt: true } },
    },
  });
  const [acts, chapters, scenes, words, labels] = await Promise.all([
    client.act.count({ where: { novelId: scope.id, archivedAt: null } }),
    client.chapter.count({ where: { novelId: scope.id, archivedAt: null } }),
    client.scene.count({ where: { novelId: scope.id, archivedAt: null } }),
    client.sceneContent.aggregate({
      where: { novelId: scope.id, scene: { archivedAt: null } },
      _sum: { wordCount: true },
    }),
    client.sceneLabel.findMany({
      where: { novelId: scope.id },
      orderBy: { rank: "asc" },
      select: { name: true, color: true },
    }),
  ]);
  return {
    name: "metadata.json",
    contentType: JSON_TYPE,
    body: json({
      format: `${PROJECT_DATA_FORMAT}.metadata`,
      version: PROJECT_DATA_VERSION,
      novel: {
        id: novel.id,
        title: novel.title,
        subtitle: novel.subtitle,
        authorName: novel.authorName,
        penName: novel.penName,
        description: novel.description,
        status: novel.status,
        language: novel.language,
        series: novel.series && !novel.series.deletedAt ? novel.series.title : null,
        archived: novel.archivedAt !== null,
        createdAt: novel.createdAt.toISOString(),
        updatedAt: novel.updatedAt.toISOString(),
      },
      structure: { acts, chapters, scenes, words: words._sum.wordCount ?? 0 },
      labels,
      exportDefaults: readExportDefaults(novel.exportDefaults),
    }),
  };
}

export async function exportProjectData(
  client: Db,
  actor: Actor,
  novelId: string,
  query: ProjectDataQuery,
  context: { requestId?: string | undefined; now?: Date } = {},
): Promise<{ fileName: string; contentType: string; body: string | Buffer }> {
  const scope = await novelScope(client, actor, novelId);
  const parts = [...new Set(query.parts)];
  const files: ExportFile[] = [];
  const counts: Partial<Record<ProjectDataPart, number>> = {};
  for (const part of parts) {
    if (part === "codex") {
      const codex = await codexFiles(client, scope);
      files.push(...codex.files);
      counts.codex = codex.count;
    } else if (part === "snippets") {
      const result = await snippetsFile(client, scope);
      files.push(result.file);
      counts.snippets = result.count;
    } else if (part === "chats") {
      const result = await chatsFile(client, actor, scope);
      files.push(result.file);
      counts.chats = result.count;
    } else {
      files.push(await metadataFile(client, scope));
      counts.metadata = 1;
    }
  }
  await recordAudit(client, {
    actorId: actor.userId,
    action: "project.export",
    objectType: "novel",
    objectId: scope.id,
    requestId: context.requestId,
    metadata: { parts: parts.join(","), ...counts },
  });

  const [single] = files;
  // One part that is one file (snippets, chats, metadata) downloads as that file; the Codex
  // (Markdown and JSON) and any combination download as a ZIP with a manifest.
  if (files.length === 1 && single) {
    const extension = single.name.split(".").pop() ?? "txt";
    const stem = single.name.replace(/\.[^.]+$/, "");
    return {
      fileName: exportFileName(`${scope.title} ${stem}`, extension),
      contentType: single.contentType,
      body: single.body,
    };
  }
  const now = context.now ?? new Date();
  const manifest = {
    format: PROJECT_DATA_FORMAT,
    version: PROJECT_DATA_VERSION,
    exportedAt: now.toISOString(),
    novel: { id: scope.id, title: scope.title },
    parts,
    counts,
    files: files.map((file) => ({
      name: file.name,
      bytes: Buffer.byteLength(file.body),
      sha256: createHash("sha256").update(file.body).digest("hex"),
    })),
  };
  return {
    fileName: exportFileName(`${scope.title} project data`, "zip"),
    contentType: "application/zip",
    body: createZip(
      [
        { name: "manifest.json", data: json(manifest) },
        ...files.map((file) => ({ name: file.name, data: file.body })),
      ],
      now,
    ),
  };
}
