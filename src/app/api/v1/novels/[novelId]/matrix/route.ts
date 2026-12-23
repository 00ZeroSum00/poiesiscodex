import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { novelMatrix } from "@/server/services/codex/matrix.ts";

// GET /api/v1/novels/:novelId/matrix — entry presence per scene (PLN-008, ADR-074).
export const GET = authedRoute(async ({ actor, params }) =>
  novelMatrix(db, actor, idParam(params, "novelId")),
);
