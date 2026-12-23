import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { novelReview } from "@/server/services/review/review.ts";

/** Review workspace data (REV-001…007): reads only. */
export const GET = authedRoute(async ({ actor, params }) =>
  novelReview(db, actor, idParam(params, "novelId")),
);
