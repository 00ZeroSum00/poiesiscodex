// Runs a project CLI (next, prisma) with telemetry and update checks disabled, so nothing is
// reported to outside services from this machine (FND-013, CLAUDE.md rule 2).
//   node scripts/run.ts next dev --port 3210
//   node scripts/run.ts prisma migrate deploy
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { quietEnv } from "./lib/env.ts";

const BINS: Record<string, { pkg: string; bin: string }> = {
  next: { pkg: "next", bin: "dist/bin/next" },
  prisma: { pkg: "prisma", bin: "build/index.js" },
};

const [tool, ...args] = process.argv.slice(2);
const entry = tool ? BINS[tool] : undefined;
if (!entry) {
  console.error(`Usage: node scripts/run.ts <${Object.keys(BINS).join("|")}> [args…]`);
  process.exit(64);
}

const require = createRequire(import.meta.url);
const pkgDir = path.dirname(require.resolve(`${entry.pkg}/package.json`));
const child = spawn(process.execPath, [path.join(pkgDir, entry.bin), ...args], {
  stdio: "inherit",
  env: quietEnv(),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
