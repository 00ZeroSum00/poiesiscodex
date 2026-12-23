import { db } from "@/server/db/client.ts";
import { authedRoute, readQuery } from "@/server/http/api.ts";
import { search } from "@/server/services/search/search.ts";
import { searchQuerySchema } from "@/shared/schemas/search.ts";

// GET /api/v1/search?q=&scope=novel|series|library&novelId=&seriesId= (PLN-012, ADR-073).
export const GET = authedRoute(async ({ req, actor }) =>
  search(db, actor, readQuery(req, searchQuerySchema)),
);
