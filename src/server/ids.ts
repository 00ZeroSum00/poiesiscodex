import { randomUUID, randomUUIDv7 } from "node:crypto";

/** Time-ordered UUIDv7 primary key (ADR-011). Ordering semantics are never relied upon. */
export function newId(): string {
  return randomUUIDv7();
}

/** Opaque request identifier for logs and error envelopes. */
export function newRequestId(): string {
  return randomUUID();
}
