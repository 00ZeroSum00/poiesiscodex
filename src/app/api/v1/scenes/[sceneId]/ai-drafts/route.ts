import { authedRoute, idParam } from "@/server/http/api.ts";
import { listSceneDrafts } from "@/server/services/ai/runs.ts";

/** The author's undecided AI drafts for this scene, newest first. */
export const GET = authedRoute(async ({ actor, params }) =>
  listSceneDrafts(actor, idParam(params, "sceneId")),
);
