import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { readPdfFile } from "@/server/services/manuscript/pdf-export.ts";

export const GET = authedRoute(async ({ actor, params }) => {
  const file = await readPdfFile(
    db,
    actor,
    idParam(params, "novelId"),
    idParam(params, "exportId"),
  );
  return new Response(file.data, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${file.fileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
});
