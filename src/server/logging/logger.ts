import "server-only";
import pino from "pino";

// Structured, content-free logs (FND-012). Never log request bodies, manuscript text,
// prompts, passwords, tokens or cookies. Redaction is a safety net, not permission to log
// sensitive objects.
export const REDACT_PATHS = [
  "password",
  "*.password",
  "newPassword",
  "*.newPassword",
  "token",
  "*.token",
  "setupToken",
  "*.setupToken",
  "secret",
  "*.secret",
  "authorization",
  "*.authorization",
  "cookie",
  "*.cookie",
  "headers.cookie",
  "headers.authorization",
  "req.headers.cookie",
  "req.headers.authorization",
  "content",
  "*.content",
  "doc",
  "*.doc",
  "text",
  "*.text",
  "prompt",
  "*.prompt",
];

export function createLogger(
  level: string = process.env.LOG_LEVEL ?? "info",
  destination?: pino.DestinationStream,
): pino.Logger {
  const options: pino.LoggerOptions = {
    level,
    base: { app: "poiesiscodex" },
    redact: { paths: REDACT_PATHS, censor: "[redacted]" },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
  return destination ? pino(options, destination) : pino(options);
}

const globalForLogger = globalThis as unknown as { poiesisLogger?: pino.Logger };
export const logger: pino.Logger = globalForLogger.poiesisLogger ?? createLogger();
globalForLogger.poiesisLogger = logger;
