import { isErrorEnvelope, type ErrorCode } from "@/shared/api/errors.ts";

export class ApiClientError extends Error {
  readonly code: ErrorCode | "network_error";
  readonly status: number;
  readonly details: unknown;
  readonly requestId: string | undefined;

  constructor(
    code: ErrorCode | "network_error",
    message: string,
    status: number,
    details?: unknown,
    requestId?: string,
  ) {
    super(message);
    this.name = "ApiClientError";
    this.code = code;
    this.status = status;
    this.details = details;
    this.requestId = requestId;
  }
}

/** Same-origin JSON call to /api/v1. Throws ApiClientError with the server's envelope. */
export async function apiFetch<T>(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    signal?: AbortSignal;
    headers?: Record<string, string>;
    /** Let the request finish even if the page is reloaded or closed (small bodies only). */
    keepalive?: boolean;
  } = {},
): Promise<T> {
  let response: Response;
  const isForm = init.body instanceof FormData;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.body === undefined || isForm ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
      body:
        init.body === undefined
          ? null
          : isForm
            ? (init.body as FormData)
            : JSON.stringify(init.body),
      credentials: "same-origin",
      cache: "no-store",
      ...(init.keepalive ? { keepalive: true } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
    });
  } catch {
    throw new ApiClientError("network_error", "Can't reach the PoiesisCodex server.", 0);
  }
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (isErrorEnvelope(data)) {
      throw new ApiClientError(
        data.error.code,
        data.error.message,
        response.status,
        data.error.details,
        data.error.requestId,
      );
    }
    throw new ApiClientError("internal_error", "Unexpected server response.", response.status);
  }
  return data as T;
}

/** The `details.reason` of a 409 conflict, when the server gave one. */
export function conflictReason(error: unknown): string | null {
  if (!(error instanceof ApiClientError) || error.code !== "conflict") return null;
  const details = error.details;
  if (typeof details !== "object" || details === null) return null;
  const reason = (details as { reason?: unknown }).reason;
  return typeof reason === "string" ? reason : null;
}

/** A readable message for any thrown value. */
export function errorMessage(error: unknown, fallback = "Something went wrong."): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** A fresh Idempotency-Key for one create attempt (retries of the same attempt reuse it). */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
