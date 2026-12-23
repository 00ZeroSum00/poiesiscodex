import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { resolveEntry } from "@/server/services/codex/progressions.ts";
import { resolveQuerySchema } from "@/shared/schemas/codex.ts";

/** The entry as it stands at a scene (CDX-014/015); never changes stored records. */
export const GET = authedRoute(async ({ req, actor, params }) => {
  const query = readQuery(req, resolveQuerySchema);
  return resolveEntry(
    db,
    actor,
    idParam(params, "entryId"),
    query.sceneId,
    query.inclusive === "1",
  );
});
