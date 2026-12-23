import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { reorderSeries } from "@/server/services/library/series.ts";
import { seriesOrderSchema } from "@/shared/schemas/library.ts";

/** Sets the series reading order (LIB-003). */
export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  reorderSeries(db, actor, idParam(params, "seriesId"), await readJson(req, seriesOrderSchema), {
    requestId,
  }),
);
