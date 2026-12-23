// `pnpm prod:reset-password`: prints a one-time link to set a new owner password for the
// production stack (P18-02, ADR-142). Run it on this computer when the password is lost.
// Details: scripts/owner-reset-password.ts, which runs inside the stack's network.
//   pnpm prod:reset-password
//   pnpm prod:reset-password -- --project poiesiscodex-rehearsal-x --port 3231 --settings <file> [--json]
import path from "node:path";
import { cliArgs } from "./lib/env.ts";
import { ProdError } from "./lib/prod.ts";
import { runTaskScript } from "./lib/task-script.ts";

try {
  process.exitCode = await runTaskScript(
    path.resolve(import.meta.dirname, ".."),
    "owner-reset-password.ts",
    cliArgs(),
    "1.2.0",
  );
} catch (error) {
  if (!(error instanceof ProdError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
