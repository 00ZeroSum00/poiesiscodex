import { authedRoute } from "@/server/http/api.ts";
import { aiStatus } from "@/server/services/ai/connections.ts";

/** What this server allows: cloud switch, test provider, key present, local endpoints. */
export const GET = authedRoute(({ actor }) => Promise.resolve(aiStatus(actor)));
