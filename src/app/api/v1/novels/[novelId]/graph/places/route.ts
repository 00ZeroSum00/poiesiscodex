import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { clearGraphPlaces, setGraphPlace } from "@/server/services/codex/graph-places.ts";
import { graphPlaceSchema } from "@/shared/schemas/graph.ts";

// Where the author put entries in World → Graph (P18-03, ADR-143).

/** Keeps, moves or lets go of one entry. */
export const PUT = authedRoute(
  async ({ req, actor, params }) =>
    setGraphPlace(db, actor, idParam(params, "novelId"), await readJson(req, graphPlaceSchema)),
  { maxBodyBytes: 4096 },
);

/** Reset layout: lets every entry go. */
export const DELETE = authedRoute(async ({ actor, params }) =>
  clearGraphPlaces(db, actor, idParam(params, "novelId")),
);
