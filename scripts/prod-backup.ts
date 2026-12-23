// `pnpm prod:backup`: backs up the production stack now (ADR-134). The daily Windows Task
// Scheduler entry runs exactly this (docs/OPERATIONS.md).
//   pnpm prod:backup
//   pnpm prod:backup -- --project poiesiscodex-rehearsal-x --port 3231 --settings <file>   (tests)
//
// 1. Checks the backup folder (BACKUP_DIR in the settings file) can be written. If it can't,
//    records a failed run so Settings → System shows it, and stops.
// 2. Runs the stack's one-shot backup service: database snapshot dump, read-only copy of the
//    stored files, manifest and checksums, `.partial` rename, then retention (7 daily,
//    4 weekly, 6 monthly; only complete backups of this installation are ever removed).
// Exit code 0 = backup made, 1 = failed. Prints no secrets.
import { spawn } from "node:child_process";
import { randomUUIDv7 } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { backupAccessWarning, broadReaders } from "./lib/backup-access.ts";
import type { BackupProblem } from "./lib/backup-format.ts";
import { classifyBackupError } from "./lib/backup-format.ts";
import { cliArgs } from "./lib/env.ts";
import {
  ProdError,
  appVersion,
  composeArgs,
  dockerEnv,
  envFileProblems,
  envTargetProblems,
  parseEnvFile,
  parseProdArgs,
  scriptCommand,
} from "./lib/prod.ts";
import { run } from "./lib/proc.ts";

const root = path.resolve(import.meta.dirname, "..");

async function checkDestination(dir: string): Promise<BackupProblem | undefined> {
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

const PROBLEM_TEXT: Partial<Record<BackupProblem, string>> = {
  destination_missing: "the backup folder or its drive isn't available",
  destination_unwritable: "the backup folder can't be written to",
  destination_full: "the backup drive is full",
};

try {
  const target = parseProdArgs(cliArgs(), root);
  if (!existsSync(target.envFile)) {
    throw new ProdError(
      `${path.basename(target.envFile)} is missing. Run ${scriptCommand("prod:setup")} first.`,
    );
  }
  const env = parseEnvFile(readFileSync(target.envFile, "utf8"));
  const problems = [...envFileProblems(env), ...envTargetProblems(env, target)];
  if (problems.length > 0) {
    throw new ProdError(`${path.basename(target.envFile)} needs fixing: ${problems.join("; ")}.`);
  }
  const backupDir = env.get("BACKUP_DIR") ?? "";
  const compose = composeArgs(target, root);
  const envVars = dockerEnv(process.env, env.keys());
  console.log(`Backing up ${target.project} to ${backupDir}`);

  const problem = await checkDestination(backupDir);
  if (problem) {
    // Record the failure so the app shows it; this works while the database is running.
    const version = appVersion(root);
    const recorded = await run(
      "docker",
      [
        ...compose,
        "exec",
        "-T",
        "db",
        "psql",
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        env.get("POSTGRES_USER") ?? "",
        "-d",
        env.get("POSTGRES_DB") ?? "",
        "-c",
        `INSERT INTO "BackupRun" ("id", "source", "status", "finishedAt", "appVersion", "problem")
         VALUES ('${randomUUIDv7()}', 'production', 'failed', now(), '${version}', '${problem}')`,
      ],
      { cwd: root, env: envVars },
    );
    throw new ProdError(
      `Backup failed: ${PROBLEM_TEXT[problem] ?? problem}. ` +
        (recorded.code === 0
          ? "Settings → System shows it."
          : "It could not be recorded either (is the stack running?)."),
    );
  }

  // Readable by every account on this PC? Warn, but back up anyway (P16-07).
  const access = backupAccessWarning(backupDir, broadReaders(backupDir));
  if (access) console.warn(access);

  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(
      "docker",
      [
        ...compose,
        "--profile",
        "backup",
        "run",
        "--rm",
        "-T",
        "-e",
        `BACKUP_STACK=${target.project}`,
        "backup",
      ],
      { cwd: root, env: envVars, stdio: "inherit", shell: false },
    );
    child.on("error", reject);
    child.on("close", (exit) => {
      resolve(exit ?? 1);
    });
  });
  if (code !== 0)
    throw new ProdError("Backup failed (see above). Settings → System shows the last result.");
} catch (error) {
  if (!(error instanceof ProdError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
