import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { researchPassages } from "@/server/services/research/library.ts";
import { researchPassagesQuerySchema } from "@/shared/schemas/research.ts";

/** The extracted text in reading order, for the reader view. */
export const GET = authedRoute(async ({ req, actor, params }) =>
  researchPassages(
    db,
    actor,
    idParam(params, "researchDocumentId"),
    readQuery(req, researchPassagesQuerySchema),
  ),
);
