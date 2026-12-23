import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { exportManuscript } from "@/server/services/manuscript/export.ts";
import { exportQuerySchema } from "@/shared/schemas/manuscript.ts";

export const GET = authedRoute(async ({ req, actor, params, requestId }) => {
  const file = await exportManuscript(
    db,
    actor,
    idParam(params, "novelId"),
    readQuery(req, exportQuerySchema),
    requestId,
  );
  return new Response(typeof file.body === "string" ? file.body : new Uint8Array(file.body), {
    headers: {
      "content-type": file.contentType,
      "content-disposition": `attachment; filename="${file.fileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "x-content-type-options": "nosniff",
    },
  });
});
