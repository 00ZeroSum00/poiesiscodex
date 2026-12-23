import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { getRevision } from "@/server/services/manuscript/revisions.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getRevision(db, actor, idParam(params, "revisionId")),
);
