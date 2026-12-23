import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { reextractResearch } from "@/server/services/research/library.ts";

/** Reads the document's text again in the background. */
export const POST = authedRoute(async ({ actor, params, requestId }) =>
  reextractResearch(db, actor, idParam(params, "researchDocumentId"), { requestId }),
);
