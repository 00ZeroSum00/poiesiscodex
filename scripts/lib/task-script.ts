// Runs one of the owner's scripts inside the production stack's one-shot task container,
// which can reach the database (the host can't). Used by prod:owner-token and
// prod:reset-password; output goes straight to this terminal.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  ProdError,
  compareVersions,
  composeArgs,
  dockerEnv,
  parseEnvFile,
  parseProdArgs,
  scriptCommand,
} from "./prod.ts";

export async function runTaskScript(
  root: string,
  script: string,
  args: string[],
  /** The first version whose image contains the script. */
  since?: string,
): Promise<number> {
  const json = args.includes("--json");
  const target = parseProdArgs(
    args.filter((arg) => arg !== "--json"),
    root,
  );
  if (!existsSync(target.envFile)) {
    throw new ProdError(
      `${path.basename(target.envFile)} is missing. Run ${scriptCommand("prod:setup")} first.`,
    );
  }
  const env = parseEnvFile(readFileSync(target.envFile, "utf8"));
  const installed = env.get("POIESIS_VERSION") ?? "";
  if (since && compareVersions(installed, since) < 0) {
    throw new ProdError(
      `This needs PoiesisCodex ${since} or later; ${installed} is installed. Run ${scriptCommand("prod:upgrade")} first.`,
    );
  }
  const child = spawn(
    "docker",
    [
      ...composeArgs(target, root),
      "run",
      "--rm",
      "-T",
      "migrate",
      "node",
      `scripts/${script}`,
      ...(json ? ["--json"] : []),
    ],
    { cwd: root, env: dockerEnv(process.env, env.keys()), stdio: "inherit", shell: false },
  );
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });
}
