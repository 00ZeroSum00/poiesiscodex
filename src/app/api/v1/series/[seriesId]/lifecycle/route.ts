import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { changeSeriesLifecycle } from "@/server/services/library/series.ts";
import { lifecycleSchema } from "@/shared/schemas/library.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  changeSeriesLifecycle(
    db,
    actor,
    idParam(params, "seriesId"),
    await readJson(req, lifecycleSchema),
    {
      requestId,
    },
  ),
);
