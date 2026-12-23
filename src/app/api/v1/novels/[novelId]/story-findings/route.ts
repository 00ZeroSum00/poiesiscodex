import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { listFindings } from "@/server/services/checks/findings.ts";

/** Possible contradictions found in the novel, in story order. */
export const GET = authedRoute(async ({ actor, params }) =>
  listFindings(db, actor, idParam(params, "novelId")),
);
