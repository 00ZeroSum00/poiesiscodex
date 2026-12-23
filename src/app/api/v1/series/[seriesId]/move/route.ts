import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { moveSeries } from "@/server/services/library/series.ts";
import { libraryMoveSchema } from "@/shared/schemas/library.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  moveSeries(db, actor, idParam(params, "seriesId"), await readJson(req, libraryMoveSchema), {
    requestId,
  }),
);
