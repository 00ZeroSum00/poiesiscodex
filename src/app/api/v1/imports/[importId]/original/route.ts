import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { importOriginal } from "@/server/services/import/import.ts";

/** The original imported file, exactly as uploaded (never shown inline). */
export const GET = authedRoute(async ({ actor, params }) => {
  const file = await importOriginal(db, actor, idParam(params, "importId"));
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
});
