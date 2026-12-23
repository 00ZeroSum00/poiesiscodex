import "server-only";
import type { Db } from "@/server/db/client.ts";
import type { NovelContext, OwnerScope } from "@/server/services/codex/common.ts";
import { anchorStates, type Story } from "@/server/services/codex/story.ts";
import {
  resolveStoryState,
  type NoteDoc,
  type ProgressionInput,
  type StoryPosition,
} from "@/shared/codex/story-state.ts";
import { aiParagraphs as paragraphsOf } from "@/shared/text/ai-text.ts";
import type { CandidateEntry } from "./assemble.ts";

// The Codex as AI may see it at one place in the story (ADR-090): shared by the context engine
// and story checks (ADR-148), so there is one set of visibility and progression rules. Loaded
// once, then resolved for as many scenes as needed.

function fieldText(
  kind: string,
  value: unknown,
  options: unknown,
  names: Map<string, string>,
): string {
  if (kind === "rich_text") return paragraphsOf(value).join(" ");
  if (kind === "choice") {
    const list = Array.isArray(options) ? (options as { id?: unknown; label?: unknown }[]) : [];
    const found = list.find((o) => o.id === value);
    return typeof found?.label === "string" ? found.label : "";
  }
  if (kind === "entry_ref") return typeof value === "string" ? (names.get(value) ?? "") : "";
  return typeof value === "string" ? value : "";
}

/** Where a novel's Codex entries live: the novel itself and its series. */
export function codexOwners(novel: NovelContext): OwnerScope[] {
  return [
    { novelId: novel.id, seriesId: null },
    ...(novel.seriesId ? [{ novelId: null, seriesId: novel.seriesId }] : []),
  ];
}

export type LoadedCodex = Awaited<ReturnType<typeof loadCodex>>;

export async function loadCodex(
  client: Db,
  novel: NovelContext,
  novelStory: Story,
  seriesStory: Story | null,
) {
  const owners = codexOwners(novel);
  const rows = await client.codexEntry.findMany({
    where: { workspaceId: novel.workspaceId, OR: owners, archivedAt: null, deletedAt: null },
    select: {
      id: true,
      name: true,
      type: true,
      version: true,
      novelId: true,
      aiVisibility: true,
      description: true,
      aliases: { select: { value: true, isExclusion: true }, orderBy: { value: "asc" } },
      fieldValues: { select: { fieldId: true, value: true } },
      progressions: {
        where: { archivedAt: null, aiVisible: true },
        select: {
          id: true,
          sequence: true,
          operation: true,
          fieldId: true,
          value: true,
          anchorSceneId: true,
        },
      },
      outgoing: { select: { targetId: true, kind: true } },
      incoming: { select: { sourceId: true, kind: true } },
    },
    orderBy: { id: "asc" },
  });
  const fields = await client.codexFieldDefinition.findMany({
    where: { workspaceId: novel.workspaceId, OR: owners, archivedAt: null },
    select: { id: true, label: true, kind: true, options: true, aiVisible: true, rank: true },
    orderBy: [{ rank: "asc" }, { id: "asc" }],
  });
  const liveFields = new Set(fields.map((f) => f.id));
  const eligibleNames = new Map(
    rows.filter((r) => r.aiVisibility !== "never").map((r) => [r.id, r.name]),
  );
  const anchorIds = rows.flatMap((r) => r.progressions.map((p) => p.anchorSceneId));
  const novelAnchors = await anchorStates(client, novelStory, anchorIds);
  const seriesAnchors = seriesStory ? await anchorStates(client, seriesStory, anchorIds) : null;
  return {
    rows,
    fields,
    liveFields,
    eligibleNames,
    novelStory,
    seriesStory,
    novelAnchors,
    seriesAnchors,
  };
}

/** Every entry as it stands at a position, hidden ones included: the caller filters them. */
export function codexAt(
  loaded: LoadedCodex,
  positionIn: (story: Story) => StoryPosition,
): CandidateEntry[] {
  const { rows, fields, liveFields, eligibleNames } = loaded;
  const { novelStory, seriesStory, novelAnchors, seriesAnchors } = loaded;
  return rows.map((row) => {
    const story = row.novelId ? novelStory : (seriesStory ?? novelStory);
    const anchors = row.novelId ? novelAnchors : (seriesAnchors ?? novelAnchors);
    const progressions: ProgressionInput[] = row.progressions.map((p) => ({
      ...p,
      value: p.value,
      archived: false,
    }));
    const resolved = resolveStoryState(
      {
        description: row.description as unknown as NoteDoc,
        fields: Object.fromEntries(row.fieldValues.map((v) => [v.fieldId, v.value as unknown])),
      },
      progressions,
      anchors,
      positionIn(story),
      { inclusive: true, liveFields },
    );
    const lines = [`${row.name} (${row.type})`];
    const aliases = row.aliases.filter((a) => !a.isExclusion).map((a) => a.value);
    if (aliases.length > 0) lines.push(`Also called: ${aliases.join(", ")}`);
    const description = paragraphsOf(resolved.state.description).join("\n");
    if (description) lines.push(description);
    for (const field of fields) {
      if (!field.aiVisible || !(field.id in resolved.state.fields)) continue;
      const value = fieldText(
        field.kind,
        resolved.state.fields[field.id],
        field.options,
        eligibleNames,
      );
      if (value.trim()) lines.push(`${field.label}: ${value.trim()}`);
    }
    return {
      id: row.id,
      name: row.name,
      version: row.version,
      visibility: row.aiVisibility,
      text: lines.join("\n"),
      related: [
        ...row.outgoing.map((r) => ({ id: r.targetId, kind: r.kind })),
        ...row.incoming.map((r) => ({ id: r.sourceId, kind: r.kind })),
      ],
    };
  });
}
