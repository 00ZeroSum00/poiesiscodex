// Runs INSIDE the production stack's one-shot recover container (ADR-135); started by
// `pnpm prod:recover … --confirm`, never by hand, after the isolated restore check passed and
// with the app stopped. Nothing is deleted:
//   1. checks the backup's files against its manifest;
//   2. restores the database into a NEW database and compares every table's row count and
//      the database updates with the manifest (on failure the new database is dropped and
//      nothing else has changed);
//   3. copies the stored files into a staging folder and checks every hash;
//   4. renames the live database to <name>_before_recover_<time> and the restored one to the
//      live name (renamed back if the second step fails);
//   5. moves the live stored files into .recover-previous-<time> and the staged ones in.
// Prints no secrets and no host paths. Exit code 0 = recovered, 1 = nothing changed,
// 2 = the database was swapped but the stored files weren't (it says what to do).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import {
  BACKUP_FORMAT,
  BACKUP_NAME,
  RECOVER_ASIDE_PREFIX,
  fromWindows,
  type BackupManifest,
} from "./lib/backup-format.ts";
import { appliedMigrations, countRows } from "./lib/pg-snapshot.ts";
import { copyTree, run } from "./lib/proc.ts";

const ASSETS = "/data/assets";
const BACKUPS = "/backups";

class RecoverError extends Error {}

function fail(message: string): never {
  throw new RecoverError(message);
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => {
        resolve(hash.digest("hex"));
      });
  });
}

function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

const stack = process.env.RECOVER_STACK ?? "";
const name = process.env.RECOVER_NAME ?? "";
const live = process.env.PGDATABASE ?? "";
if (!/^poiesiscodex(-rehearsal-[a-z0-9-]+)?$/.test(stack)) {
  console.error("RECOVER_STACK is not set to this installation's project name.");
  process.exit(1);
}
if (!BACKUP_NAME.test(name)) {
  console.error("RECOVER_NAME is not a backup folder name.");
  process.exit(1);
}
if (!/^[a-z_][a-z0-9_]{0,30}$/.test(live)) {
  console.error("PGDATABASE is not a plain database name.");
  process.exit(1);
}

// The host script picks the time stamp, so it knows the kept names without parsing output.
const stamp = process.env.RECOVER_STAMP ?? "";
if (!/^\d{8}t\d{6}z$/.test(stamp)) {
  console.error("RECOVER_STAMP is not a time stamp.");
  process.exit(1);
}
const restored = `${live}_recover_${stamp}`;
const previous = `${live}_before_recover_${stamp}`;
const staging = path.join(ASSETS, `${RECOVER_ASIDE_PREFIX}staging-${stamp}`);
const aside = path.join(ASSETS, `${RECOVER_ASIDE_PREFIX}previous-${stamp}`);
const backupDir = path.join(BACKUPS, name);

const admin = new pg.Client({ database: "postgres" });
let createdRestored = false;
let createdStaging = false;
let swapped = false;
try {
  console.log("1/5 Checking the backup's files…");
  const manifest = JSON.parse(
    await readFile(path.join(backupDir, "manifest.json"), "utf8"),
  ) as BackupManifest;
  if ((manifest.format as string) !== BACKUP_FORMAT) fail("not a PoiesisCodex backup");
  if (manifest.stack !== stack && !fromWindows(manifest.stack))
    fail("the backup was made by another installation");
  if ((await sha256(path.join(backupDir, manifest.database.file))) !== manifest.database.sha256)
    fail("the database file doesn't match its checksum");
  for (const file of manifest.assets.files) {
    const hash = await sha256(path.join(backupDir, manifest.assets.root, file.path));
    if (hash !== file.sha256) fail(`a stored file doesn't match its checksum (${file.path})`);
  }

  console.log("2/5 Restoring the database into a new database and comparing it…");
  await admin.connect();
  await admin.query(`CREATE DATABASE ${ident(restored)} TEMPLATE template0`);
  createdRestored = true;
  const pgRestore = await run("pg_restore", [
    "--no-owner",
    "--exit-on-error",
    "-d",
    restored,
    path.join(backupDir, manifest.database.file),
  ]);
  if (pgRestore.code !== 0) fail(`pg_restore failed: ${pgRestore.stderr.trim().slice(0, 500)}`);
  const check = new pg.Client({ database: restored });
  await check.connect();
  const counts = await countRows(check);
  const migrations = await appliedMigrations(check);
  await check.end();
  if (JSON.stringify(migrations) !== JSON.stringify(manifest.migrations))
    fail("the restored database updates differ from the manifest");
  const expected = Object.entries(manifest.tableCounts);
  if (expected.length !== Object.keys(counts).length) fail("the restored table list differs");
  const differing = expected.filter(([table, n]) => counts[table] !== n).map(([t]) => t);
  if (differing.length > 0) fail(`restored row counts differ: ${differing.join(", ")}`);
  const rows = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(`  ${String(expected.length)} tables, ${String(rows)} rows: match`);

  console.log("3/5 Copying the stored files to a staging folder and checking them…");
  await mkdir(staging);
  createdStaging = true;
  const copied = await copyTree(path.join(backupDir, manifest.assets.root), staging);
  const wanted = new Map(manifest.assets.files.map((f) => [f.path, f.sha256]));
  if (copied.files.length !== wanted.size) fail("the stored file count differs");
  for (const file of copied.files) {
    if (wanted.get(file.path) !== file.sha256) fail(`a copied file differs (${file.path})`);
  }
  console.log(`  ${String(copied.files.length)} files: match`);

  console.log("4/5 Swapping the databases (the replaced one is kept)…");
  await admin.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
    [live],
  );
  await admin.query(`ALTER DATABASE ${ident(live)} RENAME TO ${ident(previous)}`);
  try {
    await admin.query(`ALTER DATABASE ${ident(restored)} RENAME TO ${ident(live)}`);
  } catch (error) {
    await admin.query(`ALTER DATABASE ${ident(previous)} RENAME TO ${ident(live)}`);
    throw error;
  }
  swapped = true;
  createdRestored = false;

  console.log("5/5 Swapping the stored files (the replaced ones are set aside)…");
  await mkdir(aside);
  for (const entry of await readdir(ASSETS)) {
    if (entry.startsWith(RECOVER_ASIDE_PREFIX)) continue;
    await rename(path.join(ASSETS, entry), path.join(aside, entry));
  }
  for (const entry of await readdir(staging)) {
    await rename(path.join(staging, entry), path.join(ASSETS, entry));
  }
  await rmdir(staging);
  createdStaging = false;

  console.log("");
  console.log(`RECOVERED from ${name}`);
  console.log(`  kept database: ${previous}`);
  console.log(`  kept stored files: ${path.basename(aside)} (inside the stored-files volume)`);
  console.log(
    `  RECOVER_SUMMARY ${JSON.stringify({ name, previousDatabase: previous, previousFiles: path.basename(aside), tables: expected.length, rows, files: copied.files.length })}`,
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (swapped) {
    console.error(
      `RECOVER INCOMPLETE: the database was recovered but the stored files were not swapped: ${message}`,
    );
    console.error(
      `  The checked copy of the backup's files is in ${path.basename(staging)}; the earlier files are in ${path.basename(aside)} or still in place.`,
    );
    process.exitCode = 2;
  } else {
    console.error(`RECOVER FAILED (nothing changed): ${message}`);
    process.exitCode = 1;
  }
} finally {
  if (createdRestored) {
    // Our own unfinished copy; the live database was never touched.
    await admin.query(`DROP DATABASE IF EXISTS ${ident(restored)}`).catch(() => undefined);
  }
  if (createdStaging && !swapped) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
  await admin.end().catch(() => undefined);
}
