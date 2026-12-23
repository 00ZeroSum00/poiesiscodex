import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { getSeries, purgeSeries, updateSeries } from "@/server/services/library/series.ts";
import { purgeSchema, seriesUpdateSchema } from "@/shared/schemas/library.ts";

export const GET = authedRoute(({ actor, params }) =>
  getSeries(db, actor, idParam(params, "seriesId")),
);

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateSeries(db, actor, idParam(params, "seriesId"), await readJson(req, seriesUpdateSchema), {
    requestId,
  }),
);

export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  await purgeSeries(db, actor, idParam(params, "seriesId"), await readJson(req, purgeSchema), {
    requestId,
  });
  return new Response(null, { status: 204 });
});
