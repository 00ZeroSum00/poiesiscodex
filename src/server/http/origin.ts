import "server-only";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase());
}

/**
 * CSRF defence for state-changing requests (FND-007), used together with SameSite=Lax
 * cookies. Browsers always send Origin on cross-origin and same-origin fetch/XHR POSTs; a
 * request without Origin is accepted only if Fetch Metadata says it is same-origin.
 */
export function isAllowedOrigin(headers: Headers, expectedOrigin: string): boolean {
  const origin = headers.get("origin");
  if (origin !== null) return origin === expectedOrigin;
  return headers.get("sec-fetch-site") === "same-origin";
}
