import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/server/auth/auth.ts";
import { appOrigin } from "@/server/env.ts";
import { isAllowedOrigin } from "@/server/http/origin.ts";

// Better Auth endpoints (sign-in, sign-out, session). Better Auth checks origins itself for
// cookie-bearing requests; we also apply our own origin rule to every POST so sign-in is
// covered too (FND-007).
const handlers = toNextJsHandler(auth);

export const GET = handlers.GET;

export async function POST(req: Request): Promise<Response> {
  if (!isAllowedOrigin(req.headers, appOrigin())) {
    return Response.json(
      { error: { code: "forbidden_origin", message: "Request origin not allowed." } },
      { status: 403 },
    );
  }
  return handlers.POST(req);
}
