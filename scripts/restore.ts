// Restore a backup into an ISOLATED Compose project and verify it (FND-016).
//
//   pnpm restore D:/PoiesisCodexBackups/poiesiscodex-20261213T010203Z
//   pnpm restore <backup> --port 5436          use another local port
//   pnpm restore <backup> --cleanup            remove the test restore (database and the
//                                              re-checked copy of the files) afterwards
//
// What it does:
//   1. Verifies every file in the backup against the manifest checksums.
//   2. Starts a new database in its own Compose project (poiesiscodex-restore-<timestamp>)
//      on 127.0.0.1, separate from the live/dev database, and restores the dump into it.
//   3. Compares migrations and row counts with the manifest.
//   4. Copies assets into a new folder next to the backup and re-checks their hashes.
//
// It never overwrites the live instance. Promoting a verified restore to live is a separate,
// owner-approved step (see docs/OPERATIONS.md).
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { BACKUP_FORMAT, type BackupManifest } from "./lib/backup-format.ts";
import { cliArgs } from "./lib/env.ts";
import { appliedMigrations, countRows } from "./lib/pg-snapshot.ts";
import { copyTree, run, runFromFile, runOrThrow, sha256File, timestamp } from "./lib/proc.ts";

const { values, positionals } = parseArgs({
  args: cliArgs(),
  allowPositionals: true,
  options: {
    port: { type: "string", default: "5435" },
    cleanup: { type: "boolean", default: false },
    "assets-out": { type: "string" },
  },
});

const backupDir = positionals[0] ? path.resolve(positionals[0]) : undefined;
if (!backupDir) {
  console.error("Usage: pnpm restore <backup folder> [--port 5435] [--cleanup]");
  process.exit(64);
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 5434 || port === 5433) {
  console.error("Choose a free local port other than 5433/5434 (the dev databases).");
  process.exit(64);
}

const project = `poiesiscodex-restore-${timestamp().toLowerCase()}`;
const restoreEnv = {
  ...process.env,
  RESTORE_DB_USER: "poiesis",
  RESTORE_DB_PASSWORD: randomBytes(24).toString("base64url"),
  RESTORE_DB_NAME: "poiesis",
  RESTORE_DB_PORT: String(port),
};
const compose = ["compose", "-p", project, "-f", "compose.restore.yaml"];

function fail(message: string): never {
  throw new Error(message);
}

async function verifyBackupFiles(manifest: BackupManifest): Promise<void> {
  const dumpHash = await sha256File(path.join(backupDir as string, manifest.database.file));
  if (dumpHash !== manifest.database.sha256) fail("db.dump checksum does not match the manifest");
  for (const file of manifest.assets.files) {
    const hash = await sha256File(path.join(backupDir as string, manifest.assets.root, file.path));
    if (hash !== file.sha256) fail(`asset checksum mismatch: ${file.path}`);
  }
}

// Safety: this script only ever removes projects it named itself.
if (!project.startsWith("poiesiscodex-restore-")) throw new Error("unexpected project name");

let started = false;
let passed = false;
let createdAssetsOut: string | undefined;
try {
  const manifest = JSON.parse(
    await readFile(path.join(backupDir, "manifest.json"), "utf8"),
  ) as BackupManifest;
  // The file comes from disk, so check its declared format at runtime.
  if ((manifest.format as string) !== BACKUP_FORMAT)
    fail("not a PoiesisCodex backup (manifest format)");
  console.log(`Backup ${path.basename(backupDir)} from ${manifest.createdAt}`);

  console.log("1/4 Verifying checksums…");
  await verifyBackupFiles(manifest);

  console.log(`2/4 Starting isolated database "${project}" on 127.0.0.1:${port}…`);
  started = true;
  await runOrThrow("docker", [...compose, "up", "-d", "--wait"], { env: restoreEnv });
  const restored = await runFromFile(
    "docker",
    [
      ...compose,
      "exec",
      "-T",
      "db",
      "pg_restore",
      "-U",
      "poiesis",
      "-d",
      "poiesis",
      "--no-owner",
      "--exit-on-error",
    ],
    path.join(backupDir, manifest.database.file),
  );
  if (restored.code !== 0) fail(`pg_restore failed: ${restored.stderr.trim()}`);

  console.log("3/4 Comparing migrations and row counts…");
  const client = new pg.Client({
    host: "127.0.0.1",
    port,
    user: "poiesis",
    password: restoreEnv.RESTORE_DB_PASSWORD,
    database: "poiesis",
  });
  await client.connect();
  const migrations = await appliedMigrations(client);
  const counts = await countRows(client);
  const owners = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM "User" u JOIN "Account" a ON a."userId" = u.id
     WHERE u.role = 'owner' AND a."providerId" = 'credential' AND a.password IS NOT NULL`,
  );
  await client.end();
  if (JSON.stringify(migrations) !== JSON.stringify(manifest.migrations))
    fail("migration list differs");
  const mismatches = Object.entries(manifest.tableCounts).filter(
    ([table, n]) => counts[table] !== n,
  );
  if (mismatches.length > 0) {
    fail(
      `row counts differ: ${mismatches.map(([t, n]) => `${t} expected ${n} got ${counts[t] ?? "missing"}`).join(", ")}`,
    );
  }
  if (Object.keys(counts).length !== Object.keys(manifest.tableCounts).length)
    fail("table list differs");

  console.log("4/4 Restoring assets to a separate folder and re-checking hashes…");
  const assetsOut = path.resolve(
    values["assets-out"] ?? `${backupDir}.restored-assets-${timestamp()}`,
  );
  await access(assetsOut).then(
    () => fail(`${assetsOut} already exists; refusing to overwrite`),
    () => undefined,
  );
  await mkdir(assetsOut, { recursive: true });
  createdAssetsOut = assetsOut;
  const copied = await copyTree(path.join(backupDir, manifest.assets.root), assetsOut);
  const expected = new Map(manifest.assets.files.map((f) => [f.path, f.sha256]));
  if (copied.files.length !== expected.size) fail("asset file count differs");
  for (const file of copied.files) {
    if (expected.get(file.path) !== file.sha256) fail(`restored asset differs: ${file.path}`);
  }

  passed = true;
  const rows = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log("");
  console.log("RESTORE VERIFIED");
  console.log(`  tables: ${Object.keys(counts).length}, rows: ${rows} (all match the manifest)`);
  console.log(`  migrations: ${migrations.length} (match)`);
  console.log(`  owner account with password: ${owners.rows[0]?.n === "1" ? "present" : "absent"}`);
  console.log(`  assets: ${copied.files.length} files (hashes match) → ${assetsOut}`);
  console.log(
    `  RESTORE_SUMMARY ${JSON.stringify({ project, port, tables: Object.keys(counts).length, rows, assets: copied.files.length, assetsOut })}`,
  );
} catch (error) {
  console.error(`RESTORE FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (createdAssetsOut && (values.cleanup || !passed)) {
    // Only the copy this run made; the backup itself is never touched.
    await rm(createdAssetsOut, { recursive: true, force: true }).catch(() => undefined);
    console.log("Removed the re-checked copy of the stored files.");
  }
  if (started && (values.cleanup || !passed)) {
    // Remove only the throwaway project this run created (never the dev/live project).
    const down = await run("docker", ["compose", "-p", project, "down", "-v"], { env: restoreEnv });
    console.log(
      down.code === 0
        ? `Removed test restore project ${project}.`
        : `Could not remove ${project}; remove it with: docker compose -p ${project} down -v`,
    );
  } else if (started) {
    console.log("");
    console.log(`The restored database is still running for inspection (project ${project}).`);
    console.log(`Remove it when done: docker compose -p ${project} down -v`);
  }
}
