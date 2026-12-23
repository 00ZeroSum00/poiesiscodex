import "server-only";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { ProviderError, categoryForStatus } from "@/server/ai/errors.ts";
import { classifyAddress, type AddressClass } from "@/server/ai/net/address.ts";
import { serverEnv } from "@/server/env.ts";

// The only way the server talks to an AI provider (ADR-012, ADR-081). Each request:
//   1. checks the URL (http/https, no credentials, path from adapter code only);
//   2. resolves the host once, classifies every address and pins the one it connects to,
//      so a second DNS answer (rebinding) cannot change the target;
//   3. allows loopback/private addresses only for approved local endpoints and public
//      addresses only for consented cloud connections over HTTPS;
//   4. follows no redirects, forwards no caller headers or cookies, and enforces connect,
//      idle and total timeouts and a size cap.

export interface NetworkPolicy {
  /** Origins allowed to resolve to loopback or private addresses. */
  localEndpoints: ReadonlySet<string>;
  allowCloud: boolean;
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;

const defaultResolver: Resolver = async (host) => dnsLookup(host, { all: true, order: "verbatim" });

/** Normalises an origin: lower-case host, explicit default port. */
export function originOf(url: URL): string {
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return `${url.protocol}//${url.hostname.toLowerCase()}:${port}`;
}

export function policyFromEnv(): NetworkPolicy {
  const env = serverEnv();
  const localEndpoints = new Set<string>();
  for (const item of env.AI_LOCAL_ENDPOINTS.split(",")) {
    const value = item.trim();
    if (!value) continue;
    try {
      localEndpoints.add(originOf(new URL(value)));
    } catch {
      // An invalid entry is ignored (it can only make the list stricter).
    }
  }
  return { localEndpoints, allowCloud: env.ALLOW_CLOUD_AI === "true" };
}

/**
 * Validates and normalises a base URL entered by the owner: http(s), no credentials,
 * no query or fragment, no trailing slash. Throws ProviderError("policy").
 */
export function normaliseBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ProviderError("policy", "Enter a full address such as http://127.0.0.1:11434.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProviderError("policy", "Only http and https addresses are supported.");
  }
  if (url.username || url.password) {
    throw new ProviderError("policy", "Put the API key in its own field, not in the address.");
  }
  if (url.search || url.hash) {
    throw new ProviderError("policy", "The address cannot contain ? or #.");
  }
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path}`;
}

export interface Target {
  location: "local" | "cloud";
  address: string;
  family: 4 | 6;
}

/** Resolves and checks where a base URL would connect (ADR-081). */
export async function resolveTarget(
  baseUrl: string,
  options: { policy?: NetworkPolicy; resolver?: Resolver; cloudConsent?: boolean } = {},
): Promise<Target> {
  const policy = options.policy ?? policyFromEnv();
  const url = new URL(normaliseBaseUrl(baseUrl));
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let answers: { address: string; family: number }[];
  if (isIP(host)) {
    answers = [{ address: host, family: isIP(host) }];
  } else {
    try {
      answers = await (options.resolver ?? defaultResolver)(host);
    } catch {
      throw new ProviderError("unreachable", "The host name could not be resolved.");
    }
  }
  if (answers.length === 0) {
    throw new ProviderError("unreachable", "The host name could not be resolved.");
  }
  const classes = answers.map((answer) => classifyAddress(answer.address));
  if (classes.includes("refused")) {
    throw new ProviderError("policy", "It points at a reserved or link-local address.");
  }
  const isLocal = (c: AddressClass) => c === "loopback" || c === "private";
  const allLocal = classes.every(isLocal);
  const anyLocal = classes.some(isLocal);
  if (anyLocal && !allLocal) {
    throw new ProviderError("policy", "It resolves to both local and public addresses.");
  }
  const first = answers[0];
  if (!first) throw new ProviderError("unreachable");
  const pinned = { address: first.address, family: first.family === 6 ? 6 : 4 } as const;
  if (allLocal) {
    if (!policy.localEndpoints.has(originOf(url))) {
      throw new ProviderError(
        "policy",
        `Local addresses must be listed in AI_LOCAL_ENDPOINTS (${originOf(url)} is not).`,
      );
    }
    return { location: "local", ...pinned };
  }
  if (!policy.allowCloud) throw new ProviderError("cloud_disabled");
  if (url.protocol !== "https:") {
    throw new ProviderError("policy", "Cloud addresses must use https.");
  }
  if (options.cloudConsent === false) throw new ProviderError("consent_required");
  return { location: "cloud", ...pinned };
}

export interface SafeRequest {
  baseUrl: string;
  /** Path below the base URL, written by adapter code (never taken from a request). */
  path: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
  /** Total time for the whole exchange. */
  timeoutMs?: number;
  /** Silence allowed between bytes (also covers a slow start). */
  idleMs?: number;
  connectMs?: number;
  maxBytes?: number;
  cloudConsent?: boolean;
  policy?: NetworkPolicy;
  resolver?: Resolver;
}

export interface SafeResponse {
  status: number;
  location: "local" | "cloud";
  headers: http.IncomingHttpHeaders;
  /** Body chunks; throws ProviderError on timeout, cancel or size cap. */
  chunks(): AsyncIterable<Buffer>;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

const DEFAULTS = { timeoutMs: 300_000, idleMs: 60_000, connectMs: 5_000, maxBytes: 8 << 20 };

/** Rejects with a ProviderError; a non-2xx status is returned, not thrown (except 3xx). */
export async function safeFetch(request: SafeRequest): Promise<SafeResponse> {
  if (
    !request.path.startsWith("/") ||
    request.path.startsWith("//") ||
    request.path.includes("..")
  ) {
    throw new ProviderError("policy");
  }
  const target = await resolveTarget(request.baseUrl, {
    ...(request.policy ? { policy: request.policy } : {}),
    ...(request.resolver ? { resolver: request.resolver } : {}),
    ...(request.cloudConsent === undefined ? {} : { cloudConsent: request.cloudConsent }),
  });
  const base = new URL(normaliseBaseUrl(request.baseUrl));
  // Join as text, then insist on the same origin: "//host/…" must never change the target.
  const prefix = base.pathname.replace(/\/+$/, "");
  const url = new URL(`${base.origin}${prefix}${request.path}`);
  if (url.origin !== base.origin) throw new ProviderError("policy");
  const limits = {
    timeoutMs: request.timeoutMs ?? DEFAULTS.timeoutMs,
    idleMs: request.idleMs ?? DEFAULTS.idleMs,
    connectMs: request.connectMs ?? DEFAULTS.connectMs,
    maxBytes: request.maxBytes ?? DEFAULTS.maxBytes,
  };
  const payload =
    request.body === undefined ? undefined : Buffer.from(JSON.stringify(request.body), "utf8");
  const headers: Record<string, string> = {
    accept: "application/json, application/x-ndjson, text/event-stream",
    "accept-encoding": "identity",
    "user-agent": "PoiesisCodex",
    ...(request.headers ?? {}),
    ...(payload
      ? { "content-type": "application/json", "content-length": String(payload.length) }
      : {}),
  };

  // Every DNS question during this request gets the address checked above.
  const pinnedLookup: LookupFunction = (_host, options, callback) => {
    if (options.all) {
      (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
        { address: target.address, family: target.family },
      ]);
    } else {
      callback(null, target.address, target.family);
    }
  };

  const controller = new AbortController();
  let failure: ProviderError | null = null;
  const fail = (error: ProviderError) => {
    failure ??= error;
    controller.abort();
  };
  const onCallerAbort = () => {
    fail(new ProviderError("canceled"));
  };
  if (request.signal?.aborted) throw new ProviderError("canceled");
  request.signal?.addEventListener("abort", onCallerAbort, { once: true });
  const total = setTimeout(() => {
    fail(new ProviderError("timeout"));
  }, limits.timeoutMs);
  const cleanup = () => {
    clearTimeout(total);
    request.signal?.removeEventListener("abort", onCallerAbort);
  };

  const transport = url.protocol === "https:" ? https : http;
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: request.method ?? "GET",
        headers,
        lookup: pinnedLookup,
        signal: controller.signal,
        agent: false,
        ...(url.protocol === "https:" ? { rejectUnauthorized: true } : {}),
      },
      resolve,
    );
    const connect = setTimeout(() => {
      fail(new ProviderError("timeout", "Could not connect."));
    }, limits.connectMs);
    req.on("socket", (socket) => {
      socket.once(url.protocol === "https:" ? "secureConnect" : "connect", () => {
        clearTimeout(connect);
      });
    });
    req.setTimeout(limits.idleMs, () => {
      fail(new ProviderError("timeout"));
    });
    req.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(connect);
      reject(failure ?? networkError(error));
    });
    req.on("response", () => {
      clearTimeout(connect);
    });
    if (payload) req.write(payload);
    req.end();
  }).catch((error: unknown) => {
    cleanup();
    throw error instanceof ProviderError ? error : new ProviderError("unreachable");
  });

  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400) {
    response.destroy();
    cleanup();
    throw new ProviderError("redirect", undefined, status);
  }

  async function* chunks(): AsyncIterable<Buffer> {
    let bytes = 0;
    try {
      for await (const chunk of response) {
        const buffer = chunk as Buffer;
        bytes += buffer.length;
        if (bytes > limits.maxBytes) {
          fail(new ProviderError("too_large"));
          break;
        }
        yield buffer;
      }
    } catch (error) {
      throw failure ?? networkError(error as NodeJS.ErrnoException);
    } finally {
      response.destroy();
      cleanup();
    }
    if (failure) throw failure;
    if (!response.complete) throw new ProviderError("unreachable", "The connection closed early.");
  }

  const text = async () => {
    const parts: Buffer[] = [];
    for await (const chunk of chunks()) parts.push(chunk);
    return Buffer.concat(parts).toString("utf8");
  };

  return {
    status,
    location: target.location,
    headers: response.headers,
    chunks,
    text,
    json: async () => {
      const body = await text();
      try {
        return JSON.parse(body) as unknown;
      } catch {
        throw new ProviderError("bad_response", undefined, status);
      }
    },
  };
}

function networkError(error: NodeJS.ErrnoException): ProviderError {
  if (error instanceof ProviderError) return error;
  switch (error.code) {
    case "ETIMEDOUT":
    case "ESOCKETTIMEDOUT":
      return new ProviderError("timeout");
    case "ABORT_ERR":
      return new ProviderError("canceled");
    case "CERT_HAS_EXPIRED":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return new ProviderError("policy", "The provider's TLS certificate is not trusted.");
    default:
      return new ProviderError("unreachable");
  }
}

/** Throws a categorised ProviderError for a non-2xx response, with a redacted detail. */
export async function assertOk(response: SafeResponse): Promise<void> {
  if (response.status >= 200 && response.status < 300) return;
  let detail = "";
  try {
    const body = await response.text();
    const parsed = JSON.parse(body) as { error?: unknown };
    const error = parsed.error;
    detail =
      typeof error === "string"
        ? error
        : typeof error === "object" && error !== null && "message" in error
          ? String(error.message)
          : "";
  } catch {
    // No readable detail.
  }
  throw new ProviderError(categoryForStatus(response.status), detail, response.status);
}
