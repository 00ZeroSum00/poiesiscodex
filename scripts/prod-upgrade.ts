// `pnpm prod:upgrade`: upgrades the installed production stack to this checkout's version
// (ADR-135).
//   pnpm prod:upgrade
//   pnpm prod:upgrade -- --project poiesiscodex-rehearsal-x --port 3231 --settings <file>   (tests)
//
// 1. Checks: installed version (settings file) older than this checkout; database updates known.
// 2. Builds the new version's images while the old version keeps running.
// 3. Stops the app and takes a backup (kept until you remove it). If the backup fails, the old
//    version starts again and nothing has changed.
// 4. Runs the new database updates once (migrate service).
// 5. Starts the new version, waits until it is healthy and runs a smoke check.
// 6. Only then records the new version in the settings file.
// If something fails before any database update was applied, the previous version starts
// again. After that, starting the old image is not a way back (it may not understand the
// updated database), so the script stops the app and prints the recovery steps: run it again
// once the problem is fixed, or put the backup from step 3 back with `pnpm prod:recover`.
// While an upgrade is unfinished, <settings>.upgrade.json records it. Never removes volumes,
// images or data. Prints no secrets.
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { cliArgs } from "./lib/env.ts";
import {
  ProdError,
  appVersion,
  envFileProblems,
  envTargetProblems,
  parseEnvFile,
  parseProdArgs,
  scriptCommand,
  parseUpgradeMarker,
  planUpgrade,
  setEnvValue,
  upgradeFailureAction,
  upgradeMarkerFile,
  type UpgradeMarker,
} from "./lib/prod.ts";
import {
  Stack,
  checkDocker,
  checkoutMigrations,
  replaceFile,
  smokeCheck,
  stackState,
  step,
  writeNew,
} from "./lib/stack.ts";

const root = path.resolve(import.meta.dirname, "..");

function quoteArg(text: string): string {
  return /[\s"']/.test(text) ? `"${text}"` : text;
}

function targetArgs(stack: Stack): string {
  const t = stack.target;
  return t.rehearsal
    ? ` -- --project ${t.project} --port ${String(t.port)} --settings ${quoteArg(t.envFile)}`
    : "";
}

function printRecovery(stack: Stack, marker: UpgradeMarker, reason: string): void {
  const backupDir = stack.settings.get("BACKUP_DIR") ?? "";
  const backupPath = `${backupDir.replace(/[\\/]+$/, "")}/${marker.backup}`;
  console.error("");
  console.error(`UPGRADE STOPPED: ${reason}`);
  console.error(
    `The database was changed for ${marker.to} (a database update ran, at least in part), so the previous version (${marker.from}) can't simply start again. The app is stopped. The backup below holds your data as it was just before the upgrade.`,
  );
  console.error("");
  console.error("Choose one:");
  console.error(`  • Fix the problem and run the upgrade again; it continues where it stopped:`);
  console.error(`      ${scriptCommand("prod:upgrade")}${targetArgs(stack)}`);
  console.error(
    `  • Go back to ${marker.from} with the backup taken just before the upgrade (${marker.backup}). This first checks the backup and tells you how to confirm:`,
  );
  console.error(
    `      ${scriptCommand("prod:recover")} ${quoteArg(backupPath)}${targetArgs(stack)}`,
  );
  console.error("");
  console.error('docs/OPERATIONS.md, "Upgrades and recovery", explains both.');
}

async function main(): Promise<number> {
  const target = parseProdArgs(cliArgs(), root);
  const name = path.basename(target.envFile);
  if (!existsSync(target.envFile)) {
    throw new ProdError(`${name} is missing. Install with ${scriptCommand("prod:setup")} first.`);
  }
  const settings = parseEnvFile(readFileSync(target.envFile, "utf8"));
  const problems = [...envFileProblems(settings), ...envTargetProblems(settings, target)];
  if (problems.length > 0) throw new ProdError(`${name} needs fixing: ${problems.join("; ")}.`);
  const stack = new Stack(root, target, settings);
  const installed = settings.get("POIESIS_VERSION") ?? "";
  const next = appVersion(root);
  const markerFile = upgradeMarkerFile(target);
  const marker = existsSync(markerFile)
    ? parseUpgradeMarker(readFileSync(markerFile, "utf8"))
    : undefined;
  if (existsSync(markerFile) && !marker) {
    throw new ProdError(`${path.basename(markerFile)} can't be read. Nothing was changed.`);
  }

  await checkDocker();
  const state = await stackState(target.project);
  if (state.volumes.length === 0) {
    throw new ProdError(
      `${target.project} isn't installed on this PC. Use ${scriptCommand("prod:setup")}.`,
    );
  }

  step("Checking the installed version and its database");
  if (state.containers.get("db") !== "running") {
    await stack.run(["up", "-d", "--wait", "db"], "Starting the database");
  }
  const before = await stack.migrationState();
  if (!before)
    throw new ProdError("The database's record of updates can't be read. Nothing was changed.");
  const available = checkoutMigrations(root);
  const plan = planUpgrade({
    installed,
    next,
    applied: before.applied,
    failed: before.failed,
    available,
    marker,
  });
  if (plan.kind === "current") {
    console.log(`  ${target.project} already runs ${installed}. Nothing to do.`);
    return 0;
  }
  if (plan.kind === "refuse") throw new ProdError(`${plan.reason} Nothing was changed.`);
  console.log(`  ${installed} → ${next}`);
  console.log(
    plan.pending.length === 0
      ? "  No database updates in this upgrade."
      : `  Database updates to apply: ${plan.pending.join(", ")}`,
  );
  if (plan.resume && marker) {
    console.log(
      `  Continuing the upgrade that stopped; the backup from before it is ${marker.backup}.`,
    );
  }

  if (!plan.resume) {
    // Before the long build: the upgrade can't go ahead without a backup.
    step("Checking the backup folder");
    const problem = await stack.checkBackupDestination();
    if (problem) {
      await stack.recordBackupFailure(problem, installed);
      throw new ProdError(
        `The backup folder can't be used (${problem}). The upgrade needs a backup first. Nothing was changed; ${installed} keeps running.`,
      );
    }
  }

  step(`Building ${next} (the running version keeps working meanwhile)`);
  await stack.run(["--profile", "backup", "build"], "Building the new version", next);

  let current: UpgradeMarker;
  if (plan.resume && marker) {
    current = marker;
    step("Stopping the app");
    await stack.stopApp();
  } else {
    step("Stopping the app and taking a backup first");
    await stack.stopApp();
    const since = await stack.dbNow();
    // The new version's backup image (just built; same format and PostgreSQL build), so the
    // backup is labelled "pre-upgrade" and kept; the manifest names the installed version.
    try {
      await stack.backup({ imageVersion: next, dataVersion: installed, purpose: "pre-upgrade" });
    } catch (error) {
      step(`Starting ${installed} again`);
      await stack.startApp(installed);
      throw new ProdError(
        `${error instanceof Error ? error.message : String(error)} The upgrade stopped before changing anything; ${installed} is running again.`,
      );
    }
    const backup = await stack.backupSince(since);
    if (!backup) {
      step(`Starting ${installed} again`);
      await stack.startApp(installed);
      throw new ProdError(
        `The backup finished but its record can't be found. The upgrade stopped before changing anything; ${installed} is running again.`,
      );
    }
    current = { from: installed, to: next, backup, startedAt: new Date().toISOString() };
    writeNew(markerFile, `${JSON.stringify(current, null, 2)}\n`);
  }

  const appliedBefore = before.applied;
  const failAfter = async (stage: "migrate" | "start", reason: string): Promise<number> => {
    const after = await stack.migrationState();
    const action = plan.resume
      ? "stop-and-recover"
      : upgradeFailureAction({
          stage,
          appliedBefore,
          appliedAfter: after?.applied,
          failedAfter: after?.failed,
        });
    if (action === "start-previous") {
      step(`Nothing in the database changed; starting ${current.from} again`);
      await stack.startApp(current.from);
      rmSync(markerFile);
      console.error("");
      console.error(
        `UPGRADE FAILED: ${reason} No database update was applied, so ${current.from} is running again. The backup ${current.backup} was kept.`,
      );
      return 1;
    }
    await stack.stopApp().catch(() => undefined);
    printRecovery(stack, current, reason);
    return 1;
  };

  step("Applying database updates");
  try {
    await stack.run(["run", "--rm", "-T", "migrate"], "The database update", next);
  } catch (error) {
    return failAfter("migrate", error instanceof Error ? error.message : String(error));
  }

  step(`Starting ${next} and checking it`);
  try {
    await stack.startApp(next);
    const smoke = await smokeCheck(target.port, stack.image("app", next), target.project);
    if (smoke.length > 0) throw new ProdError(`The smoke check failed: ${smoke.join("; ")}.`);
  } catch (error) {
    return failAfter("start", error instanceof Error ? error.message : String(error));
  }

  replaceFile(
    target.envFile,
    setEnvValue(readFileSync(target.envFile, "utf8"), "POIESIS_VERSION", next),
  );
  rmSync(markerFile);
  const url = `http://localhost:${String(target.port)}`;
  console.log("");
  console.log(`UPGRADED ${target.project} from ${current.from} to ${next}`);
  console.log(`  open ${url}`);
  console.log(`  backup from before the upgrade: ${current.backup} (kept until you remove it)`);
  console.log(
    `  the ${current.from} images are kept; remove them when you're happy: docker image rm ${["app", "migrate", "backup"].map((k) => stack.image(k as "app", current.from)).join(" ")}`,
  );
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error("");
  console.error(error instanceof ProdError ? error.message : `Upgrade failed: ${String(error)}`);
  process.exitCode = 1;
}
