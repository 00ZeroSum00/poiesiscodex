import { authedRoute, idParam } from "@/server/http/api.ts";
import { streamRun } from "@/server/services/ai/runs.ts";

// Never cached or pre-rendered: a live event stream.
export const dynamic = "force-dynamic";

/** Server-Sent Events: a snapshot, then text and status until the run ends (ADR-083). */
export const GET = authedRoute(async ({ req, actor, params }) =>
  streamRun(actor, idParam(params, "runId"), req.signal),
);
