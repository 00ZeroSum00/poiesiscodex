// Playwright web server: recreate the disposable E2E database, then run the production
// standalone server on 127.0.0.1:3211 (3221–3224 for a part). `pnpm test:e2e` builds first.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { quietEnv } from "../../scripts/lib/env.ts";
import { recreateAndMigrate, testDatabaseUrl } from "../support/test-database.ts";
import { E2E_ASSETS, E2E_DATABASE, E2E_ORIGIN, E2E_PORT } from "./env.ts";

const databaseUrl = testDatabaseUrl(E2E_DATABASE);
await recreateAndMigrate(databaseUrl);

const child = spawn(process.execPath, ["server.js"], {
  cwd: ".next/standalone",
  stdio: "inherit",
  env: quietEnv({
    NODE_ENV: "production",
    PORT: String(E2E_PORT),
    HOSTNAME: "127.0.0.1",
    DATABASE_URL: databaseUrl,
    APP_URL: E2E_ORIGIN,
    // A throwaway secret per run: E2E sessions never share the dev secret.
    SESSION_SECRET: randomBytes(32).toString("base64url"),
    ASSET_ROOT: `../../${E2E_ASSETS}`,
    LOG_LEVEL: "warn",
    // AI (Phase 7): the deterministic test provider only; nothing real is reachable. Port 9
    // on loopback is closed, so a connection there plays an unavailable provider.
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64url"),
    AI_MOCK: "on",
    AI_LOCAL_ENDPOINTS: "http://127.0.0.1:9",
    OLLAMA_BASE_URL: "",
    ALLOW_CLOUD_AI: "false",
    LOCAL_AI_CONCURRENCY: "1",
  }),
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
