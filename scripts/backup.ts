// On-demand backup of the development installation (FND-015): a consistent database dump,
// a copy of the stored files and a manifest with row counts and SHA-256 checksums. The
// production stack backs itself up with `pnpm prod:backup` (same format, scripts/lib/backup-core.ts).
//
//   pnpm backup                       back up to BACKUP_ROOT (from .env)
//   pnpm backup --out D:/elsewhere    choose another destination
//
// Development backups are never removed automatically. The backup does NOT contain .env or
// DATA_ENCRYPTION_KEY; keep that key in your recovery procedure, separately from backups.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { BackupFailure, runBackup } from "./lib/backup-core.ts";
import { cliArgs, loadDotEnv } from "./lib/env.ts";
import { runToFile } from "./lib/proc.ts";

loadDotEnv();
const { values } = parseArgs({
  args: cliArgs(),
  options: {
    out: { type: "string" },
    "compose-file": { type: "string", default: "compose.dev.yaml" },
    assets: { type: "string" },
  },
});

const databaseUrl = process.env.DATABASE_URL;
const outRoot = values.out ?? process.env.BACKUP_ROOT;
const assetRoot = path.resolve(values.assets ?? process.env.ASSET_ROOT ?? "./data/assets");
if (!databaseUrl || databaseUrl.includes("__generated_by_setup__")) {
  console.error("DATABASE_URL is not configured. Run `pnpm setup:env` first.");
  process.exit(1);
}
if (!outRoot) {
  console.error("No destination: set BACKUP_ROOT in .env or pass --out <folder>.");
  process.exit(1);
}

const url = new URL(databaseUrl);
const dbName = decodeURIComponent(url.pathname.slice(1));
const dbUser = decodeURIComponent(url.username);
const pkg = JSON.parse(await readFile("package.json", "utf8")) as { version: string };

try {
  await mkdir(path.resolve(outRoot), { recursive: true });
  await mkdir(assetRoot, { recursive: true });
  const result = await runBackup({
    database: { connectionString: databaseUrl },
    outRoot: path.resolve(outRoot),
    assetRoot,
    dump: (snapshot, file) =>
      runToFile(
        "docker",
        [
          "compose",
          "-f",
          values["compose-file"],
          "exec",
          "-T",
          "db",
          "pg_dump",
          "-U",
          dbUser,
          "-d",
          dbName,
          "--format=custom",
          "--no-owner",
          `--snapshot=${snapshot}`,
        ],
        file,
      ),
    appVersion: pkg.version,
    source: "development",
    stack: "development",
    retention: false,
    log: (line) => {
      console.log(line);
    },
  });
  console.log("");
  console.log(`Backup complete: ${result.dir}`);
  console.log(`  database: ${String(result.tables)} tables, ${String(result.rows)} rows`);
  console.log(`  migrations: ${String(result.migrations)}`);
  console.log(`  stored files: ${String(result.files)}`);
  if (result.skippedLinks > 0) {
    console.warn(
      `  WARNING: skipped ${String(result.skippedLinks)} symbolic link(s) in the asset folder.`,
    );
  }
  console.log(
    "  Not included: .env and DATA_ENCRYPTION_KEY (keep them in your recovery procedure).",
  );
} catch (error) {
  const problem = error instanceof BackupFailure ? ` [${error.problem}]` : "";
  console.error(
    `BACKUP FAILED${problem}: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
