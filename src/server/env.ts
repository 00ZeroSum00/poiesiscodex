import "server-only";
import { z } from "zod";
import type { Edition } from "@/shared/system/edition.ts";

// Server configuration, validated once. Secrets live only here and are never sent to the
// browser or written to logs.
const placeholder = "__generated_by_setup__";
const secret = z
  .string()
  .min(32, "must be at least 32 characters; run pnpm setup:env")
  .refine((value) => !value.includes(placeholder), "still has the .env.example placeholder");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.url(),
  DATABASE_URL: z
    .string()
    .startsWith("postgresql://")
    .refine((value) => !value.includes(placeholder), "still has the .env.example placeholder"),
  SESSION_SECRET: secret,
  ASSET_ROOT: z.string().min(1).default("./data/assets"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** In-process background job worker (ADR-035). "off" for tests and one-off tools. */
  JOB_WORKER: z.enum(["on", "off"]).default("on"),
  /** Envelope key for provider secrets (ADR-080): 32 random bytes, base64url. */
  DATA_ENCRYPTION_KEY: z
    .string()
    .refine((value) => !value.includes(placeholder), "still has the .env.example placeholder")
    .refine(
      (value) => Buffer.from(value, "base64url").length === 32,
      "must be 32 random bytes in base64url; run pnpm setup:env",
    )
    .optional(),
  /** Suggested address for a new Ollama connection (nothing connects until the owner adds one). */
  OLLAMA_BASE_URL: z.preprocess(blankToUndefined, z.url().optional()),
  /** Generations at a time for local connections unless a connection says otherwise. */
  LOCAL_AI_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  /** Cloud master switch (ADR-081). Off: connections to public addresses are refused. */
  ALLOW_CLOUD_AI: z.enum(["true", "false"]).default("false"),
  /**
   * Origins that may resolve to loopback or private addresses (ADR-081). Anything local that
   * is not listed is refused, so the gateway cannot be pointed at other services on the host.
   */
  AI_LOCAL_ENDPOINTS: z
    .string()
    .default("http://127.0.0.1:11434,http://localhost:11434,http://host.docker.internal:11434"),
  /** Set by the program for Windows (ADR-157). */
  POIESIS_EDITION: z.enum(["server", "windows"]).default("server"),
  /** The deterministic test provider (ADR-082). Only for automated tests. */
  AI_MOCK: z.enum(["on", "off"]).default("off"),
});

function blankToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

export type ServerEnv = z.infer<typeof envSchema>;

let cached: ServerEnv | undefined;

/** Validates a configuration object; throws with variable names and reasons, never values. */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    // Report variable names and reasons only; never echo values.
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid server configuration: ${problems}`);
  }
  return parsed.data;
}

export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}

/** Read by the root layout, which must also render when the configuration is not valid. */
export function edition(): Edition {
  return process.env.POIESIS_EDITION === "windows" ? "windows" : "server";
}

export function appOrigin(): string {
  return new URL(serverEnv().APP_URL).origin;
}
