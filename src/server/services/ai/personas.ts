import "server-only";
import type { ModelConnection, ModelDefinition } from "@/generated/prisma/client.ts";
import {
  DEFAULT_PERSONA_SLUG,
  builtinPersonas,
  builtinPrompt,
  builtinRef,
} from "@/server/ai/prompts/builtins.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { can, type Actor } from "@/server/permissions/index.ts";
import { aiWorkspace, cloudAllowed, mockEnabled } from "@/server/services/ai/common.ts";
import { novelScopes } from "@/server/services/prompts/library.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import type { PersonaDto, PersonaModelDto, PersonaModelUpdate } from "@/shared/schemas/personas.ts";
import { z } from "zod";

// Personas chosen per AI action and the model each prefers (ADR-121, PRM-015/016). Personas
// themselves are prompt-library rows of kind "persona" (edited there, with versions) plus
// the built-ins; this module lists them for choosing, resolves one for a run and keeps the
// per-workspace model preference.

const BUILTIN_LABEL = "Built in";
const ACCOUNT_LABEL = "All novels";

/** Why a preferred model can't be used now, in the author's words (null when it can). */
export function modelUnusableReason(
  model: ModelDefinition,
  connection: ModelConnection,
): string | null {
  if (connection.archivedAt !== null) return "Its connection was removed.";
  if (!connection.enabled) return `The connection “${connection.name}” is turned off.`;
  if (connection.type === "mock" && !mockEnabled()) return "Test connections are turned off.";
  if (connection.location === "cloud" && !cloudAllowed())
    return "Cloud AI is turned off on this server.";
  if (connection.location === "cloud" && connection.cloudConsentAt === null)
    return `The cloud connection “${connection.name}” hasn't been allowed to receive text.`;
  if (!model.enabled) return "The model is turned off in AI models.";
  if (!model.available) return "The model wasn't found the last time models were refreshed.";
  return null;
}

function modelPart(
  model: (ModelDefinition & { connection: ModelConnection }) | undefined,
): PersonaModelDto | null {
  if (!model) return null;
  const reason = modelUnusableReason(model, model.connection);
  return {
    id: model.id,
    name: model.displayName,
    connectionName: model.connection.name,
    usable: reason === null,
    reason,
  };
}

/**
 * Personas the actor may choose: the built-ins, then their own personas. With a novel,
 * only those that novel can see (the novel's, its series' and account ones); without one,
 * every persona the actor can read (Settings).
 */
export async function listPersonas(
  client: Db,
  actor: Actor,
  options: { novelId?: string | null } = {},
): Promise<PersonaDto[]> {
  const workspaceId = aiWorkspace(actor, "ai.use");
  const novelId = options.novelId ?? null;
  if (novelId && !can(actor, "library.read", { type: "novel", id: novelId, workspaceId }))
    throw notFound();
  const scopes = novelId ? await novelScopes(client, workspaceId, novelId) : null;
  if (novelId && scopes?.length === 1) throw notFound(); // the novel itself wasn't found
  const rows = await client.prompt.findMany({
    where: {
      workspaceId,
      kind: "persona",
      archivedAt: null,
      ...(scopes ? { OR: scopes.map((s) => ({ novelId: s.novelId, seriesId: s.seriesId })) } : {}),
    },
    include: { versions: { orderBy: { number: "desc" }, take: 1 } },
    orderBy: { name: "asc" },
  });
  const readable = rows.filter(
    (row) =>
      (!row.novelId ||
        can(actor, "library.read", { type: "novel", id: row.novelId, workspaceId })) &&
      (!row.seriesId ||
        can(actor, "library.read", { type: "series", id: row.seriesId, workspaceId })),
  );
  const [preferences, novels, series] = await Promise.all([
    client.personaModel.findMany({
      where: { workspaceId },
      include: { model: { include: { connection: true } } },
    }),
    client.novel.findMany({ where: { workspaceId }, select: { id: true, title: true } }),
    client.series.findMany({ where: { workspaceId }, select: { id: true, title: true } }),
  ]);
  const titles = new Map([...novels, ...series].map((r) => [r.id, r.title]));
  const preference = new Map(preferences.map((p) => [p.personaRef, p]));
  const withModel = (id: string) => {
    const found = preference.get(id);
    return {
      model: modelPart(found?.model),
      preferenceVersion: found?.version ?? 0,
    };
  };
  return [
    ...builtinPersonas().map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      builtIn: true,
      scopeLabel: BUILTIN_LABEL,
      isDefaultVoice: p.slug === DEFAULT_PERSONA_SLUG,
      text: p.userTemplate,
      promptVersion: null,
      slug: p.slug ?? "",
      ...withModel(p.id),
    })),
    ...readable.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      builtIn: false,
      scopeLabel:
        (row.novelId ? titles.get(row.novelId) : row.seriesId ? titles.get(row.seriesId) : null) ??
        ACCOUNT_LABEL,
      isDefaultVoice: false,
      text: row.versions[0]?.userTemplate ?? "",
      promptVersion: row.version,
      slug: row.slug ?? "",
      ...withModel(row.id),
    })),
  ];
}

export interface ResolvedPersona {
  /** "builtin:<slug>@<n>" or "<promptId>@<version>". */
  ref: string;
  id: string;
  name: string;
  text: string;
}

/**
 * The persona a run asked for, if the novel can see it; built-ins always can. Archived,
 * other novels' and other workspaces' personas are "not available" (404).
 */
export async function resolvePersona(
  client: Db | Tx,
  workspaceId: string,
  novelId: string,
  personaId: string,
): Promise<ResolvedPersona> {
  const builtin = builtinPrompt(personaId);
  if (builtin) {
    if (builtin.kind !== "persona") throw unavailable();
    return {
      ref: builtinRef(builtin),
      id: builtin.id,
      name: builtin.name,
      text: builtin.userTemplate,
    };
  }
  if (!z.uuid().safeParse(personaId).success) throw unavailable();
  const scopes = await novelScopes(client, workspaceId, novelId);
  const row = await client.prompt.findFirst({
    where: {
      id: personaId,
      workspaceId,
      kind: "persona",
      archivedAt: null,
      OR: scopes.map((s) => ({ novelId: s.novelId, seriesId: s.seriesId })),
    },
    include: { versions: { orderBy: { number: "desc" }, take: 1 } },
  });
  const version = row?.versions[0];
  if (!row || !version) throw unavailable();
  return {
    ref: `${row.id}@${String(version.number)}`,
    id: row.id,
    name: row.name,
    text: version.userTemplate,
  };
}

function unavailable(): ApiError {
  return new ApiError("not_found", "That persona isn't available to this novel.");
}

/** Sets or clears the model a persona prefers (owner only, like other AI settings). */
export async function setPersonaModel(
  client: Db,
  actor: Actor,
  input: PersonaModelUpdate,
  context: ServiceContext = {},
): Promise<PersonaDto> {
  const workspaceId = aiWorkspace(actor, "ai.manage");
  const builtin = builtinPrompt(input.personaId);
  if (builtin ? builtin.kind !== "persona" : false) throw notFound();
  if (!builtin) {
    const row = z.uuid().safeParse(input.personaId).success
      ? await client.prompt.findFirst({
          where: { id: input.personaId, workspaceId, kind: "persona", archivedAt: null },
          select: { id: true },
        })
      : null;
    if (!row) throw notFound();
  }
  await client.$transaction(async (tx) => {
    const current = await tx.personaModel.findUnique({
      where: { workspaceId_personaRef: { workspaceId, personaRef: input.personaId } },
    });
    if ((current?.version ?? 0) !== input.expectedVersion)
      throw versionConflict(current?.version ?? 0);
    if (input.modelId !== null) {
      const model = await tx.modelDefinition.findFirst({
        where: { id: input.modelId, workspaceId, connection: { archivedAt: null } },
        select: { id: true },
      });
      if (!model) throw new ApiError("not_found", "That model isn't set up in AI models.");
    }
    if (input.modelId === null) {
      if (current) await tx.personaModel.delete({ where: { id: current.id } });
    } else if (current) {
      await tx.personaModel.update({
        where: { id: current.id },
        data: { modelId: input.modelId, version: { increment: 1 } },
      });
    } else {
      await tx.personaModel.create({
        data: {
          id: newId(),
          workspaceId,
          personaRef: input.personaId,
          modelId: input.modelId,
        },
      });
    }
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "ai.persona_model",
      objectType: "persona",
      objectId: builtin ? undefined : input.personaId,
      requestId: context.requestId,
      metadata: { builtIn: builtin !== undefined, cleared: input.modelId === null },
    });
  });
  const all = await listPersonas(client, actor);
  const found = all.find((p) => p.id === input.personaId);
  if (!found) throw notFound();
  return found;
}
