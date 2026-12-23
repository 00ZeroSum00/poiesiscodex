import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { lockEntry, type JsonInput } from "@/server/services/codex/common.ts";
import {
  fieldsFor,
  loadEntry,
  ownerOf,
  validateFieldValue,
  type EntryRow,
} from "@/server/services/codex/entries.ts";
import { anchorStates, labelsFor, loadStory, type Story } from "@/server/services/codex/story.ts";
import { conflict, iso } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import {
  orderProgressions,
  resolveStoryState,
  type ProgressionInput,
} from "@/shared/codex/story-state.ts";
import { checkNote, EMPTY_DOC } from "@/shared/editor/schema.ts";
import type {
  DocShape,
  ProgressionCreate,
  ProgressionDto,
  ProgressionUpdate,
  ResolvedEntryDto,
} from "@/shared/schemas/codex.ts";

// Progressions and story state (CDX-013…015, ADR-063). A progression changes an entry from
// a scene onwards. Resolving never changes stored records.

type ProgressionRow = Awaited<ReturnType<Db["codexProgression"]["findMany"]>>[number];

function invalid(path: string, message: string): ApiError {
  return new ApiError("invalid_request", message, { details: { issues: [{ path, message }] } });
}

const toInput = (row: ProgressionRow): ProgressionInput => ({
  id: row.id,
  sequence: row.sequence,
  operation: row.operation,
  fieldId: row.fieldId,
  value: row.value,
  anchorSceneId: row.anchorSceneId,
  archived: row.archivedAt !== null,
});

async function liveFieldIds(tx: Db | Tx, entry: EntryRow): Promise<Set<string>> {
  return new Set((await fieldsFor(tx, entry)).keys());
}

/** Validates an anchor: a scene of a book the entry belongs to, not archived. */
function checkAnchor(story: Story, sceneId: string): { novelId: string } {
  const scene = story.byId.get(sceneId);
  if (!scene) {
    throw conflict("That scene isn't in a book this entry belongs to.", "anchor_out_of_scope");
  }
  if (scene.archived) throw conflict("That scene is archived.", "anchor_archived");
  return { novelId: scene.novelId };
}

async function checkValue(
  tx: Db | Tx,
  entry: EntryRow,
  operation: "append" | "replace" | "field",
  fieldId: string | null,
  value: unknown,
): Promise<JsonInput> {
  if (operation === "field") {
    const field = (await fieldsFor(tx, entry)).get(fieldId ?? "");
    if (!field) throw invalid("fieldId", "This field isn't available for this entry.");
    return validateFieldValue(tx, field, value, entry, "value");
  }
  const checked = checkNote(value ?? EMPTY_DOC);
  if (!checked.ok) throw invalid("value", "This text could not be saved.");
  return checked.doc as unknown as JsonInput;
}

export async function listProgressions(
  client: Db,
  actor: Actor,
  entryId: string,
): Promise<ProgressionDto[]> {
  const { row: entry } = await loadEntry(client, actor, entryId, "library.read");
  const rows = await client.codexProgression.findMany({ where: { entryId } });
  const story = await loadStory(client, ownerOf(entry));
  const anchors = await anchorStates(
    client,
    story,
    rows.map((row) => row.anchorSceneId),
  );
  const labels = await labelsFor(
    client,
    story,
    rows.map((row) => row.anchorSceneId),
  );
  const { ordered, warnings } = orderProgressions(
    rows.map(toInput),
    anchors,
    await liveFieldIds(client, entry),
  );
  const warningOf = new Map(warnings.map((w) => [w.progressionId, w.reason]));
  const position = new Map(ordered.map((item, index) => [item.progression.id, index]));
  const sorted = [...rows].sort(
    (a, b) =>
      (position.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (position.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.sequence - b.sequence,
  );
  return sorted.map((row) => ({
    id: row.id,
    anchor: labels.get(row.anchorSceneId) ?? {
      sceneId: row.anchorSceneId,
      novelId: row.anchorNovelId,
      label: "Unknown scene",
      archived: false,
    },
    operation: row.operation,
    fieldId: row.fieldId,
    value: row.value,
    note: row.note,
    sequence: row.sequence,
    aiVisible: row.aiVisible,
    version: row.version,
    archivedAt: iso(row.archivedAt),
    warning: row.archivedAt ? null : (warningOf.get(row.id) ?? null),
  }));
}

export async function createProgression(
  client: Db,
  actor: Actor,
  entryId: string,
  input: ProgressionCreate,
  context: ServiceContext = {},
): Promise<ProgressionDto> {
  const { row: entry } = await loadEntry(client, actor, entryId, "library.write");
  const story = await loadStory(client, ownerOf(entry));
  const anchor = checkAnchor(story, input.anchorSceneId);
  const id = newId();
  await client.$transaction(async (tx) => {
    await lockEntry(tx, entryId);
    const value = await checkValue(tx, entry, input.operation, input.fieldId ?? null, input.value);
    const last = await tx.codexProgression.findFirst({
      where: { entryId },
      orderBy: { sequence: "desc" },
      select: { sequence: true },
    });
    await tx.codexProgression.create({
      data: {
        id,
        workspaceId: entry.workspaceId,
        entryId,
        anchorSceneId: input.anchorSceneId,
        anchorNovelId: anchor.novelId,
        operation: input.operation,
        fieldId: input.fieldId ?? null,
        value,
        note: input.note,
        sequence: (last?.sequence ?? 0) + 1,
        aiVisible: input.aiVisible,
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.progression_create",
      objectType: "codex_progression",
      objectId: id,
      requestId: context.requestId,
      metadata: { entryId, operation: input.operation },
    });
  });
  const created = (await listProgressions(client, actor, entryId)).find((p) => p.id === id);
  if (!created) throw notFound();
  return created;
}

export async function updateProgression(
  client: Db,
  actor: Actor,
  id: string,
  input: ProgressionUpdate,
  context: ServiceContext = {},
): Promise<ProgressionDto> {
  const existing = await client.codexProgression.findUnique({ where: { id } });
  if (!existing) throw notFound();
  const { row: entry } = await loadEntry(client, actor, existing.entryId, "library.write");
  let anchorNovelId: string | undefined;
  if (input.anchorSceneId !== undefined) {
    const story = await loadStory(client, ownerOf(entry));
    anchorNovelId = checkAnchor(story, input.anchorSceneId).novelId;
  }
  await client.$transaction(async (tx) => {
    await lockEntry(tx, existing.entryId);
    const row = await tx.codexProgression.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    const value =
      input.value !== undefined
        ? await checkValue(tx, entry, row.operation, row.fieldId, input.value)
        : undefined;
    await tx.codexProgression.update({
      where: { id },
      data: {
        ...(input.anchorSceneId !== undefined && anchorNovelId !== undefined
          ? { anchorSceneId: input.anchorSceneId, anchorNovelId }
          : {}),
        ...(value !== undefined ? { value } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.aiVisible !== undefined ? { aiVisible: input.aiVisible } : {}),
        ...(input.archived !== undefined
          ? { archivedAt: input.archived ? (context.now ?? new Date()) : null }
          : {}),
        version: { increment: 1 },
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "codex.progression_update",
      objectType: "codex_progression",
      objectId: id,
      requestId: context.requestId,
      metadata: { entryId: row.entryId, archived: input.archived ?? null },
    });
  });
  const updated = (await listProgressions(client, actor, existing.entryId)).find(
    (p) => p.id === id,
  );
  if (!updated) throw notFound();
  return updated;
}

/** The entry as it stands at a scene (CDX-014/015). */
export async function resolveEntry(
  client: Db,
  actor: Actor,
  entryId: string,
  sceneId: string,
  inclusive: boolean,
): Promise<ResolvedEntryDto> {
  const { row: entry } = await loadEntry(client, actor, entryId, "library.read");
  const story = await loadStory(client, ownerOf(entry));
  const target = story.byId.get(sceneId);
  if (!target)
    throw conflict("That scene isn't in a book this entry belongs to.", "target_out_of_scope");
  const rows = await client.codexProgression.findMany({ where: { entryId } });
  const anchors = await anchorStates(
    client,
    story,
    rows.map((row) => row.anchorSceneId),
  );
  const base = {
    description: entry.description as unknown as DocShape,
    fields: Object.fromEntries(entry.fieldValues.map((v) => [v.fieldId, v.value as unknown])),
  };
  const result = resolveStoryState(base, rows.map(toInput), anchors, target.position, {
    inclusive,
    liveFields: await liveFieldIds(client, entry),
  });
  return {
    sceneId,
    inclusive,
    description: result.state.description,
    fields: result.state.fields,
    applied: result.applied,
    later: result.later,
    warnings: result.warnings.map((w) => ({ progressionId: w.progressionId, reason: w.reason })),
  };
}
