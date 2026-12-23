import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { getPdf, removePdf } from "@/server/services/manuscript/pdf-export.ts";

/** How far a PDF is. */
export const GET = authedRoute(async ({ actor, params }) =>
  getPdf(db, actor, idParam(params, "novelId"), idParam(params, "exportId")),
);

/** Cancels it, or removes the finished file. */
export const DELETE = authedRoute(async ({ actor, params }) =>
  removePdf(db, actor, idParam(params, "novelId"), idParam(params, "exportId")),
);
