import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { purgePart } from "@/server/services/history/purge.ts";
import { purgeRequestSchema } from "@/shared/schemas/purge.ts";

export const POST = authedRoute(async ({ req, actor, requestId }) =>
  purgePart(db, actor, await readJson(req, purgeRequestSchema), { requestId }),
);
