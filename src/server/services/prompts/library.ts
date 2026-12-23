import "server-only";
import { createHash } from "node:crypto";
import type { Prompt, PromptVersion } from "@/generated/prisma/client.ts";
import {
  BUILTIN_DEFAULTS,
  BUILTIN_PROMPTS,
  builtinPart,
  builtinPrompt,
  type BuiltinPrompt,
} from "@/server/ai/prompts/builtins.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { assertCan, can, type Actor } from "@/server/permissions/index.ts";
import { conflict } from "@/server/services/library/common.ts";
import {
  ALL_VARIABLE_NAMES,
  PROMPT_TYPES,
  variableNames,
  type PromptTypeName,
} from "@/shared/prompts/catalogue.ts";
import { validateTemplate, type TemplateIssue } from "@/shared/prompts/template.ts";
import { generationParametersSchema } from "@/shared/schemas/ai.ts";
import type { promptCreateSchema, promptUpdateSchema } from "@/shared/schemas/prompts.ts";
import {
  PROMPT_EXPORT_FORMAT,
  promptInputSchema,
  type EffectivePromptDto,
  type PromptDefaultDto,
  type PromptDto,
  type PromptExport,
  type PromptInput,
  type PromptScope,
  type PromptVersionDto,
} from "@/shared/schemas/prompts.ts";
import { z } from "zod";

// Prompt library (ADR-087…089, ADR-093, PRM-001…013).

/** Where a prompt lives, as stored. */
interface Owner {
  novelId: string | null;
  seriesId: string | null;
}

interface ResolvedScope extends Owner {
  workspaceId: string;
  label: string;
}

const ACCOUNT_LABEL = "All novels";

function workspaceOf(actor: Actor): string {
  if (!actor.workspace) throw notFound();
  return actor.workspace.id;
}

/**
 * Checks the actor may read (`ai.use`) or change prompts at a scope: account prompts need
 * `ai.manage`; series and novel prompts need write access to that series or novel.
 */
async function resolveScope(
  client: Db | Tx,
  actor: Actor,
  scope: PromptScope,
  mode: "read" | "write",
): Promise<ResolvedScope> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "ai.use", { type: "workspace", id: workspaceId });
  if (scope.level === "account") {
    if (mode === "write") assertCan(actor, "ai.manage", { type: "workspace", id: workspaceId });
    return { workspaceId, novelId: null, seriesId: null, label: ACCOUNT_LABEL };
  }
  const action = mode === "write" ? "library.write" : "library.read";
  if (scope.level === "novel") {
    const novel = await client.novel.findFirst({
      where: { id: scope.novelId, workspaceId, deletedAt: null },
      select: { id: true, title: true },
    });
    if (!novel) throw notFound();
    assertCan(actor, action, { type: "novel", id: novel.id, workspaceId });
    return { workspaceId, novelId: novel.id, seriesId: null, label: novel.title };
  }
  const series = await client.series.findFirst({
    where: { id: scope.seriesId, workspaceId, deletedAt: null },
    select: { id: true, title: true },
  });
  if (!series) throw notFound();
  assertCan(actor, action, { type: "series", id: series.id, workspaceId });
  return { workspaceId, novelId: null, seriesId: series.id, label: series.title };
}

function scopeOf(owner: Owner): PromptScope {
  if (owner.novelId) return { level: "novel", novelId: owner.novelId };
  if (owner.seriesId) return { level: "series", seriesId: owner.seriesId };
  return { level: "account" };
}

/** The scopes a novel sees, most specific first: the novel, its series, the account. */
export async function novelScopes(
  client: Db | Tx,
  workspaceId: string,
  novelId: string | null,
): Promise<Owner[]> {
  const scopes: Owner[] = [];
  if (novelId) {
    const novel = await client.novel.findFirst({
      where: { id: novelId, workspaceId, deletedAt: null },
      select: { id: true, series: { select: { id: true, deletedAt: true } } },
    });
    if (novel) {
      scopes.push({ novelId: novel.id, seriesId: null });
      if (novel.series && !novel.series.deletedAt)
        scopes.push({ novelId: null, seriesId: novel.series.id });
    }
  }
  scopes.push({ novelId: null, seriesId: null });
  return scopes;
}

function sameOwner(a: Owner, b: Owner): boolean {
  return a.novelId === b.novelId && a.seriesId === b.seriesId;
}

type PromptRow = Prompt & { versions: PromptVersion[] };

async function loadRows(client: Db | Tx, where: Parameters<Db["prompt"]["findMany"]>[0]) {
  const rows = (await client.prompt.findMany({
    ...where,
    include: { versions: { orderBy: { number: "desc" }, take: 1 } },
  })) as PromptRow[];
  return rows;
}

/**
 * Component and persona templates visible from a set of scopes, most specific first, then
 * the built-ins. A component in a novel shadows one of the same name in the series, and so on.
 */
export async function componentResolver(
  client: Db | Tx,
  workspaceId: string,
  scopes: Owner[],
): Promise<(slug: string) => string | null> {
  const rows = await loadRows(client, {
    where: {
      workspaceId,
      kind: { in: ["component", "persona"] },
      archivedAt: null,
      OR: scopes.map((scope) => ({ novelId: scope.novelId, seriesId: scope.seriesId })),
    },
  });
  const bySlug = new Map<string, string>();
  for (const scope of scopes) {
    for (const row of rows) {
      if (!row.slug || bySlug.has(row.slug) || !sameOwner(row, scope)) continue;
      bySlug.set(row.slug, row.versions[0]?.userTemplate ?? "");
    }
  }
  return (slug) => bySlug.get(slug) ?? builtinPart(slug)?.userTemplate ?? null;
}

function versionDto(version: PromptVersion): PromptVersionDto {
  return {
    id: version.id,
    number: version.number,
    systemTemplate: version.systemTemplate,
    userTemplate: version.userTemplate,
    inputs: z.array(promptInputSchema).catch([]).parse(version.inputs),
    modelDefaults: generationParametersSchema.catch({}).parse(version.modelDefaults),
    createdAt: version.createdAt.toISOString(),
  };
}

export interface PromptBody {
  systemTemplate: string;
  userTemplate: string;
  inputs: PromptInput[];
}

/** Every problem in a prompt's (or part's) text, with its type's variables. */
export function checkBody(
  kind: "prompt" | "component" | "persona",
  type: PromptTypeName | null,
  body: PromptBody,
  component: (slug: string) => string | null,
): TemplateIssue[] {
  const context = {
    variables: kind === "prompt" && type ? variableNames(type) : ALL_VARIABLE_NAMES,
    inputs: new Set(body.inputs.map((input) => input.key)),
    component,
  };
  const label = (where: string) => (issue: TemplateIssue) => ({
    ...issue,
    message: `${where}: ${issue.message}`,
  });
  return [
    ...validateTemplate(body.systemTemplate, context).map(label("Instructions")),
    ...validateTemplate(body.userTemplate, context).map(
      label(kind === "prompt" ? "Request" : "Text"),
    ),
  ];
}

function builtinDto(prompt: BuiltinPrompt): PromptDto {
  return {
    id: prompt.id,
    builtIn: true,
    kind: prompt.kind,
    type: prompt.type,
    scope: { level: "account" },
    scopeLabel: "Built in",
    name: prompt.name,
    description: prompt.description,
    category: prompt.category,
    slug: prompt.slug,
    clonedFrom: null,
    version: prompt.codeVersion,
    current: {
      id: `${prompt.id}@${String(prompt.codeVersion)}`,
      number: prompt.codeVersion,
      systemTemplate: prompt.systemTemplate,
      userTemplate: prompt.userTemplate,
      inputs: prompt.inputs,
      modelDefaults: prompt.modelDefaults,
      createdAt: new Date(0).toISOString(),
    },
    issues: [],
    archived: false,
  };
}

async function rowDto(
  client: Db | Tx,
  row: PromptRow,
  labels: Map<string, string>,
): Promise<PromptDto> {
  const current = row.versions[0];
  if (!current) throw new Error(`prompt ${row.id} has no version`);
  const dto = versionDto(current);
  const scopes = await novelScopes(client, row.workspaceId, row.novelId);
  if (row.seriesId)
    scopes.splice(
      0,
      scopes.length,
      { novelId: null, seriesId: row.seriesId },
      { novelId: null, seriesId: null },
    );
  const component = await componentResolver(client, row.workspaceId, scopes);
  const key = row.novelId ?? row.seriesId ?? "";
  return {
    id: row.id,
    builtIn: false,
    kind: row.kind,
    type: row.type,
    scope: scopeOf(row),
    scopeLabel: key ? (labels.get(key) ?? "") : ACCOUNT_LABEL,
    name: row.name,
    description: row.description,
    category: row.category,
    slug: row.slug,
    clonedFrom: row.clonedFrom,
    version: row.version,
    current: dto,
    issues: checkBody(row.kind, row.type, dto, component),
    archived: row.archivedAt !== null,
  };
}

async function scopeLabels(client: Db | Tx, workspaceId: string): Promise<Map<string, string>> {
  const [novels, series] = await Promise.all([
    client.novel.findMany({ where: { workspaceId }, select: { id: true, title: true } }),
    client.series.findMany({ where: { workspaceId }, select: { id: true, title: true } }),
  ]);
  return new Map([...novels, ...series].map((row) => [row.id, row.title]));
}

/** Built-ins plus the user's prompts the actor can read; archived ones only when asked. */
export async function listPrompts(
  client: Db,
  actor: Actor,
  options: { includeArchived?: boolean } = {},
): Promise<PromptDto[]> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "ai.use", { type: "workspace", id: workspaceId });
  const rows = await loadRows(client, {
    where: { workspaceId, ...(options.includeArchived ? {} : { archivedAt: null }) },
    orderBy: [{ kind: "asc" }, { name: "asc" }],
  });
  const labels = await scopeLabels(client, workspaceId);
  const readable = rows.filter(
    (row) =>
      (!row.novelId ||
        can(actor, "library.read", { type: "novel", id: row.novelId, workspaceId })) &&
      (!row.seriesId ||
        can(actor, "library.read", { type: "series", id: row.seriesId, workspaceId })),
  );
  const users = await Promise.all(readable.map((row) => rowDto(client, row, labels)));
  return [...BUILTIN_PROMPTS.map(builtinDto), ...users];
}

async function loadRow(client: Db | Tx, actor: Actor, id: string, mode: "read" | "write") {
  const workspaceId = workspaceOf(actor);
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) throw notFound();
  const [row] = await loadRows(client, { where: { id, workspaceId } });
  if (!row) throw notFound();
  await resolveScope(client, actor, scopeOf(row), mode);
  return row;
}

export async function getPrompt(client: Db, actor: Actor, id: string): Promise<PromptDto> {
  const builtin = builtinPrompt(id);
  if (builtin) {
    assertCan(actor, "ai.use", { type: "workspace", id: workspaceOf(actor) });
    return builtinDto(builtin);
  }
  const row = await loadRow(client, actor, id, "read");
  return rowDto(client, row, await scopeLabels(client, row.workspaceId));
}

export async function promptHistory(
  client: Db,
  actor: Actor,
  id: string,
): Promise<PromptVersionDto[]> {
  const builtin = builtinPrompt(id);
  if (builtin) return [builtinDto(builtin).current];
  const row = await loadRow(client, actor, id, "read");
  const versions = await client.promptVersion.findMany({
    where: { promptId: row.id },
    orderBy: { number: "desc" },
  });
  return versions.map(versionDto);
}

function sha(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

interface VersionInput extends PromptBody {
  modelDefaults: z.infer<typeof generationParametersSchema>;
}

async function writeVersion(
  tx: Tx,
  actor: Actor,
  prompt: { id: string; workspaceId: string },
  number: number,
  body: VersionInput,
) {
  const id = newId();
  await tx.promptVersion.create({
    data: {
      id,
      workspaceId: prompt.workspaceId,
      promptId: prompt.id,
      number,
      systemTemplate: body.systemTemplate,
      userTemplate: body.userTemplate,
      inputs: body.inputs,
      modelDefaults: body.modelDefaults,
      sha256: sha(body),
      createdById: actor.userId,
    },
  });
  return id;
}

function invalid(issues: TemplateIssue[]): ApiError {
  return new ApiError("invalid_request", issues[0]?.message ?? "The prompt is not valid.", {
    details: { reason: "template_invalid", issues },
  });
}

async function scopeComponents(client: Db | Tx, scope: ResolvedScope) {
  const scopes: Owner[] = scope.novelId
    ? await novelScopes(client, scope.workspaceId, scope.novelId)
    : scope.seriesId
      ? [
          { novelId: null, seriesId: scope.seriesId },
          { novelId: null, seriesId: null },
        ]
      : [{ novelId: null, seriesId: null }];
  return componentResolver(client, scope.workspaceId, scopes);
}

function slugTaken(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    ((error as { code?: string }).code === "P2002" ||
      String((error as { message?: string }).message).includes("Prompt_live_slug_key"))
  );
}

interface NewPrompt {
  kind: "prompt" | "component" | "persona";
  type: PromptTypeName | null;
  name: string;
  description: string;
  category: string;
  slug: string | null;
  clonedFrom: string | null;
  body: VersionInput;
}

async function insertPrompt(
  client: Db,
  actor: Actor,
  scope: ResolvedScope,
  input: NewPrompt,
  op: string,
): Promise<PromptDto> {
  const component = await scopeComponents(client, scope);
  // A component may include itself under its own slug only by mistake: check with it known.
  const self = input.slug;
  const resolver = (slug: string) => (slug === self ? input.body.userTemplate : component(slug));
  const issues = checkBody(input.kind, input.type, input.body, resolver);
  if (issues.length > 0) throw invalid(issues);
  const id = newId();
  try {
    await client.$transaction(async (tx) => {
      await tx.prompt.create({
        data: {
          id,
          workspaceId: scope.workspaceId,
          novelId: scope.novelId,
          seriesId: scope.seriesId,
          kind: input.kind,
          type: input.type,
          name: input.name,
          description: input.description,
          category: input.category,
          slug: input.kind === "prompt" ? null : input.slug,
          clonedFrom: input.clonedFrom,
        },
      });
      const versionId = await writeVersion(
        tx,
        actor,
        { id, workspaceId: scope.workspaceId },
        1,
        input.body,
      );
      await tx.prompt.update({ where: { id }, data: { currentVersionId: versionId } });
      await recordAudit(tx, {
        actorId: actor.userId,
        action: "prompt.change",
        objectType: "prompt",
        objectId: id,
        metadata: {
          op,
          kind: input.kind,
          scope: scope.novelId ? "novel" : scope.seriesId ? "series" : "account",
        },
      });
    });
  } catch (error) {
    if (slugTaken(error))
      throw conflict(
        "A component or persona with that short name already exists here.",
        "slug_taken",
      );
    throw error;
  }
  return getPrompt(client, actor, id);
}

export async function createPrompt(
  client: Db,
  actor: Actor,
  input: z.output<typeof promptCreateSchema>,
): Promise<PromptDto> {
  const scope = await resolveScope(client, actor, input.scope, "write");
  return insertPrompt(
    client,
    actor,
    scope,
    {
      kind: input.kind,
      type: input.type,
      name: input.name,
      description: input.description,
      category: input.category,
      slug: input.slug,
      clonedFrom: null,
      body: {
        systemTemplate: input.systemTemplate,
        userTemplate: input.userTemplate,
        inputs: input.inputs,
        modelDefaults: input.modelDefaults,
      },
    },
    "create",
  );
}

export async function updatePrompt(
  client: Db,
  actor: Actor,
  id: string,
  input: z.output<typeof promptUpdateSchema>,
): Promise<PromptDto> {
  if (builtinPrompt(id))
    throw conflict(
      "Built-in prompts can't be changed. Make a copy to edit it.",
      "builtin_readonly",
    );
  const row = await loadRow(client, actor, id, "write");
  if (row.archivedAt) throw conflict("This prompt is archived.", "archived");
  if (row.version !== input.expectedVersion) throw versionConflict(row.version);
  let body: VersionInput | null = null;
  if (input.restoreVersionId) {
    const old = await client.promptVersion.findFirst({
      where: { id: input.restoreVersionId, promptId: row.id },
    });
    if (!old) throw notFound();
    const dto = versionDto(old);
    body = {
      systemTemplate: dto.systemTemplate,
      userTemplate: dto.userTemplate,
      inputs: dto.inputs,
      modelDefaults: dto.modelDefaults,
    };
  } else if (input.body) {
    body = input.body;
  }
  const current = row.versions[0];
  if (body && current && sha(body) === current.sha256) body = null; // nothing changed
  if (body) {
    const scope = await resolveScope(client, actor, scopeOf(row), "write");
    const component = await scopeComponents(client, scope);
    const self = row.slug;
    const pending = body;
    const resolver = (slug: string) => (slug === self ? pending.userTemplate : component(slug));
    const issues = checkBody(row.kind, row.type, body, resolver);
    if (issues.length > 0) throw invalid(issues);
  }
  await client.$transaction(async (tx) => {
    const { count } = await tx.prompt.updateMany({
      where: { id: row.id, version: input.expectedVersion },
      data: {
        version: { increment: 1 },
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
      },
    });
    if (count === 0) throw versionConflict(row.version + 1);
    if (body) {
      const number = (current?.number ?? 0) + 1;
      const versionId = await writeVersion(tx, actor, row, number, body);
      await tx.prompt.update({ where: { id: row.id }, data: { currentVersionId: versionId } });
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "prompt.change",
      objectType: "prompt",
      objectId: row.id,
      metadata: {
        op: input.restoreVersionId ? "restore" : body ? "new_version" : "rename",
        kind: row.kind,
      },
    });
  });
  return getPrompt(client, actor, row.id);
}

export async function clonePrompt(
  client: Db,
  actor: Actor,
  id: string,
  input: { scope: PromptScope; name?: string | undefined },
): Promise<PromptDto> {
  const source = await getPrompt(client, actor, id);
  const scope = await resolveScope(client, actor, input.scope, "write");
  let slug = source.slug;
  if (slug) {
    // A copy of a part needs its own short name in the new scope.
    const taken = new Set(
      (
        await client.prompt.findMany({
          where: {
            workspaceId: scope.workspaceId,
            novelId: scope.novelId,
            seriesId: scope.seriesId,
            archivedAt: null,
            slug: { not: null },
          },
          select: { slug: true },
        })
      ).map((row) => row.slug),
    );
    let n = 2;
    const base = slug.slice(0, 34);
    while (taken.has(slug)) slug = `${base}-${String(n++)}`;
  }
  return insertPrompt(
    client,
    actor,
    scope,
    {
      kind: source.kind,
      type: source.type,
      name: input.name ?? `${source.name} (copy)`.slice(0, 120),
      description: source.description,
      category: source.category,
      slug,
      clonedFrom: source.id,
      body: {
        systemTemplate: source.current.systemTemplate,
        userTemplate: source.current.userTemplate,
        inputs: source.current.inputs,
        modelDefaults: source.current.modelDefaults,
      },
    },
    "clone",
  );
}

export async function archivePrompt(
  client: Db,
  actor: Actor,
  id: string,
  expectedVersion: number,
): Promise<void> {
  if (builtinPrompt(id)) throw conflict("Built-in prompts can't be archived.", "builtin_readonly");
  const row = await loadRow(client, actor, id, "write");
  if (row.version !== expectedVersion) throw versionConflict(row.version);
  await client.$transaction(async (tx) => {
    await tx.prompt.update({
      where: { id: row.id },
      data: { archivedAt: new Date(), version: { increment: 1 } },
    });
    // A default that pointed at it falls back to the next scope.
    await tx.promptDefault.deleteMany({ where: { promptId: row.id } });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "prompt.change",
      objectType: "prompt",
      objectId: row.id,
      metadata: { op: "archive", kind: row.kind },
    });
  });
}

// ----- Defaults (PRM-006) -------------------------------------------------------------------

export async function listDefaults(client: Db, actor: Actor): Promise<PromptDefaultDto[]> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "ai.use", { type: "workspace", id: workspaceId });
  const rows = await client.promptDefault.findMany({ where: { workspaceId } });
  return rows.map((row) => ({
    type: row.type,
    scope: scopeOf(row),
    promptId: row.promptId ?? row.builtinId ?? "",
  }));
}

export async function setDefault(
  client: Db,
  actor: Actor,
  input: { scope: PromptScope; type: PromptTypeName; promptId: string | null },
): Promise<PromptDefaultDto[]> {
  const scope = await resolveScope(client, actor, input.scope, "write");
  let target: { promptId: string | null; builtinId: string | null } | null = null;
  if (input.promptId) {
    const builtin = builtinPrompt(input.promptId);
    if (builtin) {
      if (builtin.kind !== "prompt" || builtin.type !== input.type)
        throw conflict("That prompt is for another task.", "type_mismatch");
      target = { promptId: null, builtinId: builtin.id };
    } else {
      const row = await loadRow(client, actor, input.promptId, "read");
      if (row.kind !== "prompt" || row.type !== input.type)
        throw conflict("That prompt is for another task.", "type_mismatch");
      if (row.archivedAt) throw conflict("That prompt is archived.", "archived");
      // A default may only point at a prompt the scope can see.
      const visible = await novelScopes(client, scope.workspaceId, scope.novelId);
      const fromSeries = scope.seriesId
        ? [
            { novelId: null, seriesId: scope.seriesId },
            { novelId: null, seriesId: null },
          ]
        : null;
      if (!(fromSeries ?? visible).some((owner) => sameOwner(owner, row)))
        throw conflict("That prompt belongs to another novel or series.", "out_of_scope");
      target = { promptId: row.id, builtinId: null };
    }
  }
  await client.$transaction(async (tx) => {
    await tx.promptDefault.deleteMany({
      where: {
        workspaceId: scope.workspaceId,
        novelId: scope.novelId,
        seriesId: scope.seriesId,
        type: input.type,
      },
    });
    if (target) {
      await tx.promptDefault.create({
        data: {
          id: newId(),
          workspaceId: scope.workspaceId,
          novelId: scope.novelId,
          seriesId: scope.seriesId,
          type: input.type,
          ...target,
        },
      });
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "prompt.default",
      objectType: "prompt_default",
      metadata: {
        type: input.type,
        scope: scope.novelId ? "novel" : scope.seriesId ? "series" : "account",
        cleared: target === null,
      },
    });
  });
  return listDefaults(client, actor);
}

/** explicit > novel > series > account > built-in (PRM-006). */
export async function effectivePrompt(
  client: Db | Tx,
  workspaceId: string,
  novelId: string | null,
  type: PromptTypeName,
  explicit: string | null,
): Promise<EffectivePromptDto> {
  if (explicit) return { type, promptId: explicit, source: "explicit" };
  const scopes = await novelScopes(client, workspaceId, novelId);
  const rows = await client.promptDefault.findMany({
    where: {
      workspaceId,
      type,
      OR: scopes.map((s) => ({ novelId: s.novelId, seriesId: s.seriesId })),
    },
    include: { prompt: { select: { archivedAt: true } } },
  });
  for (const scope of scopes) {
    const row = rows.find((r) => sameOwner(r, scope));
    if (!row || row.prompt?.archivedAt) continue;
    const source = scope.novelId ? "novel" : scope.seriesId ? "series" : "account";
    return { type, promptId: row.promptId ?? row.builtinId ?? BUILTIN_DEFAULTS[type], source };
  }
  return { type, promptId: BUILTIN_DEFAULTS[type], source: "built-in" };
}

export async function effectivePrompts(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<EffectivePromptDto[]> {
  await resolveScope(client, actor, { level: "novel", novelId }, "read");
  const workspaceId = workspaceOf(actor);
  return Promise.all(
    PROMPT_TYPES.map((type) => effectivePrompt(client, workspaceId, novelId, type, null)),
  );
}

// ----- Export / import (PRM-008) ----------------------------------------------------------

export async function exportPrompt(client: Db, actor: Actor, id: string): Promise<PromptExport> {
  const prompt = await getPrompt(client, actor, id);
  const workspaceId = workspaceOf(actor);
  const scopes: Owner[] =
    prompt.scope.level === "novel"
      ? await novelScopes(client, workspaceId, prompt.scope.novelId)
      : prompt.scope.level === "series"
        ? [
            { novelId: null, seriesId: prompt.scope.seriesId },
            { novelId: null, seriesId: null },
          ]
        : [{ novelId: null, seriesId: null }];
  const component = await componentResolver(client, workspaceId, scopes);
  // Include the user components it uses (directly or through other components), not built-ins.
  const parts = new Map<
    string,
    { kind: "component" | "persona"; name: string; slug: string; userTemplate: string }
  >();
  const userParts = await loadRows(client, {
    where: { workspaceId, kind: { in: ["component", "persona"] }, archivedAt: null },
  });
  const visit = (text: string, depth: number) => {
    if (depth > 5) return;
    for (const match of text.matchAll(/\{\{>\s*([a-z0-9-]+)\s*\}\}/g)) {
      const slug = match[1] ?? "";
      if (parts.has(slug)) continue;
      const body = component(slug);
      const row = userParts.find((r) => r.slug === slug && scopes.some((s) => sameOwner(s, r)));
      if (body === null || !row) continue;
      parts.set(slug, {
        kind: row.kind === "persona" ? "persona" : "component",
        name: row.name,
        slug,
        userTemplate: body,
      });
      visit(body, depth + 1);
    }
  };
  visit(prompt.current.systemTemplate + prompt.current.userTemplate, 0);
  return {
    format: PROMPT_EXPORT_FORMAT,
    formatVersion: 1,
    prompt: {
      kind: prompt.kind,
      type: prompt.type,
      name: prompt.name,
      description: prompt.description,
      category: prompt.category,
      slug: prompt.slug,
      systemTemplate: prompt.current.systemTemplate,
      userTemplate: prompt.current.userTemplate,
      inputs: prompt.current.inputs,
      modelDefaults: prompt.current.modelDefaults,
    },
    components: [...parts.values()],
  };
}

/** Imports as new prompts in the chosen scope; components whose short name exists are reused. */
export async function importPrompt(
  client: Db,
  actor: Actor,
  scopeInput: PromptScope,
  file: PromptExport,
): Promise<PromptDto> {
  const scope = await resolveScope(client, actor, scopeInput, "write");
  const existing = await scopeComponents(client, scope);
  // Parts may include each other: import those whose includes are already known first.
  let pending = file.components.filter((part) => existing(part.slug) === null);
  while (pending.length > 0) {
    const known = await scopeComponents(client, scope);
    const ready = pending.filter((part) =>
      [...part.userTemplate.matchAll(/\{\{>\s*([a-z0-9-]+)\s*\}\}/g)].every(
        (match) => known(match[1] ?? "") !== null,
      ),
    );
    if (ready.length === 0) break; // the rest refer to parts that are missing; validation reports it
    for (const part of ready) {
      await insertPrompt(
        client,
        actor,
        scope,
        {
          kind: part.kind,
          type: null,
          name: part.name,
          description: "",
          category: "Imported",
          slug: part.slug,
          clonedFrom: null,
          body: {
            systemTemplate: "",
            userTemplate: part.userTemplate,
            inputs: [],
            modelDefaults: {},
          },
        },
        "import",
      );
    }
    pending = pending.filter((part) => !ready.includes(part));
  }
  const p = file.prompt;
  let slug = p.slug;
  if (slug && (await scopeComponents(client, scope))(slug) !== null)
    slug = `${slug.slice(0, 33)}-import`;
  return insertPrompt(
    client,
    actor,
    scope,
    {
      kind: p.kind,
      type: p.type,
      name: p.name,
      description: p.description,
      category: p.category,
      slug,
      clonedFrom: null,
      body: {
        systemTemplate: p.systemTemplate,
        userTemplate: p.userTemplate,
        inputs: p.inputs,
        modelDefaults: p.modelDefaults,
      },
    },
    "import",
  );
}
