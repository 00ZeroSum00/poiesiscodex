import "server-only";
import { Prisma } from "@/generated/prisma/client.ts";
import type { Db } from "@/server/db/client.ts";
import { notFound, versionConflict } from "@/server/http/errors.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import {
  mergeLayout,
  readLayout,
  type Preferences,
  type PreferencesPatch,
} from "@/shared/schemas/preferences.ts";

const SELECT = { theme: true, layout: true, version: true } as const;

function toPreferences(row: {
  theme: Preferences["theme"];
  layout: unknown;
  version: number;
}): Preferences {
  return { theme: row.theme, layout: readLayout(row.layout), version: row.version };
}

export async function getPreferences(client: Db, actor: Actor): Promise<Preferences> {
  assertCan(actor, "preferences.read", { type: "user", id: actor.userId });
  const row = await client.userPreference.upsert({
    where: { userId: actor.userId },
    create: { userId: actor.userId },
    update: {},
    select: SELECT,
  });
  return toPreferences(row);
}

/**
 * Optimistic update (FND-019): a single UPDATE … WHERE version = expected. If another tab or
 * device changed the row first, nothing is written and the caller gets a 409 with the current
 * version. A layout patch is merged into the stored layout read in the same transaction.
 */
export async function updatePreferences(
  client: Db,
  actor: Actor,
  patch: PreferencesPatch,
): Promise<Preferences> {
  assertCan(actor, "preferences.update", { type: "user", id: actor.userId });
  try {
    return await client.$transaction(async (tx) => {
      const current = await tx.userPreference.findUnique({
        where: { userId: actor.userId },
        select: SELECT,
      });
      if (!current) throw notFound();
      const layout = patch.layout
        ? mergeLayout(readLayout(current.layout), patch.layout)
        : undefined;
      const row = await tx.userPreference.update({
        where: { userId: actor.userId, version: patch.expectedVersion },
        data: {
          ...(patch.theme === undefined ? {} : { theme: patch.theme }),
          ...(layout === undefined ? {} : { layout }),
          version: { increment: 1 },
        },
        select: SELECT,
      });
      return toPreferences(row);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      const current = await client.userPreference.findUnique({
        where: { userId: actor.userId },
        select: { version: true },
      });
      if (!current) throw notFound();
      throw versionConflict(current.version);
    }
    throw error;
  }
}
