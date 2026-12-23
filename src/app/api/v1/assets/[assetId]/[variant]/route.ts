import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { notFound } from "@/server/http/errors.ts";
import { readAssetVariant } from "@/server/services/assets/covers.ts";
import { isVariant } from "@/server/services/assets/storage.ts";

// Authenticated asset download (FND-021). Assets never change after they are created (a
// new crop is a new asset), so the response can be cached privately for a long time.
export const GET = authedRoute(async ({ req, actor, params }) => {
  const assetId = idParam(params, "assetId");
  const variant = params["variant"] ?? "";
  if (!isVariant(variant)) throw notFound();
  const { data, sha256 } = await readAssetVariant(db, actor, assetId, variant);
  const etag = `"${sha256.slice(0, 32)}-${variant}"`;
  const headers = {
    "content-type": "image/webp",
    "cache-control": "private, max-age=31536000, immutable",
    etag,
    "content-disposition": `inline; filename="${variant}.webp"`,
    "x-content-type-options": "nosniff",
  };
  if (req.headers.get("if-none-match") === etag)
    return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(data), { status: 200, headers });
});
