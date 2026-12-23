import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { getRetention, setRetention } from "@/server/services/history/retention.ts";
import { retentionUpdateSchema } from "@/shared/schemas/history.ts";

/** The workspace's revision retention rule (ADR-111). */
export const GET = authedRoute(async ({ actor }) => getRetention(db, actor));

export const PUT = authedRoute(async ({ req, actor, requestId }) =>
  setRetention(db, actor, await readJson(req, retentionUpdateSchema), { requestId }),
);
