import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { updateModel } from "@/server/services/ai/models.ts";
import { modelUpdateSchema } from "@/shared/schemas/ai.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateModel(actor, idParam(params, "modelId"), await readJson(req, modelUpdateSchema), {
    requestId,
  }),
);
