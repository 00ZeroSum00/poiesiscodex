import { db } from "@/server/db/client.ts";
import { authedRoute, readJson, readQuery } from "@/server/http/api.ts";
import { createSeries, listSeries } from "@/server/services/library/series.ts";
import { libraryQuerySchema, seriesCreateSchema } from "@/shared/schemas/library.ts";

export const GET = authedRoute(({ req, actor }) =>
  listSeries(db, actor, readQuery(req, libraryQuerySchema)),
);

export const POST = authedRoute(
  async ({ req, actor, requestId }) => {
    const input = await readJson(req, seriesCreateSchema);
    return Response.json(await createSeries(db, actor, input, { requestId }), { status: 201 });
  },
  { idempotent: true },
);
