import { authedRoute } from "@/server/http/api.ts";
import { listModels } from "@/server/services/ai/models.ts";

export const GET = authedRoute(async ({ actor }) => listModels(actor));
