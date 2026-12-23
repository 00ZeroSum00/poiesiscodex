// `pnpm prod:owner-token`: issues the one-time owner setup token for the production stack
// (FND-005). The token is shown once, on this terminal only; the database keeps only its
// hash, it expires after 30 minutes, and it is refused once an owner account exists.
//   pnpm prod:owner-token
//   pnpm prod:owner-token -- --project poiesiscodex-rehearsal-x --port 3231 --settings <file> [--json]
import path from "node:path";
import { cliArgs } from "./lib/env.ts";
import { ProdError } from "./lib/prod.ts";
import { runTaskScript } from "./lib/task-script.ts";

try {
  process.exitCode = await runTaskScript(
    path.resolve(import.meta.dirname, ".."),
    "owner-setup-token.ts",
    cliArgs(),
  );
} catch (error) {
  if (!(error instanceof ProdError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
