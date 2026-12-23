import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { exportSnippet } from "@/server/services/codex/snippets.ts";
import { snippetExportQuerySchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ req, actor, params, requestId }) => {
  const { format } = readQuery(req, snippetExportQuerySchema);
  const file = await exportSnippet(db, actor, idParam(params, "snippetId"), format, { requestId });
  return new Response(file.body, {
    headers: {
      "content-type": file.mime,
      "content-disposition": `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "x-content-type-options": "nosniff",
    },
  });
});
