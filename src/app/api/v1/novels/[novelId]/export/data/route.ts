import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { exportProjectData } from "@/server/services/export/project-data.ts";
import { projectDataQuerySchema } from "@/shared/schemas/project-data.ts";

/** Codex, snippets, own chats and metadata as files or one ZIP (IO-008, ADR-110). */
export const GET = authedRoute(async ({ req, actor, params, requestId }) => {
  const file = await exportProjectData(
    db,
    actor,
    idParam(params, "novelId"),
    readQuery(req, projectDataQuerySchema),
    { requestId },
  );
  return new Response(typeof file.body === "string" ? file.body : new Uint8Array(file.body), {
    headers: {
      "content-type": file.contentType,
      "content-disposition": `attachment; filename="${file.fileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
});
