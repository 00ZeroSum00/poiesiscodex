import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { setPersonaModel } from "@/server/services/ai/personas.ts";
import { personaModelUpdateSchema } from "@/shared/schemas/personas.ts";

/** Sets or clears the model a persona prefers (owner only). */
export const PUT = authedRoute(async ({ req, actor, requestId }) =>
  setPersonaModel(db, actor, await readJson(req, personaModelUpdateSchema), { requestId }),
);
