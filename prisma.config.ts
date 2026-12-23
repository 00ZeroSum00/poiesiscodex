// Prisma CLI configuration (Prisma 7 no longer reads .env by itself).
// Values already present in the environment win over .env, so test and E2E runs can point
// DATABASE_URL at their own disposable databases.
import { defineConfig } from "prisma/config";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env (for example inside a container build); rely on the real environment.
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
