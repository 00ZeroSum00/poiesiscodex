// Docker helpers shared by the production scripts (prod:setup, prod:backup, prod:upgrade,
// prod:recover). Node built-ins only. Every compose call names the project and the settings
// file explicitly (composeArgs), and the shell's variables can't override the file (dockerEnv),
// except POIESIS_VERSION when a script deliberately runs a given version's images.
import { spawn } from "node:child_process";
import { randomUUIDv7 } from "node:crypto";
import { existsSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import {
  BACKUP_NAME,
  classifyBackupError,
  type BackupProblem,
  type BackupPurpose,
} from "./backup-format.ts";
import { ProdError, composeArgs, dockerEnv, type ProdTarget } from "./prod.ts";
import { run, type RunResult } from "./proc.ts";

export function step(text: string): void {
  console.log(`\n» ${text}`);
}

/** Runs docker with its output on this terminal. Resolves with the exit code. */
export function dockerStream(args: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { cwd, env, stdio: "inherit", shell: false });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });
}

export async function dockerQuiet(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const result = await run("docker", args, options);
  if (result.code !== 0)
    throw new ProdError(result.stderr.trim() || `docker ${args[0] ?? ""} failed`);
  return result.stdout.trim();
}

export function portFree(port: number): Promise<boolean> {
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

export async function checkDocker(): Promise<void> {
  step("Checking Docker");
  let server: string;
  try {
    server = await dockerQuiet(["version", "--format", "{{.Server.Version}}"]);
  } catch {
    throw new ProdError(
      "Docker isn't running or can't be reached. Start Docker Desktop and run this again.",
    );
  }
  const compose = await dockerQuiet(["compose", "version", "--short"]).catch(() => "");
  const major = Number(/^v?(\d+)/.exec(compose)?.[1] ?? 0);
  if (major < 2)
    throw new ProdError("Docker Compose v2 or later is needed (it comes with Docker Desktop).");
  console.log(`  Docker ${server}, Compose ${compose}`);
}

export interface StackState {
  /** Service → container state, for long-running services (one-shot runs are left out). */
  containers: Map<string, string>;
  volumes: string[];
}

export async function stackState(project: string): Promise<StackState> {
  const label = `label=com.docker.compose.project=${project}`;
  const rows = await dockerQuiet([
    "ps",
    "-a",
    "--filter",
    label,
    "--format",
    '{{.Label "com.docker.compose.service"}}\t{{.Label "com.docker.compose.oneoff"}}\t{{.State}}',
  ]);
  const containers = new Map<string, string>();
  for (const row of rows.split(/\r?\n/).filter(Boolean)) {
    const [service = "", oneoff = "", state = ""] = row.split("\t");
    if (service !== "migrate" && oneoff !== "True") containers.set(service, state);
  }
  const volumes = (await dockerQuiet(["volume", "ls", "-q", "--filter", label]))
    .split(/\r?\n/)
    .filter(Boolean);
  return { containers, volumes };
}

/** The app container's health and the image tag it runs. */
export async function appContainer(
  project: string,
): Promise<{ health: string; image: string } | undefined> {
  const ids = await dockerQuiet([
    "ps",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    "label=com.docker.compose.service=app",
  ]);
  const id = ids.split(/\r?\n/)[0];
  if (!id) return undefined;
  const out = await dockerQuiet([
    "inspect",
    "--format",
    "{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}\t{{.Config.Image}}",
    id,
  ]).catch(() => "unknown\t");
  const [health = "unknown", image = ""] = out.split("\t");
  return { health, image };
}

/** Sets whether Docker starts the app container by itself; does nothing if there is none. */
export async function setAppRestart(project: string, policy: "always" | "no"): Promise<void> {
  const ids = await dockerQuiet([
    "ps",
    "-aq",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    "label=com.docker.compose.service=app",
    "--filter",
    "label=com.docker.compose.oneoff=False",
  ]);
  for (const id of ids.split(/\r?\n/).filter(Boolean)) {
    await dockerQuiet(["update", `--restart=${policy}`, id]);
  }
}

export async function imageExists(ref: string): Promise<boolean> {
  return (await run("docker", ["image", "inspect", ref])).code === 0;
}

/** Writes a file that must not exist yet, through a temporary name. */
export function writeNew(file: string, text: string): void {
  const temp = `${file}.partial-${String(process.pid)}`;
  writeFileSync(temp, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
  if (existsSync(file))
    throw new ProdError(`${path.basename(file)} appeared meanwhile; left unchanged.`);
  renameSync(temp, file);
}

/** Replaces a file through a temporary name, so it is never half-written. */
export function replaceFile(file: string, text: string): void {
  const temp = `${file}.partial-${String(process.pid)}`;
  writeFileSync(temp, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
  renameSync(temp, file);
}

export async function waitReady(port: number, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/api/ready`);
      if (response.ok) return;
      last = `status ${String(response.status)}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new ProdError(`The app isn't ready on port ${String(port)} (${last}).`);
}

/** One installed stack: its project, settings and compose command. */
export class Stack {
  readonly root: string;
  readonly target: ProdTarget;
  readonly settings: Map<string, string>;
  readonly compose: string[];
  private readonly baseEnv: NodeJS.ProcessEnv;

  constructor(root: string, target: ProdTarget, settings: Map<string, string>) {
    this.root = root;
    this.target = target;
    this.settings = settings;
    this.compose = composeArgs(target, root);
    this.baseEnv = dockerEnv(process.env, settings.keys());
  }

  /** Environment for docker, optionally running a given version's images. */
  env(version?: string): NodeJS.ProcessEnv {
    return version === undefined ? this.baseEnv : { ...this.baseEnv, POIESIS_VERSION: version };
  }

  image(kind: "app" | "migrate" | "backup", version: string): string {
    const base = this.target.image;
    return `${kind === "app" ? base : `${base}-${kind}`}:${version}`;
  }

  /** `docker compose …` with output shown; throws ProdError naming the step on failure. */
  async run(args: string[], what: string, version?: string): Promise<void> {
    const code = await dockerStream([...this.compose, ...args], this.env(version), this.root);
    if (code !== 0) throw new ProdError(`${what} failed (exit code ${String(code)}).`);
  }

  /** Runs SQL with psql in the database container; output is unaligned, one row per line. */
  psql(sql: string, database?: string): Promise<RunResult> {
    return run(
      "docker",
      [
        ...this.compose,
        "exec",
        "-T",
        "db",
        "psql",
        "-X",
        "-q",
        "-At",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        this.settings.get("POSTGRES_USER") ?? "",
        "-d",
        database ?? this.settings.get("POSTGRES_DB") ?? "",
        "-c",
        sql,
      ],
      { cwd: this.root, env: this.baseEnv },
    );
  }

  async psqlOrThrow(sql: string, what: string, database?: string): Promise<string> {
    const result = await this.psql(sql, database);
    if (result.code !== 0) throw new ProdError(`${what} failed: ${result.stderr.trim()}`);
    return result.stdout.trim();
  }

  /** Applied migrations (finished, not rolled back), plus any that failed part way. */
  async migrationState(): Promise<{ applied: string[]; failed: string[] } | undefined> {
    const result = await this.psql(
      `SELECT migration_name || '|' || CASE WHEN finished_at IS NOT NULL AND rolled_back_at IS NULL THEN 'applied' WHEN rolled_back_at IS NULL THEN 'failed' ELSE 'rolled_back' END FROM _prisma_migrations ORDER BY migration_name`,
    );
    if (result.code !== 0) return undefined;
    const applied: string[] = [];
    const failed: string[] = [];
    for (const line of result.stdout.split(/\r?\n/).filter(Boolean)) {
      const [name = "", state = ""] = line.split("|");
      if (state === "applied") applied.push(name);
      else if (state === "failed") failed.push(name);
    }
    return { applied, failed };
  }

  /** Checks BACKUP_DIR can be written; returns the problem, if any. */
  async checkBackupDestination(): Promise<BackupProblem | undefined> {
    const dir = this.settings.get("BACKUP_DIR") ?? "";
    try {
      await mkdir(dir, { recursive: true });
      const probe = path.join(dir, `.write-check-${String(process.pid)}`);
      await writeFile(probe, "ok", { flag: "wx" });
      await rm(probe);
      return undefined;
    } catch (error) {
      return classifyBackupError(error, "destination");
    }
  }

  /** Records a backup that couldn't start, so Settings → System shows it. */
  async recordBackupFailure(problem: BackupProblem, version: string): Promise<boolean> {
    const result = await this.psql(
      `INSERT INTO "BackupRun" ("id", "source", "status", "finishedAt", "appVersion", "problem")
       VALUES ('${randomUUIDv7()}', 'production', 'failed', now(), '${version.replace(/[^0-9A-Za-z.-]/g, "")}', '${problem}')`,
    );
    return result.code === 0;
  }

  /**
   * Runs the one-shot backup service. `imageVersion` picks the backup image; `dataVersion` is
   * written to the manifest (the version whose data it is).
   */
  async backup(options: {
    imageVersion: string;
    dataVersion: string;
    purpose: BackupPurpose;
  }): Promise<void> {
    await this.run(
      [
        "--profile",
        "backup",
        "run",
        "--rm",
        "-T",
        "-e",
        `BACKUP_STACK=${this.target.project}`,
        "-e",
        `BACKUP_PURPOSE=${options.purpose}`,
        "-e",
        `BACKUP_APP_VERSION=${options.dataVersion}`,
        "backup",
      ],
      "The backup",
      options.imageVersion,
    );
  }

  /** The database server's clock, as an ISO time (to find rows written after it). */
  async dbNow(): Promise<string> {
    return this.psqlOrThrow(
      "SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')",
      "Reading the database clock",
    );
  }

  /** Name of the newest successful backup recorded since `since`, if any. */
  async backupSince(since: string): Promise<string | undefined> {
    if (!/^[0-9T:.Z-]+$/.test(since)) return undefined;
    const result = await this.psql(
      `SELECT "name" FROM "BackupRun" WHERE "status" = 'succeeded' AND "name" IS NOT NULL AND "startedAt" >= '${since}'::timestamptz ORDER BY "startedAt" DESC LIMIT 1`,
    );
    const name = result.stdout.trim();
    return result.code === 0 && BACKUP_NAME.test(name) ? name : undefined;
  }

  /** Database updates a version's migrate image carries, or undefined if the image is missing. */
  async migrationsInImage(version: string): Promise<string[] | undefined> {
    const image = this.image("migrate", version);
    if (!(await imageExists(image))) return undefined;
    const result = await run("docker", [
      "run",
      "--rm",
      "--network",
      "none",
      "--entrypoint",
      "ls",
      image,
      "-1",
      "/app/prisma/migrations",
    ]);
    if (result.code !== 0) return undefined;
    return result.stdout
      .split(/\r?\n/)
      .filter((n) => /^\d{14}_[a-z0-9_]+$/.test(n))
      .sort();
  }

  /** Starts the app on a version and waits until it is healthy and answering. */
  async startApp(version: string): Promise<void> {
    await this.run(["up", "-d", "--no-deps", "--wait", "app"], "Starting the app", version);
    await setAppRestart(this.target.project, "always");
    await waitReady(this.target.port);
  }

  /**
   * Stops the app and keeps it stopped until `startApp`. compose.yaml says `restart: always`,
   * so without this a Docker restart in the middle of an upgrade or recovery, or after one
   * that failed, would start an app that may not understand the database (ADR-141).
   */
  async stopApp(): Promise<void> {
    await setAppRestart(this.target.project, "no");
    await this.run(["stop", "app"], "Stopping the app");
  }
}

/** Checks the running app answers like a working PoiesisCodex. Returns the problems found. */
export async function smokeCheck(
  port: number,
  expectImage: string,
  project: string,
): Promise<string[]> {
  const base = `http://127.0.0.1:${String(port)}`;
  const problems: string[] = [];
  const expect = async (pathname: string, status: number, type?: string): Promise<void> => {
    try {
      const response = await fetch(base + pathname, { redirect: "manual" });
      await response.body?.cancel();
      const location = response.headers.get("location") ?? "";
      // Before the owner account exists, the sign-in page sends you to /setup.
      if (pathname === "/sign-in" && response.status === 307 && location.endsWith("/setup")) return;
      if (response.status !== status) {
        problems.push(
          `${pathname} answered ${String(response.status)}, expected ${String(status)}`,
        );
      } else if (type && !(response.headers.get("content-type") ?? "").includes(type)) {
        problems.push(`${pathname} isn't ${type}`);
      }
    } catch (error) {
      problems.push(`${pathname}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  await expect("/api/health", 200, "application/json");
  await expect("/api/ready", 200, "application/json");
  await expect("/sign-in", 200, "text/html");
  await expect("/api/v1/system", 401, "application/json");
  const app = await appContainer(project);
  if (app?.image !== expectImage)
    problems.push(`the app runs ${app?.image ?? "nothing"}, expected ${expectImage}`);
  return problems;
}

/** Database updates in this checkout (the version its images are built from). */
export function checkoutMigrations(root: string): string[] {
  return readdirSync(path.join(root, "prisma", "migrations"), { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{14}_[a-z0-9_]+$/.test(e.name))
    .map((e) => e.name)
    .sort();
}
