// `pnpm start`: run the production standalone build locally on 127.0.0.1:3210, using .env.
// (Containers run `node server.js` directly; see Dockerfile.)
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadDotEnv, quietEnv } from "./lib/env.ts";

loadDotEnv();
if (!existsSync(".next/standalone/server.js")) {
  console.error("No production build found. Run `pnpm build` first.");
  process.exit(1);
}
const child = spawn(process.execPath, ["server.js"], {
  cwd: ".next/standalone",
  stdio: "inherit",
  env: quietEnv({
    NODE_ENV: "production",
    PORT: process.env.PORT ?? "3210",
    HOSTNAME: process.env.HOSTNAME_BIND ?? "127.0.0.1",
    ASSET_ROOT: path.resolve(process.env.ASSET_ROOT ?? "./data/assets"),
  }),
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
