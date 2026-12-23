import { ERROR_STATUS, type ErrorCode } from "@/shared/api/errors.ts";

/** An expected failure that maps to an error envelope. Messages are shown to the owner. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;
  readonly headers: Record<string, string>;

  constructor(
    code: ErrorCode,
    message: string,
    options: { details?: unknown; headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = options.details;
    this.headers = options.headers ?? {};
  }
}

/** Inaccessible and missing objects look identical, so existence never leaks (FND-009). */
export function notFound(): ApiError {
  return new ApiError("not_found", "Not found.");
}

export function versionConflict(currentVersion: number): ApiError {
  return new ApiError(
    "version_conflict",
    "This was changed somewhere else. Reload to see the latest version; your edit was not applied.",
    { details: { currentVersion } },
  );
}

// PostgreSQL "undefined_table" / "undefined_column", as Prisma reports them (P2021/P2022)
// or as the driver does. Seen when the app is newer than the database (ADR-077).
const OUTDATED_PRISMA = new Set(["P2021", "P2022"]);
const OUTDATED_PG = new Set(["42P01", "42703"]);

export function isOutdatedDatabase(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth++) {
    if (typeof current !== "object") return false;
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && (OUTDATED_PRISMA.has(code) || OUTDATED_PG.has(code))) {
      return true;
    }
    const meta = (
      current as { meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } } }
    ).meta;
    const original = meta?.driverAdapterError?.cause?.originalCode;
    if (typeof original === "string" && OUTDATED_PG.has(original)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** A write failed because the disk (or the user's disk quota) is full: ENOSPC / EDQUOT. */
export function isDiskFull(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth++) {
    if (typeof current !== "object") return false;
    const code = (current as { code?: unknown }).code;
    if (code === "ENOSPC" || code === "EDQUOT") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export function diskFull(): ApiError {
  return new ApiError(
    "insufficient_storage",
    "The server's disk is full, so this file wasn't stored. Free some space on that drive and try again. Nothing else was changed.",
    { details: { reason: "disk_full" } },
  );
}

export function outdatedDatabase(): ApiError {
  return new ApiError(
    "database_outdated",
    "The database needs updating. Stop PoiesisCodex, run `pnpm db:migrate`, then start it again.",
  );
}
