import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { getNovelHistory } from "@/server/services/history/history.ts";

/** History and storage for one novel (ADR-112). */
export const GET = authedRoute(async ({ actor, params }) =>
  getNovelHistory(db, actor, idParam(params, "novelId")),
);
