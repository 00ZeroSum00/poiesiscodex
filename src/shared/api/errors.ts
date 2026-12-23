// Error codes shared by server and browser (MP§7, FND-011).
export const ERROR_STATUS = {
  invalid_request: 400,
  unauthenticated: 401,
  forbidden_origin: 403,
  not_found: 404,
  version_conflict: 409,
  conflict: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
  internal_error: 500,
  /** An AI provider could not be reached or refused the request (Phase 7). */
  provider_failed: 502,
  unavailable: 503,
  database_outdated: 503,
  /** The server's disk is full, so a file couldn't be stored (P16-05). */
  insufficient_storage: 507,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    details?: unknown;
  };
}

export function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const error = value.error;
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  );
}
