import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import { conflict, workspaceOf } from "@/server/services/library/common.ts";
import { evenRanks } from "@/server/services/library/ranks.ts";
import {
  BUILTIN_TEMPLATES,
  builtinTemplate,
} from "@/server/services/structure/builtin-templates.ts";
import {
  lockStructure,
  novelScope,
  placeRank,
  type ServiceContext,
} from "@/server/services/structure/common.ts";
import { getStructure } from "@/server/services/structure/structure.ts";
import {
  templateBodySchema,
  type StructureDto,
  type TemplateBody,
  type TemplateCreate,
  type TemplateDto,
} from "@/shared/schemas/structure.ts";
import {
  templateSetupSchema,
  type TemplateSetup,
  type TemplateSetupSummary,
} from "@/shared/schemas/novel-template.ts";
import { exportDefaultsPatchSchema } from "@/shared/schemas/export.ts";
import { parseOutline } from "@/shared/text/outline-parser.ts";

// Outline templates (PLN-018, ADR-046): built-in ones from code plus the workspace's own,
// saved from a novel's structure (titles and summaries only, never manuscript text).
// Novel templates (ADR-117) also carry the novel's labels, own Codex fields and defaults.

function readSetup(value: Prisma.JsonValue | null): TemplateSetup | null {
  if (value === null) return null;
  const parsed = templateSetupSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function setupSummary(setup: TemplateSetup | null): TemplateSetupSummary | null {
  if (!setup) return null;
  return {
    labels: setup.labels.length,
    fields: setup.fields.length,
    settings: Object.keys(setup.novel).length > 0,
  };
}

function counts(body: TemplateBody): TemplateDto["counts"] {
  let chapters = 0;
  let scenes = 0;
  for (const act of body.acts) {
    chapters += act.chapters.length;
    for (const chapter of act.chapters) scenes += chapter.scenes.length;
  }
  return { acts: body.acts.length, chapters, scenes };
}

export async function listTemplates(client: Db, actor: Actor): Promise<TemplateDto[]> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.read", { type: "workspace", id: workspaceId });
  const own = await client.outlineTemplate.findMany({
    where: { workspaceId },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return [
    ...BUILTIN_TEMPLATES.map((template) => ({
      id: template.id,
      name: template.name,
      description: template.description,
      builtIn: true,
      counts: counts(template.body),
      setup: null,
    })),
    ...own.flatMap((template) => {
      const body = templateBodySchema.safeParse(template.body);
      if (!body.success) return [];
      return [
        {
          id: template.id,
          name: template.name,
          description: template.description,
          builtIn: false,
          counts: counts(body.data),
          setup: setupSummary(readSetup(template.setup)),
        },
      ];
    }),
  ];
}

export async function createTemplate(
  client: Db,
  actor: Actor,
  input: TemplateCreate,
  context: ServiceContext = {},
): Promise<TemplateDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.write", { type: "workspace", id: workspaceId });
  const structure = await getStructure(client, actor, input.fromNovelId);
  if (structure.acts.length === 0) {
    throw conflict("This novel has no acts to save as a template yet.", "empty_structure");
  }
  const parsed = templateBodySchema.safeParse({
    acts: structure.acts.map((act) => ({
      title: act.title,
      summary: act.summary,
      chapters: act.chapters.map((chapter) => ({
        title: chapter.title,
        summary: chapter.summary,
        scenes: chapter.scenes.map((scene) => ({ title: scene.title, summary: scene.summary })),
      })),
    })),
  });
  if (!parsed.success) {
    throw conflict("This structure is too large to save as a template.", "template_too_large");
  }
  const setup = input.includeSetup ? await novelSetup(client, input.fromNovelId) : null;
  const id = newId();
  try {
    await client.$transaction(async (tx) => {
      await tx.outlineTemplate.create({
        data: {
          id,
          workspaceId,
          name: input.name,
          description: input.description ?? "",
          body: parsed.data,
          ...(setup ? { setup: setup } : {}),
          createdById: actor.userId,
        },
      });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "template.create",
        objectType: "template",
        objectId: id,
        requestId: context.requestId,
        metadata: { fromNovelId: input.fromNovelId, withSetup: setup !== null },
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw conflict("You already have a template with that name.", "template_exists");
    }
    throw error;
  }
  return {
    id,
    name: input.name,
    description: input.description ?? "",
    builtIn: false,
    counts: counts(parsed.data),
    setup: setupSummary(setup),
  };
}

/** The novel's labels, own (not series) active Codex fields and defaults. */
async function novelSetup(client: Db, novelId: string): Promise<TemplateSetup> {
  const [novel, labels, fields] = await Promise.all([
    client.novel.findUniqueOrThrow({
      where: { id: novelId },
      select: { language: true, defaultPov: true, defaultTense: true, exportDefaults: true },
    }),
    client.sceneLabel.findMany({ where: { novelId }, orderBy: { rank: "asc" } }),
    client.codexFieldDefinition.findMany({
      where: { novelId, archivedAt: null },
      orderBy: { rank: "asc" },
    }),
  ]);
  const exportDefaults = exportDefaultsPatchSchema.safeParse(novel.exportDefaults);
  const setup = templateSetupSchema.safeParse({
    labels: labels.map((label) => ({ name: label.name, color: label.color })),
    fields: fields.map((field) => ({
      label: field.label,
      kind: field.kind,
      options: field.options,
      appliesTo: field.appliesTo,
      aiVisible: field.aiVisible,
    })),
    novel: {
      language: novel.language,
      defaultPov: novel.defaultPov,
      defaultTense: novel.defaultTense,
      ...(exportDefaults.success ? { exportDefaults: exportDefaults.data } : {}),
    },
  });
  if (!setup.success) {
    throw conflict("This novel's setup is too large to save as a template.", "template_too_large");
  }
  return setup.data;
}

/** A template's outline and setup, for a new novel (ADR-117). */
export async function resolveTemplate(
  client: Db,
  workspaceId: string,
  templateId: string,
): Promise<{ body: TemplateBody; setup: TemplateSetup | null }> {
  const body = await templateBody(client, workspaceId, templateId);
  if (templateId.startsWith("builtin:")) return { body, setup: null };
  const row = await client.outlineTemplate.findFirst({
    where: { id: templateId, workspaceId },
    select: { setup: true },
  });
  return { body, setup: readSetup(row?.setup ?? null) };
}

/** Creates the setup's labels and Codex fields in a new novel (inside its transaction). */
export async function applySetupTx(
  tx: Tx,
  novel: { id: string; workspaceId: string },
  setup: TemplateSetup,
): Promise<void> {
  const labelRanks = evenRanks(setup.labels.length);
  if (setup.labels.length > 0) {
    await tx.sceneLabel.createMany({
      data: setup.labels.map((label, i) => ({
        id: newId(),
        workspaceId: novel.workspaceId,
        novelId: novel.id,
        name: label.name,
        color: label.color,
        rank: labelRanks[i] ?? "",
      })),
    });
  }
  const fieldRanks = evenRanks(setup.fields.length);
  if (setup.fields.length > 0) {
    await tx.codexFieldDefinition.createMany({
      data: setup.fields.map((field, i) => ({
        id: newId(),
        workspaceId: novel.workspaceId,
        novelId: novel.id,
        label: field.label,
        kind: field.kind,
        options: field.options,
        appliesTo: field.appliesTo,
        aiVisible: field.aiVisible,
        rank: fieldRanks[i] ?? "",
      })),
    });
  }
}

export async function deleteTemplate(
  client: Db,
  actor: Actor,
  id: string,
  context: ServiceContext = {},
): Promise<void> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.write", { type: "workspace", id: workspaceId });
  await client.$transaction(async (tx) => {
    const { count } = await tx.outlineTemplate.deleteMany({ where: { id, workspaceId } });
    if (count !== 1) throw notFound();
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "template.delete",
      objectType: "template",
      objectId: id,
      requestId: context.requestId,
    });
  });
}

async function templateBody(
  client: Db,
  workspaceId: string,
  templateId: string,
): Promise<TemplateBody> {
  if (templateId.startsWith("builtin:")) {
    const builtin = builtinTemplate(templateId);
    if (!builtin) throw notFound();
    return builtin.body;
  }
  const row = await client.outlineTemplate.findFirst({ where: { id: templateId, workspaceId } });
  if (!row) throw notFound();
  const body = templateBodySchema.safeParse(row.body);
  if (!body.success)
    throw conflict("This template is damaged and cannot be used.", "template_invalid");
  return body.data;
}

/** Appends the template's acts after the novel's existing acts, in one transaction. */
export async function applyTemplate(
  client: Db,
  actor: Actor,
  novelId: string,
  templateId: string,
  context: ServiceContext = {},
): Promise<StructureDto> {
  const novel = await novelScope(client, actor, novelId, "library.write");
  const body = await templateBody(client, novel.workspaceId, templateId);
  await appendBody(
    client,
    actor,
    novel,
    body,
    "structure.template_applied",
    { template: templateId },
    context,
  );
  return getStructure(client, actor, novel.id);
}

/**
 * Create from Outline (PLN-017, ADR-076): parses pasted text with the same parser the
 * preview uses and appends the result after the existing structure, in one transaction.
 */
export async function createFromOutline(
  client: Db,
  actor: Actor,
  novelId: string,
  text: string,
  context: ServiceContext = {},
  /** Set by extraction (ADR-100): records where the outline came from. */
  extracted?: Record<string, string>,
): Promise<StructureDto> {
  const novel = await novelScope(client, actor, novelId, "library.write");
  const parsed = parseOutline(text);
  if (!parsed.body) {
    throw new ApiError("invalid_request", parsed.error ?? "Nothing to create.", {
      details: { issues: [{ path: "text", message: parsed.error ?? "Nothing to create." }] },
    });
  }
  const body = templateBodySchema.parse(parsed.body);
  await appendBody(
    client,
    actor,
    novel,
    body,
    extracted ? "extract.commit" : "structure.outline_created",
    extracted ? { kind: "outline", ...extracted } : {},
    context,
  );
  return getStructure(client, actor, novel.id);
}

type AppendAction = "structure.template_applied" | "structure.outline_created" | "extract.commit";

async function appendBody(
  client: Db,
  actor: Actor,
  novel: { id: string; workspaceId: string },
  body: TemplateBody,
  action: AppendAction,
  extra: Record<string, string>,
  context: ServiceContext,
): Promise<void> {
  await client.$transaction(async (tx) => {
    await appendBodyTx(tx, actor, novel, body, action, extra, context);
  });
}

/** Appends an outline after the novel's acts, inside the caller's transaction. */
export async function appendBodyTx(
  tx: Tx,
  actor: Actor,
  novel: { id: string; workspaceId: string },
  body: TemplateBody,
  action: AppendAction,
  extra: Record<string, string>,
  context: ServiceContext,
): Promise<void> {
  await lockStructure(tx, novel.id);
  const base = { workspaceId: novel.workspaceId, novelId: novel.id };
  const chapters: Prisma.ChapterCreateManyInput[] = [];
  const scenes: Prisma.SceneCreateManyInput[] = [];
  let after: string | undefined;
  for (const act of body.acts) {
    const actId = newId();
    // Each act goes after the previous one; placeRank sees the acts created so far.
    const rank = await placeRank(tx, "act", novel.id, null, after);
    await tx.act.create({
      data: { ...base, id: actId, rank, title: act.title, summary: act.summary },
    });
    after = actId;
    const chapterRanks = evenRanks(act.chapters.length);
    act.chapters.forEach((chapter, c) => {
      const chapterId = newId();
      chapters.push({
        ...base,
        id: chapterId,
        actId,
        rank: chapterRanks[c] ?? "",
        title: chapter.title,
        summary: chapter.summary,
      });
      const sceneRanks = evenRanks(chapter.scenes.length);
      chapter.scenes.forEach((scene, i) => {
        scenes.push({
          ...base,
          id: newId(),
          chapterId,
          rank: sceneRanks[i] ?? "",
          title: scene.title,
          summary: scene.summary,
        });
      });
    });
  }
  if (chapters.length > 0) await tx.chapter.createMany({ data: chapters });
  if (scenes.length > 0) await tx.scene.createMany({ data: scenes });
  await recordAudit(tx, {
    actorId: actor.userId,
    action,
    objectType: "novel",
    objectId: novel.id,
    requestId: context.requestId,
    metadata: {
      ...extra,
      acts: body.acts.length,
      chapters: chapters.length,
      scenes: scenes.length,
    },
  });
}
