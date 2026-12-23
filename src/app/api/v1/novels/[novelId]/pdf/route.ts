import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { requestPdf } from "@/server/services/manuscript/pdf-export.ts";
import { pdfRequestSchema } from "@/shared/schemas/manuscript.ts";

/** Starts making a PDF in the background (IO-009, ADR-146). */
export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    requestPdf(
      db,
      actor,
      idParam(params, "novelId"),
      await readJson(req, pdfRequestSchema),
      requestId,
    ),
  { maxBodyBytes: 4096 },
);
