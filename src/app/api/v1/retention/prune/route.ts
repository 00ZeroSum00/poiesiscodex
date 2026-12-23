import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { pruneNow } from "@/server/services/history/retention.ts";
import { pruneSchema } from "@/shared/schemas/history.ts";

/** Removes now what a confirmed preview showed (owner only, audited). */
export const POST = authedRoute(async ({ req, actor, requestId }) =>
  pruneNow(db, actor, await readJson(req, pruneSchema), { requestId }),
);
