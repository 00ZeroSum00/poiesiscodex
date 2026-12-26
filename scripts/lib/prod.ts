// Shared rules for the production scripts (ADR-133). Node built-ins only, so `pnpm prod:setup`
// runs from a clean checkout without `pnpm install`.
//
// Two kinds of stack exist:
// - production: project "poiesiscodex", port 3230, images "poiesiscodex", env file
//   .env.production;
// - rehearsal (tests): project "poiesiscodex-rehearsal-<suffix>", any other free port, images
//   "poiesiscodex-rehearsal", their own env file. A rehearsal can never name production's
//   project, port, images or env file, so testing can't touch the real install.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fromWindows } from "./backup-format.ts";

export const PROD_PROJECT = "poiesiscodex";
export const PROD_PORT = 3230;
export const PROD_IMAGE = "poiesiscodex";
export const PROD_ENV_FILE = ".env.production";
export const REHEARSAL_PREFIX = "poiesiscodex-rehearsal-";
export const REHEARSAL_IMAGE = "poiesiscodex-rehearsal";
export const SECRET_PLACEHOLDER = "__generated_by_setup__";
export const VERSION_PLACEHOLDER = "__set_by_setup__";
/**
 * The folder name setup suggests for backups (ADR-153). Rehearsals may never write in a folder
 * of this name, on any drive: real backups are there.
 */
export const BACKUP_FOLDER_NAME = "PoiesisCodexBackups";

/**
 * How to run one of these scripts, for messages: through pnpm when it was started that way,
 * otherwise with Node alone, which is all an installation needs.
 */
export function scriptCommand(
  script: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: string = process.platform,
): string {
  if (env.npm_lifecycle_event?.startsWith("prod:")) {
    return `${platform === "win32" ? "pnpm.cmd" : "pnpm"} ${script}`;
  }
  return `node scripts/${script.replace(":", "-")}.ts`;
}

/** Ports the stack must never take, with what uses them (ENVIRONMENT.md). */
export const RESERVED_PORTS: ReadonlyMap<number, string> = new Map([
  [3000, "another service on this PC"],
  [3210, "the development app"],
  [3211, "the browser tests"],
  [5433, "another project's database"],
  [5434, "the development database"],
  [5435, "the backup restore check"],
  [9120, "another service on this PC"],
  [11434, "Ollama"],
]);

/** Keys .env.production must define. Secrets are checked for length, never shown. */
export const REQUIRED_KEYS = [
  "COMPOSE_PROJECT_NAME",
  "POIESIS_IMAGE",
  "POIESIS_VERSION",
  "APP_PORT",
  "APP_URL",
  "BACKUP_DIR",
  "POSTGRES_USER",
  "POSTGRES_DB",
  "POSTGRES_PASSWORD",
  "SESSION_SECRET",
  "DATA_ENCRYPTION_KEY",
] as const;

const SECRET_KEYS = ["POSTGRES_PASSWORD", "SESSION_SECRET", "DATA_ENCRYPTION_KEY"] as const;

export interface ProdTarget {
  project: string;
  port: number;
  image: string;
  envFile: string;
  rehearsal: boolean;
}

export class ProdError extends Error {}

/**
 * Reads --project, --port and --settings. With none, the target is production. A rehearsal
 * needs all three.
 */
export function parseProdArgs(argv: readonly string[], root: string): ProdTarget {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const match = /^--(project|port|settings)(?:=(.*))?$/.exec(arg);
    if (!match) {
      if (arg.startsWith("--")) throw new ProdError(`Unknown option ${arg}.`);
      continue;
    }
    const [, name = "", inline] = match;
    const value = inline ?? argv[i + 1];
    if (inline === undefined) i += 1;
    if (value === undefined || value === "") throw new ProdError(`--${name} needs a value.`);
    values.set(name, value);
  }

  const project = values.get("project") ?? PROD_PROJECT;
  const rehearsal = project !== PROD_PROJECT;
  if (rehearsal && !isRehearsalProject(project)) {
    throw new ProdError(
      `"${project}" is not a stack these scripts manage. Use ${PROD_PROJECT}, or ${REHEARSAL_PREFIX}<letters, digits or dashes> for a rehearsal.`,
    );
  }

  const portText = values.get("port") ?? (rehearsal ? undefined : String(PROD_PORT));
  if (portText === undefined) throw new ProdError("A rehearsal needs --port.");
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new ProdError(`--port must be a whole number from 1024 to 65535.`);
  }
  const reserved = RESERVED_PORTS.get(port);
  if (reserved) throw new ProdError(`Port ${port} belongs to ${reserved}. Choose another.`);
  if (rehearsal && port === PROD_PORT) {
    throw new ProdError(`Port ${PROD_PORT} is production's. A rehearsal needs another port.`);
  }
  if (!rehearsal && port !== PROD_PORT) {
    throw new ProdError(`Production runs on port ${PROD_PORT} (ADR-133).`);
  }

  const envText = values.get("settings") ?? (rehearsal ? undefined : PROD_ENV_FILE);
  if (envText === undefined) throw new ProdError("A rehearsal needs --settings.");
  const envFile = path.resolve(root, envText);
  const prodEnv = path.resolve(root, PROD_ENV_FILE);
  if (rehearsal && samePath(envFile, prodEnv)) {
    throw new ProdError(`${PROD_ENV_FILE} is production's. A rehearsal needs its own env file.`);
  }
  if (!rehearsal && !samePath(envFile, prodEnv)) {
    throw new ProdError(`Production keeps its settings in ${PROD_ENV_FILE}.`);
  }

  return { project, port, image: rehearsal ? REHEARSAL_IMAGE : PROD_IMAGE, envFile, rehearsal };
}

export function isRehearsalProject(name: string): boolean {
  return (
    name.startsWith(REHEARSAL_PREFIX) &&
    /^[a-z0-9][a-z0-9-]{0,62}$/.test(name) &&
    name.length > REHEARSAL_PREFIX.length
  );
}

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function appVersion(root: string): string {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    version?: unknown;
  };
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(pkg.version)) {
    throw new ProdError("package.json has no valid version.");
  }
  return pkg.version;
}

export interface GeneratedSecrets {
  POSTGRES_PASSWORD: string;
  SESSION_SECRET: string;
  DATA_ENCRYPTION_KEY: string;
}

export function generateSecrets(random: (bytes: number) => Buffer = randomBytes): GeneratedSecrets {
  const secret = (bytes: number): string => random(bytes).toString("base64url");
  return {
    POSTGRES_PASSWORD: secret(24),
    SESSION_SECRET: secret(32),
    DATA_ENCRYPTION_KEY: secret(32),
  };
}

/** Fills the example file for a target. Throws if any placeholder would be left. */
export function renderEnvFile(
  example: string,
  target: ProdTarget,
  version: string,
  secrets: GeneratedSecrets,
  backupDir = defaultBackupDir(target),
): string {
  const values: Record<string, string> = {
    ...secrets,
    COMPOSE_PROJECT_NAME: target.project,
    POIESIS_IMAGE: target.image,
    POIESIS_VERSION: version,
    APP_PORT: String(target.port),
    APP_URL: `http://localhost:${target.port}`,
    BACKUP_DIR: backupDir.replaceAll("\\", "/"),
  };
  const out = example.split(/\r?\n/).map((line) => {
    const match = /^([A-Z0-9_]+)=/.exec(line);
    const key = match?.[1];
    const value = key === undefined ? undefined : values[key];
    return key !== undefined && value !== undefined ? `${key}=${value}` : line;
  });
  const text = out.join("\n");
  const problems = envFileProblems(parseEnvFile(text));
  if (problems.length > 0) {
    throw new ProdError(`The settings file could not be prepared: ${problems.join("; ")}.`);
  }
  return text;
}

/** Suggested: a folder in your home folder. A rehearsal: next to its settings file. */
export function defaultBackupDir(target: ProdTarget): string {
  if (!target.rehearsal) return path.join(homedir(), BACKUP_FOLDER_NAME).replaceAll("\\", "/");
  return path.join(path.dirname(target.envFile), `backups-${target.project}`).replaceAll("\\", "/");
}

/** Why a backup folder can't be used by this target, or undefined. */
export function backupDirProblem(dir: string, target: ProdTarget): string | undefined {
  if (!path.isAbsolute(dir)) {
    return `The backup folder (BACKUP_DIR) must be a full path, such as ${defaultBackupDir({ ...target, rehearsal: false })}`;
  }
  // The settings file is read by Docker Compose, which gives these characters a meaning.
  if (/[$"'`#\r\n]/.test(dir)) {
    return "The backup folder's path can't contain $, #, quotation marks or line breaks";
  }
  if (target.rehearsal && hasFolder(dir, BACKUP_FOLDER_NAME)) {
    return `A rehearsal may not write in a ${BACKUP_FOLDER_NAME} folder, where the real backups are`;
  }
  return undefined;
}

/** What someone typed as a folder: outer quotes removed, "~" as the home folder. */
export function typedFolder(text: string, home = homedir()): string {
  const bare = text.trim().replace(/^(["'])(.*)\1$/, "$2");
  return bare === "~" || /^~[\\/]/.test(bare) ? path.join(home, bare.slice(1)) : bare;
}

function hasFolder(dir: string, name: string): boolean {
  return path
    .resolve(dir)
    .split(/[\\/]/)
    .some((part) => part.toLowerCase() === name.toLowerCase());
}

/** Parses KEY=value lines; comments and blank lines are skipped. */
export function parseEnvFile(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match?.[1] !== undefined) map.set(match[1], match[2] ?? "");
  }
  return map;
}

/** Problems in a settings file, by key name only: values are never included. */
export function envFileProblems(env: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const key of REQUIRED_KEYS) {
    const value = env.get(key);
    if (value === undefined || value === "") problems.push(`${key} is missing`);
    else if (value.includes(SECRET_PLACEHOLDER) || value.includes(VERSION_PLACEHOLDER)) {
      problems.push(`${key} still has a placeholder`);
    }
  }
  for (const key of SECRET_KEYS) {
    const value = env.get(key);
    if (value && !value.includes(SECRET_PLACEHOLDER) && value.length < 32) {
      problems.push(`${key} is too short`);
    }
  }
  const key = env.get("DATA_ENCRYPTION_KEY");
  if (key && !key.includes(SECRET_PLACEHOLDER) && Buffer.from(key, "base64url").length !== 32) {
    problems.push("DATA_ENCRYPTION_KEY is not 32 bytes in base64url");
  }
  return problems;
}

/** Problems when a settings file belongs to another stack than the target. */
export function envTargetProblems(env: ReadonlyMap<string, string>, target: ProdTarget): string[] {
  const problems: string[] = [];
  if (env.get("COMPOSE_PROJECT_NAME") !== target.project) {
    problems.push(`COMPOSE_PROJECT_NAME is not ${target.project}`);
  }
  if (env.get("POIESIS_IMAGE") !== target.image) {
    problems.push(`POIESIS_IMAGE is not ${target.image}`);
  }
  if (env.get("APP_PORT") !== String(target.port)) {
    problems.push(`APP_PORT is not ${target.port}`);
  }
  const backupDir = env.get("BACKUP_DIR");
  const backupProblem = backupDir ? backupDirProblem(backupDir, target) : undefined;
  if (backupProblem) problems.push(backupProblem);
  return problems;
}

/** Replaces one key's value, keeping every other line as it is. */
export function setEnvValue(text: string, key: string, value: string): string {
  const pattern = new RegExp(`^${key}=.*$`, "m");
  if (!pattern.test(text)) throw new ProdError(`${key} is missing from the settings file.`);
  return text.replace(pattern, `${key}=${value}`);
}

/** The arguments every compose call starts with: always an explicit project and env file. */
export function composeArgs(target: ProdTarget, root: string): string[] {
  return [
    "compose",
    "-p",
    target.project,
    "--env-file",
    target.envFile,
    "-f",
    path.join(root, "compose.yaml"),
  ];
}

/**
 * The environment for docker: the caller's, minus anything that would override the env file
 * (Compose prefers shell variables over the file) or pick another project or file.
 */
export function dockerEnv(
  env: Readonly<Record<string, string | undefined>>,
  fileKeys: Iterable<string>,
): NodeJS.ProcessEnv {
  const drop = new Set(fileKeys);
  const out = {} as NodeJS.ProcessEnv;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || drop.has(key) || key.startsWith("COMPOSE_")) continue;
    out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Upgrade and recovery (P16-04, ADR-135). Pure decisions, so the scripts' rules are unit-tested.

/**
 * Splits off script-specific options before parseProdArgs sees the rest. `flags` take no
 * value; `valued` take one. Anything not starting with `--` is a positional argument.
 */
export function takeOptions(
  argv: readonly string[],
  valued: readonly string[],
  flags: readonly string[] = [],
): { options: Map<string, string>; positionals: string[]; rest: string[] } {
  const options = new Map<string, string>();
  const positionals: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--") continue;
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!match) {
      positionals.push(arg);
      continue;
    }
    const [, name = "", inline] = match;
    if (flags.includes(name)) {
      if (inline !== undefined) throw new ProdError(`--${name} takes no value.`);
      options.set(name, "true");
    } else if (valued.includes(name)) {
      const value = inline ?? argv[i + 1];
      if (inline === undefined) i += 1;
      if (value === undefined || value === "") throw new ProdError(`--${name} needs a value.`);
      options.set(name, value);
    } else {
      // A target option (--project, --port, --settings) or an unknown one: parseProdArgs decides.
      rest.push(arg);
      const next = argv[i + 1];
      if (inline === undefined && next !== undefined && !next.startsWith("--")) {
        rest.push(next);
        i += 1;
      }
    }
  }
  return { options, positionals, rest };
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function isVersion(text: string): boolean {
  return VERSION_RE.test(text);
}

/** Semantic-version order: negative if a < b. A pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const pa = VERSION_RE.exec(a);
  const pb = VERSION_RE.exec(b);
  if (!pa || !pb) throw new ProdError(`Not a version: ${!pa ? a : b}`);
  for (let i = 1; i <= 3; i += 1) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  const ra = pa[4];
  const rb = pb[4];
  if (ra === rb) return 0;
  if (ra === undefined) return 1;
  if (rb === undefined) return -1;
  const xa = ra.split(".");
  const xb = rb.split(".");
  for (let i = 0; i < Math.max(xa.length, xb.length); i += 1) {
    const sa = xa[i];
    const sb = xb[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const na = /^\d+$/.test(sa) ? Number(sa) : undefined;
    const nb = /^\d+$/.test(sb) ? Number(sb) : undefined;
    if (na !== undefined && nb !== undefined) {
      if (na !== nb) return na - nb;
    } else if (na !== undefined) {
      return -1;
    } else if (nb !== undefined) {
      return 1;
    } else if (sa !== sb) {
      return sa < sb ? -1 : 1;
    }
  }
  return 0;
}

/** Written next to the settings file while an upgrade has changed the stack. */
export interface UpgradeMarker {
  from: string;
  to: string;
  /** The backup taken just before, which `prod:recover` restores. */
  backup: string;
  startedAt: string;
}

export function upgradeMarkerFile(target: ProdTarget): string {
  return `${target.envFile}.upgrade.json`;
}

export function parseUpgradeMarker(text: string): UpgradeMarker | undefined {
  try {
    const value = JSON.parse(text) as Partial<UpgradeMarker>;
    if (
      typeof value.from === "string" &&
      typeof value.to === "string" &&
      typeof value.backup === "string" &&
      typeof value.startedAt === "string" &&
      isVersion(value.from) &&
      isVersion(value.to)
    ) {
      return { from: value.from, to: value.to, backup: value.backup, startedAt: value.startedAt };
    }
  } catch {
    // fall through
  }
  return undefined;
}

export type UpgradePlan =
  | { kind: "current" }
  | { kind: "refuse"; reason: string }
  | { kind: "proceed"; pending: string[]; resume: boolean };

/**
 * Decides whether `prod:upgrade` may go ahead. `applied`/`failed` are the database's migration
 * records; `available` is the new version's migration folders.
 */
export function planUpgrade(input: {
  installed: string;
  next: string;
  applied: readonly string[];
  failed: readonly string[];
  available: readonly string[];
  marker: UpgradeMarker | undefined;
}): UpgradePlan {
  const { installed, next, applied, failed, available, marker } = input;
  if (marker && marker.to !== next) {
    return {
      kind: "refuse",
      reason: `An upgrade from ${marker.from} to ${marker.to} didn't finish. Finish it with that version's checkout, or put the backup from before it back with ${scriptCommand("prod:recover")} (see the recovery steps it printed).`,
    };
  }
  if (!marker && installed === next) return { kind: "current" };
  if (!marker && compareVersions(next, installed) < 0) {
    return {
      kind: "refuse",
      reason: `This checkout is ${next}, older than the installed ${installed}. Going back to an older version is a recovery from a backup (${scriptCommand("prod:recover")}), not an upgrade.`,
    };
  }
  const known = new Set(available);
  const unknown = applied.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    return {
      kind: "refuse",
      reason: `The database has database updates this version doesn't know (${unknown.join(", ")}). It may belong to a newer version.`,
    };
  }
  const stray = failed.filter((name) => !(marker && known.has(name)));
  if (stray.length > 0) {
    return {
      kind: "refuse",
      reason: `A database update failed earlier and was never resolved (${stray.join(", ")}). Recover from the backup taken before it.`,
    };
  }
  const done = new Set(applied);
  return {
    kind: "proceed",
    pending: available.filter((name) => !done.has(name)),
    resume: marker !== undefined,
  };
}

/**
 * What to do when the upgrade fails at a given point. Before any database update has been
 * applied, the previous version can simply start again. After that, the old image may not
 * understand the database, so the script stops and prints the recovery steps instead.
 */
export function upgradeFailureAction(input: {
  stage: "build" | "backup" | "migrate" | "start";
  appliedBefore: readonly string[];
  appliedAfter: readonly string[] | undefined;
  failedAfter: readonly string[] | undefined;
}): "nothing-changed" | "start-previous" | "stop-and-recover" {
  if (input.stage === "build") return "nothing-changed";
  if (input.stage === "backup") return "start-previous";
  // Unknown database state counts as changed.
  if (input.appliedAfter === undefined || input.failedAfter === undefined)
    return "stop-and-recover";
  if (input.failedAfter.length > 0) return "stop-and-recover";
  const before = new Set(input.appliedBefore);
  return input.appliedAfter.some((name) => !before.has(name))
    ? "stop-and-recover"
    : "start-previous";
}

/** Problems that stop `prod:recover` from restoring this backup into this installation. */
export function recoverProblems(input: {
  project: string;
  name: string;
  manifest: { format?: unknown; stack?: unknown; migrations?: unknown; appVersion?: unknown };
  installedMigrations: readonly string[];
}): string[] {
  const { manifest } = input;
  const problems: string[] = [];
  if (!/^poiesiscodex-\d{8}T\d{6}Z$/.test(input.name))
    problems.push("the folder name isn't a backup name");
  if (manifest.format !== "poiesiscodex-backup") problems.push("it isn't a PoiesisCodex backup");
  if (manifest.stack !== input.project && !fromWindows(manifest.stack)) {
    problems.push(
      `it was made by ${typeof manifest.stack === "string" ? manifest.stack : "another installation"}, not ${input.project}`,
    );
  }
  if (
    !Array.isArray(manifest.migrations) ||
    !manifest.migrations.every((m) => typeof m === "string")
  ) {
    problems.push("its manifest has no list of database updates");
  } else {
    const known = new Set(input.installedMigrations);
    const unknown = manifest.migrations.filter((m) => !known.has(m));
    if (unknown.length > 0) {
      problems.push(
        `it comes from a newer version (${typeof manifest.appVersion === "string" ? manifest.appVersion : "unknown"}) with database updates the installed version doesn't have`,
      );
    }
  }
  return problems;
}
