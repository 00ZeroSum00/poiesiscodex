// The backup itself (FND-015, FND-024, ADR-134), shared by `pnpm backup` (development) and
// the production stack's one-shot backup service, so both write exactly the same format.
//
// Consistency: row counts, the migration list and pg_dump all read one exported snapshot, so
// they describe the same database state. Asset files are copied afterwards; files are written
// before the rows that reference them and never modified in place, so every file the snapshot
// references is present (extra, unreferenced files are harmless).
//
// Safety: the backup is written into "<name>.partial" and renamed only when complete. On
// failure only that unfinished folder is removed. Retention removes only complete backups
// with a valid manifest made by the same installation (see retention.ts).
//
// Each run is recorded in BackupRun (start after the snapshot, so a backup never contains its
// own unfinished row; finish with sizes or a problem code). The backup does NOT contain .env,
// .env.production or DATA_ENCRYPTION_KEY.
import { randomUUIDv7 } from "node:crypto";
import {
  access,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_NAME,
  RECOVER_ASIDE_PREFIX,
  classifyBackupError,
  type BackupManifest,
  type BackupProblem,
  type BackupPurpose,
  type Stage,
} from "./backup-format.ts";
import { appliedMigrations, countRows } from "./pg-snapshot.ts";
import { copyTree, sha256File, timestamp } from "./proc.ts";
import { planRetention, type RetentionCandidate } from "./retention.ts";

export interface BackupJob {
  /** How to reach the database (node-postgres config; empty = the PG* environment). */
  database: pg.ClientConfig;
  /** Folder that receives poiesiscodex-<time> folders. */
  outRoot: string;
  assetRoot: string;
  /** Writes a custom-format pg_dump of the given snapshot to `file`. */
  dump: (snapshot: string, file: string) => Promise<void>;
  appVersion: string;
  source: "production" | "development";
  /** Installation name written to the manifest; retention only removes its own backups. */
  stack: string;
  retention: boolean;
  /** Retention keeps every backup of the last hours, besides its usual ones. */
  keepRecentHours?: number;
  /** Defaults to "routine"; other purposes are never removed by retention. */
  purpose?: BackupPurpose;
  log: (line: string) => void;
  now?: () => Date;
}

export interface BackupResult {
  dir: string;
  name: string;
  bytes: number;
  files: number;
  tables: number;
  rows: number;
  migrations: number;
  skippedLinks: number;
  removed: string[];
  retentionFailed: boolean;
  destination: { freeBytes: number; totalBytes: number } | null;
}

export class BackupFailure extends Error {
  readonly problem: BackupProblem;
  constructor(problem: BackupProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

/** Records runs in BackupRun. Never fails a backup: a database without the table is skipped. */
class RunRecorder {
  private id: string | null = null;
  private readonly client: pg.Client;
  private readonly log: (line: string) => void;
  constructor(client: pg.Client, log: (line: string) => void) {
    this.client = client;
    this.log = log;
  }

  async start(source: string, appVersion: string): Promise<void> {
    const id = randomUUIDv7();
    try {
      await this.client.query(
        `INSERT INTO "BackupRun" ("id", "source", "appVersion") VALUES ($1, $2, $3)`,
        [id, source, appVersion],
      );
      this.id = id;
    } catch (error) {
      this.warn(error);
    }
  }

  async finish(
    values:
      | { status: "succeeded"; result: BackupResult }
      | { status: "failed"; problem: BackupProblem; destination: BackupResult["destination"] },
  ): Promise<void> {
    if (!this.id) return;
    const ok = values.status === "succeeded";
    const destination = ok ? values.result.destination : values.destination;
    try {
      await this.client.query(
        `UPDATE "BackupRun" SET "status" = $2::"BackupRunStatus", "finishedAt" = now(),
           "name" = $3, "bytes" = $4, "files" = $5, "removed" = $6,
           "destFreeBytes" = $7, "destTotalBytes" = $8, "problem" = $9
         WHERE "id" = $1`,
        [
          this.id,
          values.status,
          ok ? values.result.name : null,
          ok ? values.result.bytes : null,
          ok ? values.result.files : null,
          ok ? values.result.removed.length : null,
          destination?.freeBytes ?? null,
          destination?.totalBytes ?? null,
          ok ? (values.result.retentionFailed ? "retention_failed" : null) : values.problem,
        ],
      );
    } catch (error) {
      this.warn(error);
    }
  }

  private warn(error: unknown): void {
    const raw = (error as { code?: unknown } | null)?.code;
    const code = typeof raw === "string" ? raw : "error";
    // 42P01: the table isn't there yet (a database from before P16-03).
    if (code === "42P01") return;
    this.log(`  Note: this run could not be recorded for Settings → System (${code}).`);
  }
}

async function destinationSpace(dir: string): Promise<BackupResult["destination"]> {
  try {
    const fs = await statfs(dir);
    return { freeBytes: fs.bavail * fs.bsize, totalBytes: fs.blocks * fs.bsize };
  } catch {
    return null;
  }
}

/** Complete backups of this installation in `outRoot`, oldest first. Anything else is ignored. */
export async function recognisedBackups(
  outRoot: string,
  stack: string,
): Promise<RetentionCandidate[]> {
  const found: RetentionCandidate[] = [];
  for (const entry of await readdir(outRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !BACKUP_NAME.test(entry.name)) continue;
    const dir = path.join(outRoot, entry.name);
    try {
      const manifest = JSON.parse(
        await readFile(path.join(dir, "manifest.json"), "utf8"),
      ) as Partial<BackupManifest>;
      if (manifest.format !== BACKUP_FORMAT || manifest.stack !== stack) continue;
      // Kept until the owner removes it: the way back from an upgrade or recovery (P16-04).
      if (manifest.purpose !== undefined && manifest.purpose !== "routine") continue;
      const createdAt = new Date(String(manifest.createdAt));
      if (Number.isNaN(createdAt.getTime())) continue;
      await access(path.join(dir, "SHA256SUMS"));
      await access(path.join(dir, manifest.database?.file ?? "db.dump"));
      found.push({ name: entry.name, createdAt });
    } catch {
      // Not readable as a complete backup: never touched.
    }
  }
  return found.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

export async function runBackup(job: BackupJob): Promise<BackupResult> {
  const now = job.now ?? (() => new Date());
  const client = new pg.Client(job.database);
  const recorderClient = new pg.Client(job.database);
  const recorder = new RunRecorder(recorderClient, job.log);
  const name = `poiesiscodex-${timestamp(now())}`;
  const finalDir = path.join(job.outRoot, name);
  const workDir = `${finalDir}.partial`;
  let workDirCreated = false;
  let succeeded = false;
  let stage: Stage = "destination";
  try {
    await client.connect();
    await recorderClient.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snapshot = (await client.query<{ id: string }>("SELECT pg_export_snapshot() AS id"))
      .rows[0]?.id;
    if (!snapshot) throw new Error("could not export a snapshot");
    await recorder.start(job.source, job.appVersion);
    const serverVersion =
      (await client.query<{ v: string }>("SHOW server_version")).rows[0]?.v ?? "unknown";
    const database =
      (await client.query<{ d: string }>("SELECT current_database() AS d")).rows[0]?.d ?? "";
    const tableCounts = await countRows(client);
    const migrations = await appliedMigrations(client);

    await mkdir(workDir);
    workDirCreated = true;
    const dumpFile = path.join(workDir, "db.dump");
    stage = "dump";
    job.log(`Dumping database "${database}"…`);
    await job.dump(snapshot, dumpFile);
    await client.query("COMMIT");

    stage = "assets";
    job.log("Copying stored files…");
    // Files a recovery set aside (.recover-*) are not stored files of this state.
    const assets = await copyTree(job.assetRoot, path.join(workDir, "assets"), (relative) =>
      relative.startsWith(RECOVER_ASIDE_PREFIX),
    );

    stage = "destination";
    const dumpBytes = (await stat(dumpFile)).size;
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: now().toISOString(),
      appVersion: job.appVersion,
      stack: job.stack,
      source: job.source,
      purpose: job.purpose ?? "routine",
      postgres: { serverVersion, database },
      migrations,
      tableCounts,
      database: { file: "db.dump", bytes: dumpBytes, sha256: await sha256File(dumpFile) },
      assets: { root: "assets", files: assets.files, skippedLinks: assets.skippedLinks },
      notes: [
        "Does not include the settings file (.env or .env.production) or DATA_ENCRYPTION_KEY; keep those in your recovery procedure.",
        "Check it with: pnpm restore <this folder>",
      ],
    };
    await writeFile(path.join(workDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const sums = [
      `${manifest.database.sha256}  db.dump`,
      ...assets.files.map((f) => `${f.sha256}  assets/${f.path}`),
    ];
    await writeFile(path.join(workDir, "SHA256SUMS"), `${sums.join("\n")}\n`);
    await rename(workDir, finalDir);
    succeeded = true;

    const removed: string[] = [];
    let retentionFailed = false;
    if (job.retention) {
      try {
        const plan = planRetention(
          await recognisedBackups(job.outRoot, job.stack),
          undefined,
          job.keepRecentHours,
        );
        for (const old of plan.remove) {
          if (old === name) continue;
          await rm(path.join(job.outRoot, old), { recursive: true });
          removed.push(old);
        }
      } catch {
        retentionFailed = true;
      }
    }

    const result: BackupResult = {
      dir: finalDir,
      name,
      bytes: dumpBytes + assets.files.reduce((sum, f) => sum + f.bytes, 0),
      files: assets.files.length,
      tables: Object.keys(tableCounts).length,
      rows: Object.values(tableCounts).reduce((a, b) => a + b, 0),
      migrations: migrations.length,
      skippedLinks: assets.skippedLinks.length,
      removed,
      retentionFailed,
      destination: await destinationSpace(job.outRoot),
    };
    await recorder.finish({ status: "succeeded", result });
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const problem =
      error instanceof BackupFailure ? error.problem : classifyBackupError(error, stage);
    await recorder.finish({
      status: "failed",
      problem,
      destination: await destinationSpace(job.outRoot),
    });
    const message = error instanceof Error ? error.message : String(error);
    throw new BackupFailure(problem, message);
  } finally {
    // Remove only our own unfinished work folder; a completed backup is never touched here.
    if (!succeeded && workDirCreated)
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    await client.end().catch(() => undefined);
    await recorderClient.end().catch(() => undefined);
  }
}
