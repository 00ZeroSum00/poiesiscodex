import { db } from "@/server/db/client.ts";
import { authedRoute, readQuery } from "@/server/http/api.ts";
import { listPersonas } from "@/server/services/ai/personas.ts";
import { z } from "zod";

const querySchema = z.object({ novelId: z.uuid().optional() });

/** Personas to choose from (ADR-121): all readable ones, or those a novel can see. */
export const GET = authedRoute(async ({ req, actor }) => {
  const { novelId } = readQuery(req, querySchema);
  return listPersonas(db, actor, { novelId: novelId ?? null });
});
