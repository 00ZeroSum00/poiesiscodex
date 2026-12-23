import "server-only";

// Failure categories a provider call can end in (ADR-081/082). The message is written by
// us and safe to show; provider text is added only after redaction and truncation.

export const PROVIDER_ERROR_CATEGORIES = [
  "not_configured",
  "policy",
  "cloud_disabled",
  "consent_required",
  "unreachable",
  "timeout",
  "redirect",
  "auth",
  "not_found",
  "rate_limited",
  "too_large",
  "bad_response",
  "provider_error",
  "canceled",
  "interrupted",
] as const;
export type ProviderErrorCategory = (typeof PROVIDER_ERROR_CATEGORIES)[number];

const LABELS: Record<ProviderErrorCategory, string> = {
  not_configured: "The connection is not fully set up.",
  policy: "This address is not allowed for AI connections.",
  cloud_disabled: "Cloud AI is switched off on this server.",
  consent_required: "This cloud connection has not been approved for sending text.",
  unreachable: "The provider could not be reached.",
  timeout: "The provider did not answer in time.",
  redirect: "The provider tried to redirect the request; redirects are not followed.",
  auth: "The provider refused the API key.",
  not_found: "The provider does not have this model or address.",
  rate_limited: "The provider is busy or limiting requests.",
  too_large: "The provider's answer was too large.",
  bad_response: "The provider's answer could not be read.",
  provider_error: "The provider reported an error.",
  canceled: "Stopped.",
  interrupted: "Interrupted when the app stopped. It was not sent again.",
};

export class ProviderError extends Error {
  readonly category: ProviderErrorCategory;
  readonly status: number | undefined;
  constructor(category: ProviderErrorCategory, detail?: string, status?: number) {
    const clean = detail ? redact(detail) : "";
    super(clean ? `${LABELS[category]} ${clean}` : LABELS[category]);
    this.category = category;
    this.status = status;
  }
}

export function categoryLabel(category: ProviderErrorCategory): string {
  return LABELS[category];
}

/** Removes anything that looks like a key or a URL with credentials, then truncates. */
export function redact(text: string): string {
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/gi, "<url>@")
    .replace(/\b(sk|pk|rk|key|token)[-_][A-Za-z0-9_-]{8,}/gi, "<redacted>")
    .replace(/\bBearer\s+\S+/gi, "Bearer <redacted>")
    .replace(/[A-Za-z0-9+/_-]{40,}={0,2}/g, "<redacted>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/** Maps a provider HTTP status to a category. */
export function categoryForStatus(status: number): ProviderErrorCategory {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 408) return "timeout";
  if (status === 413) return "too_large";
  if (status === 429 || status === 503) return "rate_limited";
  if (status >= 300 && status < 400) return "redirect";
  return "provider_error";
}
