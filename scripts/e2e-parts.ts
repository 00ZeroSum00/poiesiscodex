// The whole browser suite in four parts at once, each with its own server, port (3221–3224),
// disposable database and stored files (tests/e2e/env.ts). Same tests as `pnpm test:e2e`, about
// a quarter of the time. `pnpm test:e2e:parts` builds first. Extra arguments go to Playwright.
// Each part's output goes to test-results-<part>.log in the system temp folder.
import { spawn } from "node:child_process";
import { createWriteStream, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const cli = path.resolve("node_modules/@playwright/test/cli.js");

function runPart(part: number): Promise<{ part: number; code: number; log: string }> {
  const log = path.join(tmpdir(), `test-results-${String(part)}.log`);
  return new Promise((resolve) => {
    const file = createWriteStream(log);
    const child = spawn(process.execPath, [cli, "test", ...process.argv.slice(2)], {
      env: { ...process.env, E2E_PART: String(part) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk: Buffer) => file.write(chunk));
    child.stderr.on("data", (chunk: Buffer) => file.write(chunk));
    child.on("close", (code) => {
      file.end(() => {
        resolve({ part, code: code ?? 1, log });
      });
    });
  });
}

const results = await Promise.all([1, 2, 3, 4].map(runPart));
let failed = false;
for (const { part, code, log } of results) {
  const text = readFileSync(log, "utf8");
  console.log(`\nPart ${String(part)}: exit ${String(code)} (${log})`);
  // The closing summary: failures with their details, then the totals.
  const lines = text.split(/\r?\n/);
  const start = code === 0 ? -8 : lines.findIndex((l) => /^\s+1\) \[/.test(l));
  console.log(
    lines
      .slice(start === -1 ? -40 : start)
      .filter((l) => !l.startsWith("[WebServer]"))
      .slice(0, 200)
      .join("\n"),
  );
  failed ||= code !== 0;
}
process.exitCode = failed ? 1 : 0;
