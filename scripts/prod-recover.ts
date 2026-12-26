// `pnpm prod:recover <backup>`: puts a backup back into the installed production stack
// (ADR-135).
//   pnpm prod:recover <backup folder>                      checks only; says how to confirm
//   pnpm prod:recover <backup folder> --confirm <name>     recovers
//   … -- --project poiesiscodex-rehearsal-x --port 3231 --settings <file> [--restore-port 5436]
//
// Without --confirm it checks the backup and the installed version and changes nothing. With
// --confirm (the backup's folder name, typed again):
// 1. The isolated restore check (pnpm restore … --cleanup) must print RESTORE VERIFIED.
// 2. The app stops; the recover service restores into a new database, checks it, then swaps
//    database names and stored files. The replaced database and files are KEPT under other
//    names (printed at the end); nothing is deleted.
// 3. Database updates of the installed version run (a backup from an older version is brought
//    up to date), then the app starts and is checked.
// The backup must be inside BACKUP_DIR and made by this installation. Never removes volumes,
// images or data. Prints no secrets.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { cliArgs } from "./lib/env.ts";
import { fromWindows, type BackupManifest } from "./lib/backup-format.ts";
import {
  ProdError,
  appVersion,
  envFileProblems,
  envTargetProblems,
  parseEnvFile,
  parseProdArgs,
  scriptCommand,
  parseUpgradeMarker,
  recoverProblems,
  takeOptions,
  upgradeMarkerFile,
} from "./lib/prod.ts";
import { timestamp } from "./lib/proc.ts";
import {
  Stack,
  checkDocker,
  checkoutMigrations,
  dockerStream,
  imageExists,
  smokeCheck,
  stackState,
  step,
} from "./lib/stack.ts";

const root = path.resolve(import.meta.dirname, "..");

function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const r = path.resolve(p).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

function quoteArg(text: string): string {
  return /[\s"']/.test(text) ? `"${text}"` : text;
}

function restoreCheck(backupPath: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(root, "scripts", "restore.ts"), backupPath, "--cleanup", "--port", String(port)],
      { cwd: root, stdio: "inherit", shell: false },
    );
    child.on("error", reject);
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });
}

async function main(): Promise<number> {
  const { options, positionals, rest } = takeOptions(cliArgs(), ["confirm", "restore-port"]);
  const target = parseProdArgs(rest, root);
  if (positionals.length !== 1) {
    throw new ProdError(
      `Usage: ${scriptCommand("prod:recover")} <backup folder> [--confirm <backup name>]`,
    );
  }
  const restorePort = Number(options.get("restore-port") ?? "5435");
  if (!Number.isInteger(restorePort) || restorePort < 1024 || restorePort > 65535) {
    throw new ProdError("--restore-port must be a whole number from 1024 to 65535.");
  }
  const name = path.basename(target.envFile);
  if (!existsSync(target.envFile)) throw new ProdError(`${name} is missing.`);
  const settings = parseEnvFile(readFileSync(target.envFile, "utf8"));
  const problems = [...envFileProblems(settings), ...envTargetProblems(settings, target)];
  if (problems.length > 0) throw new ProdError(`${name} needs fixing: ${problems.join("; ")}.`);
  const stack = new Stack(root, target, settings);
  const installed = settings.get("POIESIS_VERSION") ?? "";

  const backupPath = path.resolve(positionals[0] ?? "");
  const backupName = path.basename(backupPath);
  const backupDir = settings.get("BACKUP_DIR") ?? "";
  if (!samePath(path.dirname(backupPath), backupDir)) {
    throw new ProdError(
      `The backup must be a folder directly inside the backup folder (${backupDir}); copy it there first. Nothing was changed.`,
    );
  }
  if (!existsSync(path.join(backupPath, "manifest.json"))) {
    throw new ProdError(`${backupPath} has no manifest.json; it isn't a complete backup.`);
  }
  const manifest = JSON.parse(
    readFileSync(path.join(backupPath, "manifest.json"), "utf8"),
  ) as Partial<BackupManifest>;

  // The restore check reads the restored database with the pg package.
  if (!existsSync(path.join(root, "node_modules", "pg"))) {
    throw new ProdError(
      "Recovery needs the project's packages. In this folder, run: npx pnpm@11.28.9 install --frozen-lockfile   Then run this again. Nothing was changed.",
    );
  }
  await checkDocker();
  const state = await stackState(target.project);
  if (state.volumes.length === 0) {
    throw new ProdError(
      `${target.project} isn't installed on this PC. Install it with ${scriptCommand("prod:setup")} first.`,
    );
  }
  const installedMigrations =
    (await stack.migrationsInImage(installed)) ??
    (installed === appVersion(root) ? checkoutMigrations(root) : undefined);
  if (!installedMigrations) {
    throw new ProdError(
      `The ${installed} images are missing, so the backup can't be checked against them.`,
    );
  }
  const found = recoverProblems({
    project: target.project,
    name: backupName,
    manifest,
    installedMigrations,
  });
  if (found.length > 0) {
    throw new ProdError(`This backup can't be put back: ${found.join("; ")}. Nothing was changed.`);
  }
  // The recover step lives in the backup image: this checkout's if built (after a stopped
  // upgrade that is the newer one), else the installed version's.
  const checkout = appVersion(root);
  const imageVersion = (await imageExists(stack.image("backup", checkout)))
    ? checkout
    : (await imageExists(stack.image("backup", installed)))
      ? installed
      : undefined;
  if (!imageVersion) {
    throw new ProdError(
      `No backup image is available for the recovery. Run ${scriptCommand("prod:setup")} or ${scriptCommand("prod:upgrade")} first.`,
    );
  }

  const tables = Object.keys(manifest.tableCounts ?? {}).length;
  const rows = Object.values(manifest.tableCounts ?? {}).reduce((a, b) => a + b, 0);
  const files = manifest.assets?.files.length ?? 0;
  console.log("");
  console.log(`Backup ${backupName}`);
  console.log(`  made ${String(manifest.createdAt)} by version ${String(manifest.appVersion)}`);
  console.log(`  ${String(tables)} tables, ${String(rows)} rows, ${String(files)} stored files`);
  console.log(`Installed: ${target.project} ${installed}`);
  console.log(
    "Recovering replaces everything written since that backup. The current database and stored files are kept under other names, not deleted.",
  );

  const confirm = options.get("confirm");
  if (confirm === undefined) {
    const t = target.rehearsal
      ? ` --project ${target.project} --port ${String(target.port)} --settings ${quoteArg(target.envFile)}`
      : "";
    console.log("");
    console.log("Nothing was changed. To recover from this backup, run:");
    console.log(
      `  ${scriptCommand("prod:recover")} ${quoteArg(backupPath)} --confirm ${backupName}${t}`,
    );
    return 0;
  }
  if (confirm !== backupName) {
    throw new ProdError(`--confirm must be the backup's name, ${backupName}. Nothing was changed.`);
  }

  step("Checking the backup in an isolated database first");
  if ((await restoreCheck(backupPath, restorePort)) !== 0) {
    throw new ProdError("The isolated restore check didn't pass. Nothing was changed.");
  }

  step("Stopping the app");
  if (state.containers.get("db") !== "running") {
    await stack.run(["up", "-d", "--wait", "db"], "Starting the database");
  }
  await stack.stopApp();

  step("Recovering (the replaced database and files are kept)");
  const stamp = timestamp().toLowerCase();
  const db = settings.get("POSTGRES_DB") ?? "";
  const code = await dockerStream(
    [
      ...stack.compose,
      "--profile",
      "recover",
      "run",
      "--rm",
      "-T",
      "-e",
      `RECOVER_NAME=${backupName}`,
      "-e",
      `RECOVER_STAMP=${stamp}`,
      "recover",
    ],
    stack.env(imageVersion),
    root,
  );
  if (code === 1) {
    step(`Nothing changed; starting ${installed} again`);
    await stack.startApp(installed);
    throw new ProdError(
      "The recovery failed before changing anything (see above). The app is running again as before.",
    );
  }
  if (code !== 0) {
    throw new ProdError(
      `The recovery stopped part way (see above). The app is stopped. The replaced database is kept as ${db}_before_recover_${stamp}. docs/OPERATIONS.md, "Upgrades and recovery", says what to do.`,
    );
  }

  step(`Applying ${installed}'s database updates (if the backup is older)`);
  await stack.run(["run", "--rm", "-T", "migrate"], "The database update", installed);

  step(`Starting ${installed} and checking it`);
  await stack.startApp(installed);
  const smoke = await smokeCheck(target.port, stack.image("app", installed), target.project);
  if (smoke.length > 0)
    throw new ProdError(`The app started but the smoke check failed: ${smoke.join("; ")}.`);

  const markerFile = upgradeMarkerFile(target);
  if (existsSync(markerFile)) {
    const marker = parseUpgradeMarker(readFileSync(markerFile, "utf8"));
    rmSync(markerFile);
    if (marker)
      console.log(`  The unfinished upgrade to ${marker.to} is closed; ${installed} runs.`);
  }

  if (fromWindows(manifest.stack)) {
    console.log("");
    console.log("  These books come from PoiesisCodex for Windows, which signs in by itself.");
    console.log(
      `  Set a password with ${scriptCommand("prod:reset-password")}; it also shows the address to sign in with. Keys of cloud AI services have to be entered again.`,
    );
  }

  console.log("");
  console.log(`RECOVERED ${target.project} from ${backupName}`);
  console.log(`  open http://localhost:${String(target.port)}`);
  console.log(`  kept database: ${db}_before_recover_${stamp}`);
  console.log(`  kept stored files: .recover-previous-${stamp} (inside the stored-files volume)`);
  console.log(
    '  Remove them once you\'re sure; docs/OPERATIONS.md, "Upgrades and recovery", has the commands.',
  );
  console.log(
    `  Settings → System only knows backups made up to that backup; run ${scriptCommand("prod:backup")} now to start a fresh record.`,
  );
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error("");
  console.error(error instanceof ProdError ? error.message : `Recovery failed: ${String(error)}`);
  process.exitCode = 1;
}
