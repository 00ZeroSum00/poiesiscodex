// `pnpm prod:setup`: installs and starts the production stack on this PC (ADR-133).
//   pnpm prod:setup            (or: node scripts/prod-setup.ts)
//   pnpm prod:setup -- --backup-dir <folder>      where to make the backup folder; asked for otherwise
//   pnpm prod:setup -- --project poiesiscodex-rehearsal-x --port 3231 --settings <file>   (tests)
//
// Steps: check Docker and the port, choose the backup folder, write .env.production with new secrets (never printed,
// never overwritten), build the versioned images, start the database, migrate once, start the
// app, wait until it is ready, then say how to create the owner account.
// Safe to run again: an existing settings file is reused, a running stack is left alone, and
// existing data without its settings file stops the script before anything changes.
// Uses only Node.js built-ins and Docker (pnpm may install packages first in a fresh checkout).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { backupAccessWarning, broadReaders } from "./lib/backup-access.ts";
import { chooseBackupDir } from "./lib/backup-folder.ts";
import { cliArgs } from "./lib/env.ts";
import {
  ProdError,
  appVersion,
  composeArgs,
  dockerEnv,
  envFileProblems,
  envTargetProblems,
  generateSecrets,
  parseEnvFile,
  parseProdArgs,
  scriptCommand,
  renderEnvFile,
  setEnvValue,
  takeOptions,
  upgradeMarkerFile,
  type ProdTarget,
} from "./lib/prod.ts";
import { run } from "./lib/proc.ts";
import { setAppRestart } from "./lib/stack.ts";

const root = path.resolve(import.meta.dirname, "..");

function step(text: string): void {
  console.log(`\n» ${text}`);
}

/** Runs docker with output shown on this terminal. Throws with the step's name on failure. */
function docker(args: string[], env: NodeJS.ProcessEnv, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { cwd: root, env, stdio: "inherit", shell: false });
    child.on("error", (error) => {
      reject(new ProdError(`${what} failed: ${error.message}`));
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new ProdError(`${what} failed (exit code ${code ?? "signal"}).`));
    });
  });
}

async function dockerQuiet(args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const result = await run("docker", args, { cwd: root, ...(env ? { env } : {}) });
  if (result.code !== 0) throw new ProdError(result.stderr.trim() || `docker ${args[0]} failed`);
  return result.stdout.trim();
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => {
      resolve(false);
    });
    server.listen(port, "127.0.0.1", () => {
      server.close(() => {
        resolve(true);
      });
    });
  });
}

async function checkDocker(): Promise<void> {
  step("Checking Docker");
  let server: string;
  try {
    server = await dockerQuiet(["version", "--format", "{{.Server.Version}}"]);
  } catch {
    throw new ProdError(
      "Docker isn't running or can't be reached. Start Docker (Docker Desktop on Windows and Mac) and run this again.",
    );
  }
  const compose = await dockerQuiet(["compose", "version", "--short"]).catch(() => "");
  const major = Number(/^v?(\d+)/.exec(compose)?.[1] ?? 0);
  if (major < 2)
    throw new ProdError("Docker Compose v2 or later is needed (it comes with Docker Desktop).");
  console.log(`  Docker ${server}, Compose ${compose}`);
}

interface StackState {
  containers: Map<string, string>; // service → state
  volumes: string[];
}

async function stackState(target: ProdTarget): Promise<StackState> {
  const label = `label=com.docker.compose.project=${target.project}`;
  const rows = await dockerQuiet([
    "ps",
    "-a",
    "--filter",
    label,
    "--format",
    '{{.Label "com.docker.compose.service"}}\t{{.State}}',
  ]);
  const containers = new Map<string, string>();
  for (const row of rows.split(/\r?\n/).filter(Boolean)) {
    const [service = "", state = ""] = row.split("\t");
    if (service !== "migrate") containers.set(service, state);
  }
  const volumes = (await dockerQuiet(["volume", "ls", "-q", "--filter", label]))
    .split(/\r?\n/)
    .filter(Boolean);
  return { containers, volumes };
}

async function appHealth(target: ProdTarget): Promise<string> {
  const ids = await dockerQuiet([
    "ps",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${target.project}`,
    "--filter",
    "label=com.docker.compose.service=app",
  ]);
  const id = ids.split(/\r?\n/)[0];
  if (!id) return "missing";
  return dockerQuiet(["inspect", "--format", "{{.State.Health.Status}}", id]).catch(
    () => "unknown",
  );
}

/** Writes a file that must not exist yet, through a temporary name. */
function writeNew(file: string, text: string): void {
  const temp = `${file}.partial-${process.pid}`;
  writeFileSync(temp, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
  if (existsSync(file))
    throw new ProdError(`${path.basename(file)} appeared meanwhile; left unchanged.`);
  renameSync(temp, file);
}

function replaceFile(file: string, text: string): void {
  const temp = `${file}.partial-${process.pid}`;
  writeFileSync(temp, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
  renameSync(temp, file);
}

async function prepareSettings(
  target: ProdTarget,
  version: string,
  state: StackState,
  givenBackupDir: string | undefined,
): Promise<Map<string, string>> {
  const name = path.basename(target.envFile);
  step(`Preparing ${name}`);
  if (!existsSync(target.envFile)) {
    if (state.volumes.length > 0) {
      throw new ProdError(
        `This PC already has data for ${target.project} (${state.volumes.join(", ")}) but no ${name}. ` +
          `Put your saved copy of ${name} back in ${path.dirname(target.envFile)} and run this again. ` +
          "New secrets would not open the existing database. Nothing was changed.",
      );
    }
    const backupDir = await chooseBackupDir(target, givenBackupDir);
    const example = readFileSync(path.join(root, ".env.production.example"), "utf8");
    writeNew(target.envFile, renderEnvFile(example, target, version, generateSecrets(), backupDir));
    console.log(`  Backups go to ${backupDir}`);
    console.log(`  Wrote ${target.envFile} with new secrets (values not shown).`);
    console.log("  Keep a copy of it somewhere safe, separate from your backups.");
  } else {
    if (givenBackupDir !== undefined) {
      throw new ProdError(
        `${name} already names a backup folder. To change it, edit BACKUP_DIR in that file. Nothing was changed.`,
      );
    }
    let text = readFileSync(target.envFile, "utf8");
    let env = parseEnvFile(text);
    const current = env.get("POIESIS_VERSION");
    if (current !== version) {
      if (state.volumes.length > 0 && current && !current.startsWith("__")) {
        throw new ProdError(
          `${target.project} is installed at version ${current}; this checkout is ${version}. ` +
            `Upgrading is a separate step (${scriptCommand("prod:upgrade")}) that takes a backup first. Nothing was changed.`,
        );
      }
      text = setEnvValue(text, "POIESIS_VERSION", version);
      replaceFile(target.envFile, text);
      env = parseEnvFile(text);
    }
    const problems = [...envFileProblems(env), ...envTargetProblems(env, target)];
    if (problems.length > 0) {
      throw new ProdError(
        `${name} needs fixing before setup can continue: ${problems.join("; ")}.`,
      );
    }
    console.log(`  Using the existing ${name} (values not shown).`);
  }
  return parseEnvFile(readFileSync(target.envFile, "utf8"));
}

async function waitReady(port: number): Promise<void> {
  const deadline = Date.now() + 60_000;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/ready`);
      if (response.ok) return;
      last = `status ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new ProdError(`The app started but isn't answering on port ${port} (${last}).`);
}

async function ownerCount(
  target: ProdTarget,
  env: Map<string, string>,
  envVars: NodeJS.ProcessEnv,
): Promise<number | undefined> {
  const out = await run(
    "docker",
    [
      ...composeArgs(target, root),
      "exec",
      "-T",
      "db",
      "psql",
      "-U",
      env.get("POSTGRES_USER") ?? "",
      "-d",
      env.get("POSTGRES_DB") ?? "",
      "-tAc",
      `SELECT count(*) FROM "User" WHERE "role" = 'owner'`,
    ],
    { cwd: root, env: envVars },
  );
  const count = Number(out.stdout.trim());
  return out.code === 0 && Number.isInteger(count) ? count : undefined;
}

function tokenCommand(target: ProdTarget): string {
  if (!target.rehearsal) return scriptCommand("prod:owner-token");
  return `${scriptCommand("prod:owner-token")} -- --project ${target.project} --port ${target.port} --settings "${target.envFile}"`;
}

async function main(): Promise<void> {
  const { options, rest } = takeOptions(cliArgs(), ["backup-dir"]);
  const target = parseProdArgs(rest, root);
  const version = appVersion(root);
  const markerFile = upgradeMarkerFile(target);
  if (existsSync(markerFile)) {
    throw new ProdError(
      `An upgrade of ${target.project} didn't finish (${path.basename(markerFile)}). Run ${scriptCommand("prod:upgrade")} again, or ${scriptCommand("prod:recover")} with the backup it named. Nothing was changed.`,
    );
  }
  console.log(
    `PoiesisCodex ${version}: ${target.rehearsal ? `rehearsal stack ${target.project}` : "production setup"} on port ${target.port}`,
  );

  await checkDocker();
  const state = await stackState(target);
  const url = `http://localhost:${target.port}`;

  if (state.containers.get("app") === "running" && (await appHealth(target)) === "healthy") {
    console.log(
      `\n${target.project} is already installed and running at ${url}. Nothing was changed.`,
    );
    return;
  }

  step(`Checking port ${target.port}`);
  if (state.containers.get("app") !== "running" && !(await portFree(target.port))) {
    throw new ProdError(
      `Something else on this PC is using port ${target.port}. Stop it, then run this again. Nothing was changed.`,
    );
  }
  console.log("  Free.");

  const env = await prepareSettings(target, version, state, options.get("backup-dir"));
  const envVars = dockerEnv(process.env, env.keys());
  const compose = composeArgs(target, root);

  step(`Building the images (${target.image}:${version}); the first build takes several minutes`);
  await docker([...compose, "--profile", "backup", "build"], envVars, "Building the images");

  step("Starting the database");
  await docker(
    [...compose, "up", "-d", "--wait", "--wait-timeout", "180", "db"],
    envVars,
    "Starting the database",
  );

  step("Applying database updates");
  await docker([...compose, "run", "--rm", "-T", "migrate"], envVars, "Applying database updates");

  step("Starting the app");
  await docker(
    [...compose, "up", "-d", "--no-deps", "--wait", "--wait-timeout", "180", "app"],
    envVars,
    "Starting the app",
  );
  // An upgrade or recovery that stopped part way leaves this off (ADR-141).
  await setAppRestart(target.project, "always");
  await waitReady(target.port);
  console.log(`  Ready at ${url}`);

  const owners = await ownerCount(target, env, envVars);
  console.log("");
  console.log(`PoiesisCodex ${version} is running at ${url}`);
  if (owners === 0) {
    console.log("");
    console.log("Create your owner account:");
    console.log(`  1. Run:  ${tokenCommand(target)}`);
    console.log(`  2. Open ${url}/setup and enter the one-time token it shows.`);
  } else if (owners !== undefined) {
    console.log(`Sign in at ${url}`);
  }
  console.log("");
  console.log(
    `It starts again whenever Docker starts. Settings: ${target.envFile} (keep a safe copy).`,
  );
  const backupDir = env.get("BACKUP_DIR") ?? "";
  if (backupDir && existsSync(backupDir)) {
    const warning = backupAccessWarning(backupDir, broadReaders(backupDir));
    if (warning) console.warn(`\n${warning}`);
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof ProdError) {
    console.error(`\nSetup stopped: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
