import { db } from "@/server/db/client.ts";
import { serverEnv } from "@/server/env.ts";
import { readiness } from "@/server/health/checks.ts";

// Readiness (FND-010): 200 when ready or degraded (e.g. low disk warning), 503 otherwise.
export async function GET(): Promise<Response> {
  const result = await readiness(db, serverEnv().ASSET_ROOT);
  return Response.json(result, {
    status: result.status === "not_ready" ? 503 : 200,
    headers: { "cache-control": "no-store" },
  });
}
