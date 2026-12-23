// Runs INSIDE the production stack's one-shot backup container (ADR-134); started by
// `pnpm prod:backup`, never by hand. Reads the database over the internal network (PG*
// variables), the stored files from a read-only mount at /data/assets, and writes
// poiesiscodex-<time> folders to /backups (the host's BACKUP_DIR), then applies retention.
// Prints no secrets and no host paths. Exit code 0 = backup made, 1 = failed.
import { readFileSync } from "node:fs";
import { BackupFailure, runBackup } from "./lib/backup-core.ts";
import { BACKUP_PURPOSES, type BackupPurpose } from "./lib/backup-format.ts";
import { runToFile } from "./lib/proc.ts";

const stack = process.env.BACKUP_STACK ?? "";
if (!/^poiesiscodex(-rehearsal-[a-z0-9-]+)?$/.test(stack)) {
  console.error("BACKUP_STACK is not set to this installation's project name.");
  process.exit(1);
}
const purposeText = process.env.BACKUP_PURPOSE ?? "routine";
if (!(BACKUP_PURPOSES as readonly string[]).includes(purposeText)) {
  console.error("BACKUP_PURPOSE is not a known purpose.");
  process.exit(1);
}
const purpose = purposeText as BackupPurpose;
// prod:upgrade may run a newer image's backup for the installed version; the manifest must
// name the version that wrote the data.
const imageVersion = (JSON.parse(readFileSync("/app/package.json", "utf8")) as { version: string })
  .version;
const override = process.env.BACKUP_APP_VERSION ?? "";
if (override !== "" && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(override)) {
  console.error("BACKUP_APP_VERSION is not a version.");
  process.exit(1);
}
const version = override || imageVersion;

try {
  const result = await runBackup({
    database: {},
    outRoot: "/backups",
    assetRoot: "/data/assets",
    dump: (snapshot, file) =>
      runToFile("pg_dump", ["--format=custom", "--no-owner", `--snapshot=${snapshot}`], file),
    appVersion: version,
    source: "production",
    stack,
    retention: true,
    purpose,
    log: (line) => {
      console.log(line);
    },
  });
  console.log("");
  console.log(
    `Backup complete: ${result.name}${purpose === "routine" ? "" : ` (${purpose}, kept until you remove it)`}`,
  );
  console.log(
    `  database: ${String(result.tables)} tables, ${String(result.rows)} rows, ${String(result.migrations)} migrations`,
  );
  console.log(
    `  stored files: ${String(result.files)}; total ${String(Math.round(result.bytes / 1024))} KiB`,
  );
  if (result.skippedLinks > 0)
    console.log(`  Skipped ${String(result.skippedLinks)} symbolic link(s).`);
  console.log(
    result.retentionFailed
      ? "  Old backups could NOT be removed this time; check the backup folder."
      : `  Old backups removed: ${result.removed.length === 0 ? "none" : result.removed.join(", ")}`,
  );
  if (result.destination) {
    console.log(
      `  Free on the backup drive: ${String(Math.round(result.destination.freeBytes / 1024 ** 3))} GiB`,
    );
  }
} catch (error) {
  const problem = error instanceof BackupFailure ? error.problem : "unexpected";
  // Host paths never reach this container; the message names container paths at most.
  console.error(
    `BACKUP FAILED [${problem}]: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
