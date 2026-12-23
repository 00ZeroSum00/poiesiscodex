import "server-only";
import type { z } from "zod";
import { getActor } from "@/server/auth/session.ts";
import { appOrigin } from "@/server/env.ts";
import {
  ApiError,
  diskFull,
  isDiskFull,
  isOutdatedDatabase,
  outdatedDatabase,
} from "@/server/http/errors.ts";
import { withIdempotency } from "@/server/http/idempotency.ts";
import { isAllowedOrigin, isSafeMethod } from "@/server/http/origin.ts";
import { newRequestId } from "@/server/ids.ts";
import { logger } from "@/server/logging/logger.ts";
import type { Actor } from "@/server/permissions/index.ts";
import type { ErrorEnvelope } from "@/shared/api/errors.ts";

// Every /api/v1 route goes through `apiRoute` (FND-007, FND-009, FND-011): request ID,
// origin check on writes, JSON-only bodies with a size limit, session resolution, Zod
// validation and one error envelope. Handlers then call a domain service.

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

interface BaseContext {
  req: Request;
  requestId: string;
  params: Record<string, string>;
}
export interface PublicContext extends BaseContext {
  actor: Actor | null;
}
export interface AuthedContext extends BaseContext {
  actor: Actor;
}

interface RouteOptions {
  maxBodyBytes?: number;
  /** Body format for writes: JSON (default) or multipart/form-data (uploads). */
  body?: "json" | "multipart";
  /** Honour an Idempotency-Key header (creates). */
  idempotent?: boolean;
}

// Next passes `params` only to routes with dynamic segments; static routes get none, so
// both the context and its params are treated as optional.
type RouteParams = { params?: Promise<Record<string, string | string[]> | undefined> } | undefined;
type NextRouteHandler = (req: Request, route: RouteParams) => Promise<Response>;

export function json(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(data, init);
}

function errorResponse(error: ApiError, requestId: string): Response {
  const body: ErrorEnvelope = {
    error: {
      code: error.code,
      message: error.message,
      requestId,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  };
  return Response.json(body, { status: error.status, headers: error.headers });
}

/** Parses a JSON body against a schema; malformed JSON and invalid shapes become 400s. */
export async function readJson<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError("invalid_request", "The request body is not valid JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError("invalid_request", "Some fields are missing or invalid.", {
      details: {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      },
    });
  }
  return parsed.data;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A UUID route parameter. Anything else cannot name an object, so it is a 404. */
export function idParam(params: Record<string, string>, name: string): string {
  const value = params[name] ?? "";
  if (!UUID.test(value)) throw new ApiError("not_found", "Not found.");
  return value.toLowerCase();
}

/** Parses the query string against a schema (400 with field details when invalid). */
export function readQuery<T extends z.ZodType>(req: Request, schema: T): z.infer<T> {
  const params = new URL(req.url).searchParams;
  const raw: Record<string, string> = {};
  for (const [key, value] of params) raw[key] = value;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError("invalid_request", "Some query parameters are invalid.", {
      details: {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      },
    });
  }
  return parsed.data;
}

function preflight(req: Request, options: RouteOptions): void {
  if (isSafeMethod(req.method)) return;
  if (!isAllowedOrigin(req.headers, appOrigin())) {
    throw new ApiError("forbidden_origin", "Request origin not allowed.");
  }
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > (options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)) {
    throw new ApiError("payload_too_large", "The request is too large.");
  }
  const hasBody = length > 0 || req.headers.has("transfer-encoding");
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (options.body === "multipart") {
    if (!type.startsWith("multipart/form-data")) {
      throw new ApiError("unsupported_media_type", "Send the file as multipart/form-data.");
    }
    return;
  }
  if (hasBody && !type.startsWith("application/json")) {
    throw new ApiError("unsupported_media_type", "Send the request body as application/json.");
  }
}

/**
 * Reads a multipart body, stopping as soon as it exceeds `maxBytes` (a missing or false
 * Content-Length cannot make the server buffer an unbounded upload).
 */
export async function readMultipart(req: Request, maxBytes: number): Promise<FormData> {
  if (!req.body) throw new ApiError("invalid_request", "The request has no body.");
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ApiError("payload_too_large", "The request is too large.");
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks);
  try {
    return await new Response(body, {
      headers: { "content-type": req.headers.get("content-type") ?? "" },
    }).formData();
  } catch {
    throw new ApiError("invalid_request", "The upload could not be read.");
  }
}

function flattenParams(raw: Record<string, string | string[]> | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(raw ?? {}).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.join("/") : value,
    ]),
  );
}

function wrap(
  authMode: "required" | "public",
  options: RouteOptions,
  handler: (ctx: PublicContext) => Promise<unknown>,
): NextRouteHandler {
  return async (req, route) => {
    const requestId = newRequestId();
    const started = performance.now();
    const path = new URL(req.url).pathname;
    let userId: string | undefined;
    let response: Response;
    try {
      preflight(req, options);
      const actor = await getActor(req.headers);
      if (authMode === "required" && !actor) {
        throw new ApiError("unauthenticated", "Sign in to continue.");
      }
      userId = actor?.userId;
      const params = flattenParams(await route?.params);
      const run = async (): Promise<Response> => {
        const result = await handler({ req, requestId, params, actor });
        return result instanceof Response ? result : json(result);
      };
      response =
        options.idempotent && actor && req.method === "POST"
          ? await withIdempotency(req, actor.userId, path, run)
          : await run();
    } catch (error) {
      if (error instanceof ApiError) {
        response = errorResponse(error, requestId);
      } else if (isOutdatedDatabase(error)) {
        logger.error({ requestId, path }, "database schema is behind the app");
        response = errorResponse(outdatedDatabase(), requestId);
      } else if (isDiskFull(error)) {
        logger.error({ requestId, path }, "disk full while storing a file");
        response = errorResponse(diskFull(), requestId);
      } else {
        logger.error({ err: error, requestId, path }, "unhandled API error");
        response = errorResponse(
          new ApiError("internal_error", "Something went wrong on the server."),
          requestId,
        );
      }
    }
    const status = response.status;
    response.headers.set("x-request-id", requestId);
    // Handlers that serve immutable files set their own caching; everything else is no-store.
    if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
    logger.info(
      {
        requestId,
        method: req.method,
        path,
        status,
        userId,
        ms: Math.round(performance.now() - started),
      },
      "api",
    );
    return response;
  };
}

export function authedRoute(
  handler: (ctx: AuthedContext) => Promise<unknown>,
  options: RouteOptions = {},
): NextRouteHandler {
  return wrap("required", options, (ctx) => handler(ctx as AuthedContext));
}

export function publicRoute(
  handler: (ctx: PublicContext) => Promise<unknown>,
  options: RouteOptions = {},
): NextRouteHandler {
  return wrap("public", options, handler);
}
