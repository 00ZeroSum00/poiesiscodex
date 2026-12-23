import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./tests/support/test-database.ts";

const src = fileURLToPath(new URL("./src", import.meta.url));
const serverOnlyStub = fileURLToPath(
  new URL("./tests/support/server-only-stub.ts", import.meta.url),
);

const shared = {
  resolve: { alias: { "@": src, "server-only": serverOnlyStub } },
};

export default defineConfig({
  test: {
    coverage: { provider: "v8", include: ["src/**"], reporter: ["text", "html"] },
    projects: [
      {
        ...shared,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        ...shared,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          // One disposable database, so files run one at a time.
          fileParallelism: false,
          globalSetup: ["tests/integration/global-setup.ts"],
          testTimeout: 30_000,
          hookTimeout: 60_000,
          env: {
            NODE_ENV: "test",
            DATABASE_URL: testDatabaseUrl("poiesis_test"),
            APP_URL: "http://localhost:3210",
            SESSION_SECRET: "integration-test-secret-not-used-anywhere-else-0123456789",
            ASSET_ROOT: "./data/test-assets",
            LOG_LEVEL: "silent",
            // A fixed test-only key (32 bytes of 0x07), never used outside tests.
            DATA_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc",
            AI_MOCK: "on",
            // Port 9 is closed (an unavailable provider); 39411/39412 are the fake Ollama and
            // OpenAI-compatible servers the AI tests start.
            AI_LOCAL_ENDPOINTS: "http://127.0.0.1:9,http://127.0.0.1:39411,http://127.0.0.1:39412",
            OLLAMA_BASE_URL: "",
            ALLOW_CLOUD_AI: "false",
            LOCAL_AI_CONCURRENCY: "1",
          },
        },
      },
      {
        ...shared,
        test: {
          name: "ops",
          include: ["tests/ops/**/*.test.ts"],
          environment: "node",
          fileParallelism: false,
          testTimeout: 240_000,
          hookTimeout: 120_000,
          env: {
            NODE_ENV: "test",
            DATABASE_URL: testDatabaseUrl("poiesis_ops_test"),
            APP_URL: "http://localhost:3210",
            SESSION_SECRET: "ops-test-secret-not-used-anywhere-else-0123456789abcdef",
            LOG_LEVEL: "silent",
          },
        },
      },
      {
        // Production operational rehearsal (P16-05). Opt-in only: `pnpm test:rehearsal`.
        // Builds and runs a throwaway poiesiscodex-rehearsal-* stack; about 25 minutes.
        ...shared,
        test: {
          name: "rehearsal",
          include: ["tests/rehearsal/operations.test.ts"],
          environment: "node",
          fileParallelism: false,
          testTimeout: 900_000,
          hookTimeout: 600_000,
          env: { LOG_LEVEL: "silent" },
        },
      },
      {
        // Upgrade rehearsal from the last release (P17-07). Opt-in only: `pnpm test:upgrade`.
        ...shared,
        test: {
          name: "upgrade",
          include: ["tests/rehearsal/upgrade.test.ts"],
          environment: "node",
          fileParallelism: false,
          testTimeout: 900_000,
          hookTimeout: 600_000,
          env: { LOG_LEVEL: "silent" },
        },
      },
      {
        // Performance benchmark (P16-06). Opt-in only: `pnpm test:benchmark`. Builds and runs
        // a throwaway poiesiscodex-rehearsal-bench* stack on 3232 with a synthetic novel.
        ...shared,
        test: {
          name: "benchmark",
          include: ["tests/rehearsal/benchmark.test.ts"],
          environment: "node",
          fileParallelism: false,
          testTimeout: 1_800_000,
          hookTimeout: 600_000,
          env: { LOG_LEVEL: "silent" },
        },
      },
      {
        // Phase 9 gate with a real local model. Opt-in only: `pnpm test:ai-gate`. Uses the
        // disposable poiesis_test database (never at the same time as `pnpm test:int`) and
        // only the Ollama at AI_GATE_URL.
        ...shared,
        test: {
          name: "ai-gate",
          include: ["tests/smoke/**/*.gate.ts"],
          environment: "node",
          fileParallelism: false,
          globalSetup: ["tests/integration/global-setup.ts"],
          testTimeout: 900_000,
          hookTimeout: 120_000,
          env: {
            NODE_ENV: "test",
            DATABASE_URL: testDatabaseUrl("poiesis_test"),
            APP_URL: "http://localhost:3210",
            SESSION_SECRET: "integration-test-secret-not-used-anywhere-else-0123456789",
            ASSET_ROOT: "./data/test-assets",
            LOG_LEVEL: "silent",
            DATA_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc",
            AI_MOCK: "off",
            AI_LOCAL_ENDPOINTS: process.env.AI_GATE_URL ?? "http://127.0.0.1:11434",
            OLLAMA_BASE_URL: "",
            ALLOW_CLOUD_AI: "false",
            LOCAL_AI_CONCURRENCY: "1",
          },
        },
      },
      {
        // Real local model check (Phase 7 gate). Opt-in only: `pnpm test:ai-smoke`.
        // Sends one short synthetic prompt to the Ollama at AI_SMOKE_URL; nothing else.
        ...shared,
        test: {
          name: "ai-smoke",
          include: ["tests/smoke/**/*.smoke.ts"],
          environment: "node",
          fileParallelism: false,
          testTimeout: 600_000,
          env: { NODE_ENV: "test", LOG_LEVEL: "silent" },
        },
      },
    ],
  },
});
