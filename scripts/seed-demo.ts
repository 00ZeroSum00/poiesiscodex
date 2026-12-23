// Adds the synthetic demo library (tests/fixtures/synthetic-library.json: a two-book
// series and two standalone novels) to the owner's workspace.
//   pnpm seed:demo          add what's missing and print a summary
//
// Run it only when you want demo content: it writes to the database in DATABASE_URL.
// It is idempotent and never changes or removes existing novels or series.
import pg from "pg";
import { seedDemo } from "./lib/demo-seed.ts";
import { loadDotEnv } from "./lib/env.ts";

loadDotEnv();
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || databaseUrl.includes("__generated_by_setup__")) {
  console.error("DATABASE_URL is not configured. Run `pnpm setup:env` first.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: databaseUrl });
try {
  await client.connect();
  const result = await seedDemo(client);
  if (result.series === 0 && result.novels === 0) {
    console.log("Demo content is already in your library. Nothing was added.");
  } else {
    console.log(
      `Added ${String(result.series)} demo series and ${String(result.novels)} demo novels (${String(result.scenes)} planned scenes) to your library.`,
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.end();
}
