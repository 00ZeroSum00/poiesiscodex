// Shared by the server and `scripts/owner-setup-token.ts` / `owner-reset-password.ts`, so it must not import
// "server-only" or anything else that only works inside Next.js.
import { createHash, randomBytes } from "node:crypto";

export const SETUP_TOKEN_TTL_MINUTES = 30;

/** 32 random bytes, base64url: 43 characters, ~256 bits of entropy. */
export function generateSetupToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Only this hash is stored, so a database copy cannot be used to complete setup. */
export function hashSetupToken(token: string): string {
  return createHash("sha256").update(`poiesis-owner-setup:${token.trim()}`).digest("hex");
}

/** The `Verification` row that holds the one outstanding owner password reset (ADR-142). */
export const PASSWORD_RESET_IDENTIFIER = "poiesis-owner-password-reset";
export const PASSWORD_RESET_TTL_MINUTES = 30;

/** Its own prefix, so a setup token can never be used as a reset token or the other way. */
export function hashResetToken(token: string): string {
  return createHash("sha256").update(`poiesis-owner-reset:${token.trim()}`).digest("hex");
}
