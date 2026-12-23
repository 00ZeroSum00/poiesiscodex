import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { serverEnv } from "@/server/env.ts";

// Provider secrets at rest (ADR-080): AES-256-GCM with the deployment key, a random IV and
// additional data that binds each ciphertext to its workspace and connection, so a sealed
// value copied onto another row does not open. Format: "v1.<keyId>.<iv>.<tag>.<ciphertext>".

const VERSION = "v1";

export class SecretKeyMissing extends Error {
  constructor() {
    super("DATA_ENCRYPTION_KEY is not set");
  }
}
export class SecretUnreadable extends Error {
  constructor(reason: "other_key" | "damaged") {
    super(reason === "other_key" ? "sealed with another key" : "damaged");
  }
}

function keyBytes(key?: string): Buffer {
  const value = key ?? serverEnv().DATA_ENCRYPTION_KEY;
  if (!value) throw new SecretKeyMissing();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== 32) throw new SecretKeyMissing();
  return bytes;
}

/** First 8 bytes of SHA-256 of the key: tells "another key" apart from "damaged". */
export function keyFingerprint(key?: string): string {
  return createHash("sha256").update(keyBytes(key)).digest().subarray(0, 8).toString("base64url");
}

export interface SecretBinding {
  workspaceId: string;
  connectionId: string;
}

const aad = (binding: SecretBinding) =>
  Buffer.from(`poiesis:model-connection:${binding.workspaceId}:${binding.connectionId}`);

export function sealSecret(plain: string, binding: SecretBinding, key?: string): string {
  const bytes = keyBytes(key);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", bytes, iv);
  cipher.setAAD(aad(binding));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, keyFingerprint(key), iv, tag, body]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

export function openSecret(sealed: string, binding: SecretBinding, key?: string): string {
  const parts = sealed.split(".");
  if (parts.length !== 5 || parts[0] !== VERSION) throw new SecretUnreadable("damaged");
  const [, keyId = "", iv = "", tag = "", body = ""] = parts;
  if (keyId !== keyFingerprint(key)) throw new SecretUnreadable("other_key");
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyBytes(key), Buffer.from(iv, "base64url"));
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(body, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new SecretUnreadable("damaged");
  }
}
