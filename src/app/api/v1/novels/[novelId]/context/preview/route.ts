import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { previewContext } from "@/server/services/ai/context.ts";
import { contextRequestSchema } from "@/shared/schemas/context.ts";

/** Exactly what would be sent for a task, and why. Reads only; sends nothing. */
export const POST = authedRoute(async ({ req, actor, params }) =>
  previewContext(actor, idParam(params, "novelId"), await readJson(req, contextRequestSchema)),
);
