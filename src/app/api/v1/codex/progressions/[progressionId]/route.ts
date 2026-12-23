import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { updateProgression } from "@/server/services/codex/progressions.ts";
import { progressionUpdateSchema } from "@/shared/schemas/codex.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateProgression(
    db,
    actor,
    idParam(params, "progressionId"),
    await readJson(req, progressionUpdateSchema),
    { requestId },
  ),
);
