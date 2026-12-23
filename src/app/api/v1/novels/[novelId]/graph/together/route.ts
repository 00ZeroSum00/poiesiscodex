import { z } from "zod";
import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { togetherScenes } from "@/server/services/codex/together.ts";

const query = z.strictObject({ a: z.uuid(), b: z.uuid() });

// GET /api/v1/novels/:novelId/graph/together?a=&b= — the scenes of this novel where two
// shown entries both appear, with excerpts (P17-05, ADR-139). Computed, never stored. Access
// to the novel is checked before the query (another workspace gets 404, never 400).
export const GET = authedRoute(async ({ req, actor, params }) =>
  togetherScenes(db, actor, idParam(params, "novelId"), () => {
    const { a, b } = readQuery(req, query);
    return { a: a.toLowerCase(), b: b.toLowerCase() };
  }),
);
