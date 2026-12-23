import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { getPreferences, updatePreferences } from "@/server/services/preferences/preferences.ts";
import { preferencesPatchSchema } from "@/shared/schemas/preferences.ts";

export const GET = authedRoute(async ({ actor }) => getPreferences(db, actor));

export const PATCH = authedRoute(async ({ req, actor }) => {
  const patch = await readJson(req, preferencesPatchSchema);
  return updatePreferences(db, actor, patch);
});
