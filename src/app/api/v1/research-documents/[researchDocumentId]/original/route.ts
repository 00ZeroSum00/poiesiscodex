import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { researchOriginal } from "@/server/services/research/library.ts";

/**
 * The uploaded file exactly as it was, only ever as a download (ADR-123): never shown inline,
 * so a PDF's scripts or an HTML file's markup never run in the app's origin.
 */
export const GET = authedRoute(async ({ actor, params }) => {
  const file = await researchOriginal(db, actor, idParam(params, "researchDocumentId"));
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "cache-control": "private, no-store",
    },
  });
});
