# PoiesisCodex — operations

Status: release 1.3.1 (23 December 2026). Production runs on this PC, on 1.3.1 since 23 December 2026; its runbook is [**Production on this PC**](#production-on-this-pc-phase-16-adr-133) below, starting with [the runbook at a glance](#runbook-at-a-glance). The first sections describe the development setup. Commands run from the repository root in PowerShell (use `pnpm.cmd`) or Git Bash. What this release does not do: [`KNOWN_LIMITATIONS.md`](KNOWN_LIMITATIONS.md).

**Installing on another computer?** Start with [`INSTALL.md`](INSTALL.md). In this document “this PC” is the computer PoiesisCodex was built on; its backups are in `D:\PoiesisCodexBackups\production`. Read your own backup folder and your own PoiesisCodex folder instead. Without pnpm, `pnpm prod:backup` is `node scripts/prod-backup.ts`, and the other `prod:` commands work the same way.

## Ports and names on this PC

| Thing                             | Value                                                      | Notes                                                       |
| --------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| Dev app                           | `http://localhost:3210` (bound to 127.0.0.1 only)          | `pnpm dev` or `pnpm start`                                  |
| Dev database                      | `127.0.0.1:5434`, Compose project `poiesiscodex-dev`       | Volume `poiesiscodex-dev_pgdata`                            |
| Restore-check database            | `127.0.0.1:5435`, project `poiesiscodex-restore-<time>`    | Created by `pnpm restore`, removed by `--cleanup`           |
| Browser-test server               | `127.0.0.1:3211`, database `poiesis_e2e` in the dev server | Disposable; recreated on every `pnpm test:e2e`              |
| Test databases                    | `poiesis_test`, `poiesis_ops_test` in the dev server       | Disposable; only names ending `_test`/`_e2e` can be dropped |
| Backups                           | `D:\PoiesisCodexBackups` (`BACKUP_ROOT`)                   | OD-03                                                       |
| Production                        | `http://localhost:3230`, project `poiesiscodex`            | `pnpm prod:setup` (P16-02)                                  |
| Production backups                | `D:\PoiesisCodexBackups\production` (`BACKUP_DIR`)         | `pnpm prod:backup`, daily scheduled task (P16-03)           |
| Rehearsal stacks                  | 3231, projects `poiesiscodex-rehearsal-<time>`             | Tests only                                                  |
| Ports never used (ENVIRONMENT.md) | 5433 (another project), 3000                               | Scripts refuse 5433/5434 for restores                       |

## First-time setup

```powershell
pnpm install --frozen-lockfile
pnpm setup:env          # writes .env with fresh random secrets; never prints or overwrites them
pnpm db:up              # starts PostgreSQL 18.7 on 127.0.0.1:5434 and waits until healthy
pnpm db:migrate         # applies prisma/migrations (never resets anything)
pnpm owner:setup-token  # prints a one-time owner setup link, valid 30 minutes
pnpm dev                # http://localhost:3210
```

Open the printed `/setup?token=…` link, choose your name, email and a password of 12–128 characters. The token works once. After the owner exists, `owner:setup-token` refuses to run (exit code 2) and `/setup` shows "Setup is complete". There is no default account and no sign-up page.

Lost the link before using it? Run `pnpm owner:setup-token` again: it cancels earlier unused tokens.

## Daily use

| Task                           | Command                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| Start the database             | `pnpm db:up`                                                                       |
| Stop the database (keeps data) | `pnpm db:stop`                                                                     |
| Run the app (development)      | `pnpm dev`                                                                         |
| Run the production build       | `pnpm build` then `pnpm start`                                                     |
| Migration status               | `pnpm db:status`                                                                   |
| Health                         | `http://localhost:3210/api/health` (process alive)                                 |
| System status (owner)          | **Settings → System**: version, database, migrations, disk (P16-01)                |
| Readiness                      | `http://localhost:3210/api/ready` (database, migrations, disk; 503 when not ready) |

Stopping: press Ctrl+C in the terminal running `pnpm dev`/`pnpm start`. `pnpm db:stop` stops the container without deleting the volume. **Do not** run `docker compose down -v` against `poiesiscodex-dev`: `-v` deletes the database volume.

### After updating the code

New versions can add database migrations. Apply them to your development database before starting the app:

```powershell
pnpm.cmd db:migrate
```

Phase 3 adds `structure` (acts, chapters, scenes, labels, templates) and `label_palette` (label colour names); the style update adds `theme_default_dark` (new accounts start in the dark theme; your saved choice is kept). Phase 5 adds `codex`. Phase 6 adds `search_export` (search text for prose, `pg_trgm` trigram indexes, per-novel export defaults); after it, the job worker indexes existing prose in the background, so search finds older scenes within a minute or two of the first start. Phase 11 adds `import_history` and `revision_retention`. Phase 12 adds `scene_detail_history` (a new table), `novel_templates` (one optional column) and `codex_tag_version` (a version on Codex tags). Phase 16 adds `backup_runs` (a new table recording backups for Settings → System). Phase 17 adds `series_book_numbers` (one optional column on novels; existing books keep showing their place in the reading order) and `family_roles_extended` (more family roles and two word columns on relations; existing family links keep their meaning). Production upgrades use `pnpm prod:upgrade`, not `db:migrate` (see "Upgrades and recovery"). If you skip the migration, the app answers "The database needs updating: run `pnpm db:migrate`". `pnpm.cmd db:status` lists what is applied. Migrations only add or rename; they do not remove your data.

## Manuscript text and drafts

- Prose is stored in PostgreSQL (`SceneContent`, current version; `SceneRevision`, history). Both are in every backup.
- Until the server confirms a save, the text is also kept in the writer's browser (IndexedDB, database `poiesis-drafts:<account id>`). Clearing the browser's site data for PoiesisCodex while a scene shows **Unsaved**, **Offline** or **Conflict** loses those unsent changes; download the scene first (⋯ → Download this scene).
- The Phase 4 migration `manuscript` must be applied before using Write: run `pnpm.cmd db:migrate` (it also applies any earlier pending ones).
- The Phase 5 migration `codex` must be applied before opening a novel (the project shell now loads the Codex): run `pnpm.cmd db:migrate`. Mention counts are built by the in-process job worker; after the migration, existing scenes are indexed the next time they, an entry or an alias change, or when **Refresh** is pressed on an entry's Mentions tab.

## Brand artwork

The logo and icons come from the owner's artwork. To regenerate the web assets after changing it (needs the original icon PNG folder):

```powershell
node scripts/brand-assets.ts "C:\path\to\PoiesisCodex_Icons" assets/brand/logo-source.webp
```

This rewrites `public/brand/`, `src/app/icon.png`, `src/app/apple-icon.png` and the icon name list. Commit the results.

## Demo content (optional)

```powershell
pnpm seed:demo
```

Adds the synthetic demo library — the series _The Salt Ledger_ (two books) and the standalone novels _Orchard of Clocks_ and _Glass Harbor_, each with an outline of acts, chapters and scenes — to the owner's workspace in the database named by `DATABASE_URL`. Run it only if you want sample content: it needs the owner account to exist, adds only what is missing (running it twice adds nothing) and never changes or removes your own novels. A demo novel's outline is added only together with the novel, so editing a demo outline and running the seed again leaves your edits alone. Demo items are ordinary novels; archive or delete them like any other. It reads `tests/fixtures`, so it runs from a development checkout, not from the production image.

## Background jobs and uploaded files

The app runs a small job worker in its own process (ADR-035). It deletes the files of replaced or removed covers one hour after they stop being used, marks interrupted uploads for cleanup, and expires request-retry records after 24 hours. Jobs live in the `Job` table, so nothing is lost if the app stops: they run when it starts again.

- `JOB_WORKER=off` in `.env` pauses the worker (for maintenance); jobs wait in the database.
- Uploaded covers are stored under `ASSET_ROOT` (`data/assets` by default) as `<workspace>/<xx>/<asset>/{original,cover,thumb}.webp`. Paths contain only generated ids, never file names. `pnpm backup` copies this folder with the database dump; back up both together.
- Imported files (Phase 11) are kept as uploaded in the same folder layout as `source.bin`. A file chosen for import but never imported is removed by the hourly sweep after an hour; permanently deleting a novel releases its imported files.
- Library images (Phase 13) use the same layout with `{original,preview,thumb}.webp`; research documents keep the uploaded file as `source.bin`. All of them are in `pnpm backup`. A `research.extract` job reads a document's text after upload (or after **Read the text again**, or a bundle import); a failure is shown on the document as **Text couldn’t be read**, and the log has `research extraction failed` with the error name only.
- Revision retention (Phase 11) runs once a day as the `revisions.retention` job and does nothing unless the workspace owner chose a period in **Settings → History and storage**; each removal is recorded in the audit log with counts only.
- A job that fails permanently keeps a short, path-free error in `Job.error`; check `SELECT type, state, attempts, error FROM "Job" WHERE state = 'failed';` in the database.

## Help pages

The in-app Help is built from `docs/USER_GUIDE.md`. After editing the guide, run `pnpm.cmd help:build`; `pnpm verify` fails while the generated file is out of date.

## Backup

```powershell
pnpm backup
```

Writes `D:\PoiesisCodexBackups\poiesiscodex-<UTC time>\` containing:

- `db.dump` — `pg_dump` custom format, taken inside an exported REPEATABLE READ snapshot so the dump and the row counts in the manifest describe the same moment;
- `assets\` — a copy of `ASSET_ROOT` (symlinks are skipped);
- `manifest.json` — format version, app version, PostgreSQL version, applied migrations, per-table row counts, asset file list;
- `SHA256SUMS` — checksums of every file above.

This is the development backup; the production stack has its own (`pnpm prod:backup`, below), in the same format. Development backups are never removed automatically. Each run is recorded and shown in **Settings → System**. The backup is written to a `.partial` folder and renamed only when complete, so a half-written backup never looks valid. Backups contain everything, including manuscripts: keep them on owner-controlled storage. `DATA_ENCRYPTION_KEY` is **not** in the backup; keep it with your recovery notes (it protects provider keys from Phase 7).

## Restore check (isolated)

```powershell
pnpm restore D:\PoiesisCodexBackups\poiesiscodex-<time>            # restore and verify, keep it running
pnpm restore D:\PoiesisCodexBackups\poiesiscodex-<time> --cleanup  # verify, then remove the check project
```

The restore never touches the dev or production database. It:

1. verifies every checksum in `SHA256SUMS` before doing anything else;
2. starts a separate Compose project `poiesiscodex-restore-<time>` (`compose.restore.yaml`) with its own volume on `127.0.0.1:5435`;
3. runs `pg_restore`, then compares the applied migrations and every table's row count with the manifest and checks that an owner account exists;
4. copies assets into a new folder next to the backup (`restored-assets-<time>`) and checks their hashes.

It prints a JSON report and exits non-zero on any mismatch. `--cleanup` removes only projects named `poiesiscodex-restore-*`. Without it, inspect the restored copy with `psql` on port 5435, then remove it:

```powershell
docker compose -p poiesiscodex-restore-<time> down -v
```

Replacing the live database from a backup (a real recovery) is a Phase 16 procedure; until then ask before doing it.

## Production on this PC (Phase 16, ADR-133)

The production edition runs in Docker Desktop on this PC and is reachable only from this PC, at `http://localhost:3230`. It is a separate Compose project, `poiesiscodex`, with its own database and stored files (volumes `poiesiscodex_pgdata` and `poiesiscodex_assets`); it never uses the development database.

### Runbook at a glance

Installed 21 December 2026 (P16-08). Everyday writing needs nothing from this section: open `http://localhost:3230` while Docker Desktop is running.

| When                    | What to do                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every day               | Nothing, as long as Docker Desktop is running (it has its own setting to start when you sign in to Windows). The stack starts with it; the scheduled task backs up at 03:00 (or when the PC is next on).       |
| Now and then (weekly)   | **Settings → System**: no warning, last backup under a day old. Any warning names its cause; see Troubleshooting below.                                                                                        |
| Monthly                 | Check one backup: `pnpm.cmd restore D:\PoiesisCodexBackups\production\<newest> --cleanup` must end with `RESTORE VERIFIED`. Copy a recent backup to a second drive if you keep one.                            |
| After changing settings | Keep the copy of `.env.production` up to date in your password manager or on the encrypted stick.                                                                                                              |
| New version             | Read `CHANGELOG.md`, then `pnpm.cmd prod:upgrade` ([Upgrades and recovery](#upgrades-and-recovery-adr-135)).                                                                                                   |
| Something went wrong    | [Recover from a backup](#upgrades-and-recovery-adr-135) with `pnpm.cmd prod:recover`; it checks first and keeps what it replaces.                                                                              |
| Stop or start by hand   | `docker compose -p poiesiscodex --env-file .env.production stop` / `start` ([By hand](#by-hand)). Never `down -v`.                                                                                             |
| Status from a terminal  | `curl http://localhost:3230/api/ready` (database, database updates, disk); `Get-ScheduledTaskInfo -TaskName "PoiesisCodex daily backup"` (result 0 = success); `D:\PoiesisCodexBackups\production-backup.log`. |

**Production troubleshooting**

| Symptom                                                       | Check                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `localhost:3230` doesn't open                                 | Is Docker Desktop running? Then `docker compose -p poiesiscodex --env-file .env.production ps`: both `app` and `db` should be `healthy`. `… logs app --tail 100` shows why not. `pnpm.cmd prod:setup` starts a stopped stack safely.                                                                     |
| `/api/ready` says `migrations: pending`                       | An upgrade stopped part way: run `pnpm.cmd prod:upgrade` again, or recover from its backup (it printed both choices).                                                                                                                                                                                    |
| “The server's disk is full …” when saving                     | Docker Desktop's disk is full. Free space (Docker Desktop → Settings → Resources, or remove old images listed by `docker image ls poiesiscodex*`), then retry; nothing half-written was kept.                                                                                                            |
| Settings → System: backup failed / overdue                    | Is `D:` connected and writable? Run `pnpm.cmd prod:backup` and read its message. Overdue usually means the PC or Docker Desktop was off at 03:00 and since.                                                                                                                                              |
| Settings → System: backup drive nearly full                   | Free space on `D:` or move old backups elsewhere; retention only removes backups beyond 7 daily / 4 weekly / 6 monthly.                                                                                                                                                                                  |
| `prod:setup` or `prod:upgrade` refuses because of the version | The checkout and the installed version differ: `prod:upgrade` to go forward, `prod:recover` with an older backup to go back.                                                                                                                                                                             |
| Warning about other accounts reading the backup folder        | Run the `icacls` command under **Backup folder access** below.                                                                                                                                                                                                                                           |
| Lost the owner password                                       | Run `pnpm.cmd prod:reset-password` in the PoiesisCodex folder (from 1.2.0). It prints a link that works once, for 30 minutes; open it in a browser on this PC and choose the new password. Every browser is signed out; nothing else changes. For the development copy: `pnpm.cmd owner:reset-password`. |
| AI says “The provider could not be reached”                   | Ollama is running on this PC? The container reaches it at `host.docker.internal:11434`; writing works without it.                                                                                                                                                                                        |

### Install

Needs Docker Desktop running, Node.js and pnpm. In a fresh checkout pnpm first installs the project's packages from the lockfile, as it does before any script; the setup itself uses only Node.js and Docker.

```powershell
pnpm.cmd prod:setup
```

It:

1. checks that Docker is running and that port 3230 is free;
2. asks for a place for backups, the first time (or takes `--backup-dir <place>`), and makes the folder `PoiesisCodexBackups` there (ADR-153, 157), and writes `.env.production` from `.env.production.example` with new random secrets. The values are never printed, and an existing file is never overwritten;
3. builds the images `poiesiscodex:<version>` and `poiesiscodex-migrate:<version>` (several minutes the first time);
4. starts the database, applies the database updates once, starts the app and waits until `/api/ready` answers;
5. tells you how to create the owner account:

```powershell
pnpm.cmd prod:owner-token
```

prints a one-time token, valid 30 minutes; open `http://localhost:3230/setup` and enter it.

Running `prod:setup` again is safe. A stack that is already running is left alone. After a failure it continues with the existing `.env.production`. It stops without changing anything if the stack's data exists but `.env.production` doesn't, because new secrets couldn't open the existing database. It also stops if the installed version differs from the checkout; upgrading is `prod:upgrade` (P16-04).

**Keep a copy of `.env.production`** somewhere safe and separate from the backups, such as a password manager or an encrypted USB stick. Without it a restored database can't be opened by a new stack, and saved AI provider keys can't be decrypted.

### What the stack enforces

| Rule                                | How                                                                                                                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reachable from this PC only         | The app port is bound to `127.0.0.1:3230` in `compose.yaml`; no setting opens it to the network                                                                                                                                |
| Database not reachable from outside | No host port; internal network with no route out                                                                                                                                                                               |
| Same build from a clean checkout    | Base images pinned by digest, pnpm by version, dependencies from the lockfile only                                                                                                                                             |
| Versioned images                    | `poiesiscodex:<version>`; an upgrade keeps the previous image                                                                                                                                                                  |
| Least privilege                     | Non-root app user; `no-new-privileges`; read-only root filesystem for every container (writable temporary folders only); no Linux capabilities for the app and migrations, only the database entrypoint's own for the database |
| Limits                              | Memory: database 1 GB, app 1 GB, migrations 512 MB. CPU: 2/2/1. Process-count limits                                                                                                                                           |
| Log rotation                        | Docker logs capped at 5 × 10 MB per container                                                                                                                                                                                  |
| Secrets                             | Only in `.env.production` (git- and docker-ignored); never build arguments, so never in image layers                                                                                                                           |
| Restarts                            | `restart: always`: the stack comes back whenever Docker Desktop starts, even if it was stopped by hand before (from 1.2.0, ADR-141). While an upgrade or recovery holds the app stopped, that is switched off                  |

### Backups (ADR-134)

```powershell
pnpm.cmd prod:backup
```

backs up the production stack now, into `D:\PoiesisCodexBackups\production\poiesiscodex-<UTC time>\` (`BACKUP_DIR` in `.env.production`). The format is the same as the development backup above. The stack's one-shot `backup` container:

- takes the database dump and row counts in one snapshot;
- copies the stored files through a read-only mount;
- writes the manifest and checksums, and renames the `.partial` folder only when complete;
- then removes old backups.

**Retention** keeps the newest backup of each of the last **7 days**, **4 weeks** and **6 months** that have one (calendar days in UTC), and always the newest. It only removes complete backups whose manifest says they came from this installation. Development backups, rehearsal backups, unfinished `.partial` folders and anything else in the folder are never touched. Several backups on one day keep only the newest of that day.

Every run is recorded. **Settings → System** shows the last backup, the space left on the backup drive, and a warning when:

- the last backup failed (with the reason: drive missing, folder not writable, drive full, database or files couldn't be copied);
- a backup started more than 2 hours ago didn't finish;
- old backups couldn't be removed;
- there's no backup yet, or the last good one is more than **26 hours** old;
- the backup drive has room for fewer than two more backups.

`prod:backup` checks the folder before starting. If the D: drive or folder is missing or can't be written, it records the failure (while the stack is running) and stops. If Docker Desktop isn't running, nothing can run or be recorded; the 26-hour warning catches that.

**Daily schedule.** Add this once, in PowerShell as yourself (not as administrator), with your own PoiesisCodex folder and log file in the first line. It runs every day at 03:00; if the PC is off or asleep then, it runs as soon as it's on again. Output goes to `D:\PoiesisCodexBackups\production-backup.log`.

```powershell
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument '-NoProfile -NonInteractive -WindowStyle Hidden -Command "Set-Location ''C:\path\to\PoiesisCodex''; pnpm.cmd prod:backup *>> ''D:\PoiesisCodexBackups\production-backup.log''; exit $LASTEXITCODE"'
$trigger = New-ScheduledTaskTrigger -Daily -At "03:00"
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName "PoiesisCodex daily backup" -Action $action -Trigger $trigger -Settings $settings -Description "Backs up the PoiesisCodex production stack (pnpm prod:backup)."
```

The `exit $LASTEXITCODE` at the end matters: without it, Windows PowerShell reports Docker's progress messages as an error and every run looks failed.

Check it with `Get-ScheduledTaskInfo -TaskName "PoiesisCodex daily backup"` (last run time and result, 0 = success), or start it now with `Start-ScheduledTask -TaskName "PoiesisCodex daily backup"`. Remove it with `Unregister-ScheduledTask -TaskName "PoiesisCodex daily backup"`. It runs only while you're signed in, which is also when Docker Desktop runs.

**Backup folder access** (P16-07). A backup holds your whole library. A folder on `D:` inherits the drive's defaults, which let **every account on this PC** read it (and change it): “Authenticated Users” and “Users”. `prod:setup` and `prod:backup` print a warning while that is so; the backup still runs. To allow only your own account (plus Windows itself and administrators), run once in PowerShell as yourself:

```powershell
icacls "D:\PoiesisCodexBackups" /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"
```

It replaces the folder's inherited permissions with three entries, applied to everything inside. Docker Desktop writes as you, so backups keep working (the rehearsal checks exactly this). Check with `icacls "D:\PoiesisCodexBackups"`. To undo it: `icacls "D:\PoiesisCodexBackups" /reset /T` (back to the drive's defaults).

**Check a backup** any time, without touching the live stack:

```powershell
pnpm.cmd restore D:\PoiesisCodexBackups\production\poiesiscodex-<time> --cleanup
```

(Isolated restore check, as above.) Backups don't contain `.env.production`: keep your copy of it with your recovery notes.

Backups taken by an upgrade or a recovery say so (`"purpose": "pre-upgrade"` in `manifest.json`; the script output says "kept until you remove it"). Retention never removes them; delete the folder yourself once you no longer need the way back.

### Upgrades and recovery (ADR-135)

**Upgrade.** Update the code to the new version (the version in `package.json`), then:

```powershell
pnpm.cmd prod:upgrade
```

It goes step by step and says what it is doing:

1. Checks the installed version (in `.env.production`) is older than this checkout's, and that the database has no updates this version doesn't know. Going back to an older version is refused: that is a recovery.
2. Checks the backup folder, then builds the new version while the old one keeps running.
3. Stops the app and takes a backup (kept until you remove it). If that fails, the old version starts again and nothing has changed.
4. Applies the new database updates once.
5. Starts the new version, waits until it is healthy and checks a few pages answer as they should.
6. Only then writes the new version into `.env.production`, and prints the commands to remove the old images when you're happy.

If it fails **before any database update ran**, the old version starts again by itself. If it fails **after** one ran, even part way, the old version may not understand the database, so the script stops the app and prints two choices: fix the problem and run `pnpm.cmd prod:upgrade` again (it continues), or go back to the old version with the backup from step 3, using `pnpm.cmd prod:recover`. Until one of those succeeds, `.env.production.upgrade.json` records the unfinished upgrade, and `prod:setup` and upgrades to any other version refuse to run.

**Recover from a backup.** The backup must be a folder in `D:\PoiesisCodexBackups\production` made by this installation, by the installed version or an older one. First run it without confirming. This checks the backup and changes nothing:

```powershell
pnpm.cmd prod:recover D:\PoiesisCodexBackups\production\poiesiscodex-<time>
```

It shows what the backup holds and prints the command with `--confirm poiesiscodex-<time>` added. Running that command:

1. Runs the isolated restore check first (`pnpm restore … --cleanup`, on 127.0.0.1:5435); it must pass.
2. Stops the app and restores into a **new** database, checks every table's row count, and copies and checks the stored files.
3. Swaps them in. The replaced database is **kept** as `poiesis_before_recover_<time>` and the replaced files as `.recover-previous-<time>` inside the stored-files volume. Nothing is deleted.
4. Applies the installed version's database updates (a backup from an older version is brought up to date), starts the app and checks it.

Everything written after that backup is replaced, so Settings → System only knows the backups made up to it. Run `pnpm.cmd prod:backup` afterwards to start a fresh record.

When you're sure you don't need what was replaced, remove it (use the names the recovery printed):

```powershell
docker compose -p poiesiscodex --env-file .env.production exec -T db dropdb -U poiesis poiesis_before_recover_<time>
docker compose -p poiesiscodex --env-file .env.production exec -T app rm -rf /data/assets/.recover-previous-<time>
```

Run these in PowerShell, not Git Bash: Git Bash rewrites `/data/...` paths, and the command would then remove nothing. Until removed, the kept database and files take disk space, but backups leave the set-aside files out.

**Books from PoiesisCodex for Windows** (ADR-159): copy the backup (`poiesiscodex-<time>`) into this installation's backup folder and run `prod:recover` as above. Then run `pnpm.cmd prod:reset-password`: it shows the address to sign in with and a link to set a password. Keys of cloud AI services have to be entered again. The other way round, choose “Look in another folder…” in the Windows program, Settings → Your files.

If a recovery stops after swapping the database but before swapping the files (it says so), the app stays stopped. The checked copy of the backup's files is in `.recover-staging-<time>`. Run the same `prod:recover … --confirm` again: it starts from the beginning and keeps the database it replaces under another name again.

### By hand

Always name the project and the settings file:

```powershell
docker compose -p poiesiscodex --env-file .env.production ps
docker compose -p poiesiscodex --env-file .env.production logs app --tail 100
docker compose -p poiesiscodex --env-file .env.production stop
docker compose -p poiesiscodex --env-file .env.production start
```

**Never** run `down -v`, `volume rm` or `system prune --volumes` against `poiesiscodex`: they delete your novels.

### Rehearsals

Tests use throwaway stacks named `poiesiscodex-rehearsal-<time>`, on another port, with images `poiesiscodex-rehearsal:<version>` and their own settings file:

```powershell
pnpm.cmd prod:setup -- --project poiesiscodex-rehearsal-20261220 --port 3231 --settings C:\Temp\rehearsal.env
```

The scripts refuse any other project name, production's port, images or settings file for a rehearsal, and the ports listed in ENVIRONMENT.md. A rehearsal's backups go to a `backups-<project>` folder next to its settings file; the scripts refuse any backup folder under `D:\PoiesisCodexBackups` for a rehearsal.

## Local AI (Phase 7)

AI is optional. The owner adds connections in **Settings → AI models**; nothing contacts a model server before that.

- **Upgrade**: `pnpm db:migrate` applies `20261213200000_ai_gateway` (new tables only). `DATA_ENCRYPTION_KEY` must be set (it is, if `.env` came from `pnpm setup:env`): without it the app runs, but API keys cannot be saved.
- **Ollama on this PC**: from `pnpm dev` / `pnpm start` use `http://127.0.0.1:11434`. From the Docker app use `http://host.docker.internal:11434`; Docker Desktop forwards it to the host's 127.0.0.1, so Ollama does not need to listen on other addresses (checked at the Phase 7 gate). Set `OLLAMA_BASE_URL` to pre-fill the form.
- **`AI_LOCAL_ENDPOINTS`** lists the only local or private addresses the app may contact for AI (origins, comma-separated). Add an entry for LM Studio or another machine on your network, for example `http://192.168.1.20:11434`; anything not listed is refused, so the app cannot be used to reach the database or other services.
- **Cloud** stays off (`ALLOW_CLOUD_AI=false`). Turning it on is an owner decision; each cloud connection then also needs its own consent.
- **`DATA_ENCRYPTION_KEY` recovery**: keep a copy apart from backups. A backup restored with a different key keeps everything except saved provider keys, which show “key unreadable — re-enter it”.
- **Restarts**: a generation running when the app stops is marked _interrupted_ at the next start (text up to the last second is kept) and is never resent.
- **Real model check**: `pnpm test:ai-smoke` (optional `AI_SMOKE_URL`, `AI_SMOKE_MODEL`) sends one synthetic prompt to the local Ollama through the app's own adapter and prints model, timings and usage. It loads the model into memory.

## Prompts and context (Phase 8)

- **Upgrade**: stop `pnpm dev`, run `pnpm db:migrate` (applies `20261213230000_prompts_context`: new prompt tables and new nullable columns on generation runs), then start again. A dev server left running across `prisma generate` serves errors until restarted.
- **Context size**: for Ollama models the app sends `num_ctx` with each run: the model's **Context window** setting in Settings → AI models if you set one, otherwise the size Ollama reports, capped at 16 384 tokens (4 096 if unknown). Larger contexts use more memory; set the model's context window lower if a model no longer fits in the GPU.
- Nothing in Phase 8 contacts a model by itself: previews only read the database.

## Import, export and history (Phase 11)

- **Upgrade**: stop `pnpm dev` (Ctrl+C), run `pnpm db:migrate` (applies `20261214010000_import_history`: import history table, `import_source` file kind, `imported` revision reason; and `20261214020000_revision_retention`: an optional retention setting, empty by default), then start again.
- Nothing is removed by these migrations, and nothing is removed later unless the owner turns retention on.

## Atlas, chronology, graph and genealogy (Phase 14)

- **Upgrade**: stop `pnpm dev` (Ctrl+C), run `pnpm db:migrate` (applies `20261219010000_story_calendars`, `20261219020000_story_events` `20261219030000_atlas` and `20261219040000_family_roles`: new tables for calendars, story events, map layers, map markers and regions, and their links, and a family role on Codex relations), then `pnpm dev` again. Existing relations get the family role “not family”; nothing else existing is changed.

## Assets, research and Personas (Phase 13)

- **Upgrade**: stop `pnpm dev` (Ctrl+C), run `pnpm db:migrate` (applies `20261216010000_personas`, `20261216020000_asset_library` and `20261216030000_research_library`: new tables, new file kinds and a 10 GB storage limit on the workspace), then `pnpm dev` again. Nothing existing is changed or removed.
- **Storage limit**: **Settings → Storage** (owner). Only library images and research files can be refused; everything already stored stays.
- **PDF reading**: on the first PDF, pdfjs-dist logs a one-time warning that it cannot draw pages (its optional `@napi-rs/canvas` is deliberately not installed). Text extraction is unaffected; ignore it.
- **Standalone build**: uploaded files are no longer copied into `.next/standalone` (they had been, by the build's file tracing, before Phase 13). If an older build left a `.next/standalone/data` folder, a fresh `pnpm build` replaces it; the real files under `data/assets` are untouched.
- **Bundles** made now are format 3 (with images, research and the Phase 14 story world: calendars, events, map layers and features, family roles). Older PoiesisCodex versions refuse them as "made by a newer version"; this version still imports formats 1 and 2.

## AI writing and chat (Phase 9)

- **Upgrade**: stop `pnpm dev`, run `pnpm db:migrate` (applies `20261214000000_ai_writing_chat`: chat tables, new nullable columns on generation runs, `before_ai` revision reason), then start again.
- Undecided AI drafts are offered again for 7 days; after that they remain in the run history only.
- Nothing in Phase 9 contacts a model by itself: a model is used only when the author presses **Generate** or **Send** after a preview.

## Tests

| Command               | What it needs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test`           | Nothing (unit)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pnpm test:int`       | Dev database running (uses `poiesis_test`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pnpm test:ops`       | Dev database running; **restarts the dev db container** once (persistence check) and writes a backup under the system temp folder                                                                                                                                                                                                                                                                                                                                                                                   |
| `pnpm test:e2e`       | Dev database running; builds, then serves on 3211 with a throwaway session secret                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `pnpm test:e2e:parts` | As `test:e2e`, the same tests in four parts at once (ports 3221–3224, databases `poiesis_part1_e2e`…`4`); each part's log is in the system temp folder. Not with a rehearsal, the benchmark or a build                                                                                                                                                                                                                                                                                                              |
| `pnpm verify`         | Format, lint, typecheck, unit, integration, licences                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pnpm test:rehearsal` | Docker Desktop; ports 3231, 5436 and 29998 free; about 30 minutes. Installs a throwaway `poiesiscodex-rehearsal-ops<time>` stack from a clean copy of the working tree and runs the operational checks (see below); removes everything afterwards (`REHEARSAL_KEEP=1` keeps it). Not with E2E or a build at the same time; never part of `verify`                                                                                                                                                                   |
| `pnpm test:upgrade`   | Docker Desktop; ports 3231 and 5436 free; about 6 minutes; not with E2E, another rehearsal or a build. Installs the commit production runs (`RELEASED` in `tests/rehearsal/upgrade.test.ts`; set it when preparing the next release) as a throwaway `poiesiscodex-rehearsal-from<time>` stack, fills it with synthetic content, upgrades it to this checkout and checks the content, the new features on it, an old project bundle and an old backup; removes everything afterwards (P17-07)                        |
| `pnpm test:benchmark` | Docker Desktop; port 3232 free; about 7 minutes; not with E2E, `test:rehearsal` or a production build. Installs a throwaway `poiesiscodex-rehearsal-bench<time>` stack, fills it with a synthetic 150,000-word novel (300 scenes, 1,000 Codex entries, 5,000 snippets), measures navigation, save acknowledgement, search, keystrokes and memory (p50/p95, cold and warm) and checks the MP§12 targets; results in `BENCH_OUT` (else a JSON file in the system temp folder); removes everything afterwards (P16-06) |
| `pnpm test:ai-smoke`  | Ollama running locally; opt-in, sends one synthetic prompt (never part of `verify`)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm test:ai-gate`   | Ollama running locally with `qwen3.5:9b` (or `AI_GATE_MODEL`); opt-in Phase 9 gate check through the app’s routes in `poiesis_test` (not with `test:int` at the same time; never part of `verify`)                                                                                                                                                                                                                                                                                                                  |

First run of `pnpm test:e2e` on a new machine: `pnpm exec playwright install chromium webkit` (downloads browser builds from Playwright's CDN).

**Feature traceability**: `pnpm traceability` rewrites `docs/TRACEABILITY.md` from `docs/REQUIREMENTS.md` (every reference section → requirements, status, where built and tested); run it after changing a requirement. `pnpm test` fails while it is out of date.

**Operational rehearsal** (`pnpm test:rehearsal`, P16-05), in order, each step only if the ones before passed:

1. Clean install with `pnpm install` and `pnpm prod:setup` from a temporary checkout; setup run twice; owner account created with the setup token.
2. Synthetic content: novel, act, chapter, scene text, Codex entry, cover.
3. `docker compose restart` of the whole stack: everything still there.
4. Database stopped: `/api/ready` says 503, the app keeps running and refuses reads and saves with an error, nothing is lost; database started: ready again and saving works.
5. Ollama unavailable (the app pointed at unused port 29998; the real Ollama is never contacted): the connection test reports it, writing and export still work.
6. No internet (the app on the internal network only): sign-in, reading, saving and export work from inside the container; the internet is unreachable.
7. Full disk (stored files moved to a 1 MB tmpfs): readiness reports the disk (503, disk “fail”), an upload is refused with 507 `insufficient_storage` and a plain message, no half-written file is left, nothing refers to the refused file, the app keeps running and text still saves.
8. `pnpm prod:upgrade` to the next patch version: the export, the cover and the row counts are unchanged.
9. `pnpm prod:backup`, changes, then `pnpm prod:recover --confirm`: the export, the cover bytes, row counts and every stored file's hash match the backup, and the owner signs in with the same password.
10. Security review of the production build (P16-07): security headers on pages, static files, the API, a 404 and a stored file; the CSP has a nonce on every script and no `unsafe-eval`; the session cookie is HttpOnly and SameSite=Lax; a foreign Origin can't sign in; none of the settings-file secrets, the owner password, the session token or a canary planted in the checkout's `.env.production.local` is in any of the six images (every file, the build history and the environment), the container logs or the backup folder; no private key or `.env` file in the images; the database runs without TLS; the backup-folder warning appears while every account can read the folder and goes away after the command in “Backup folder access”, and backups still work.
11. No secret from the settings file, and not the owner password, appeared in any command output.

The log is in the system temp folder (`poiesis-rehearsal-<time>\rehearsal.log`) while it runs.

## Privacy switches

`scripts/run.ts` launches Next.js and Prisma with `NEXT_TELEMETRY_DISABLED=1`, `CHECKPOINT_DISABLE=1` and `PRISMA_HIDE_UPDATE_MESSAGE=1`; the Docker image sets the same. Better Auth telemetry is disabled in code. The app loads no external fonts, scripts or images.

## Troubleshooting

| Symptom                                      | Check                                                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm` not recognized in PowerShell          | Install it for your user: `npm install -g pnpm@11.28.9` (no admin needed), then open a new terminal. A copy installed from inside the Claude desktop app is visible only to that app. |
| "running scripts is disabled" for `pnpm.ps1` | Use `pnpm.cmd` in place of `pnpm` (e.g. `pnpm.cmd dev`), or allow local scripts for your user with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.                             |
| `/api/ready` says `migrations: pending`      | `pnpm db:migrate`                                                                                                                                                                     |
| `/api/ready` says `database: error`          | `pnpm db:up`; `docker compose -f compose.dev.yaml logs db`                                                                                                                            |
| "Too many sign-in attempts"                  | Wait for the lockout (30 s doubling to 15 min after 5 failures); it resets on a successful sign-in                                                                                    |
| Port 3210 in use                             | Another `pnpm dev`/`start` is still running: stop it with Ctrl+C                                                                                                                      |
| Cover upload fails with a server error       | `pnpm build` must print "sharp loads"; rebuild after installing dependencies on a new machine or architecture                                                                         |
| Old cover files still on disk                | They are deleted one hour after replacement while the app (job worker) is running; check `JOB_WORKER` is not `off`                                                                    |
| Search misses older scenes                   | The background job indexes them after the Phase 6 upgrade; check `JOB_WORKER` is not `off` and `SELECT count(*) FROM "SceneContent" WHERE "searchText" IS NULL;` falls to 0           |
| Bundle import refused                        | The dialog gives the reason (not a bundle, altered, newer format). Bundles from a newer PoiesisCodex need this copy updated first                                                     |
| “The provider could not be reached”          | Ollama running? `curl http://127.0.0.1:11434/api/version`. From Docker use `host.docker.internal`, not `127.0.0.1`                                                                    |
| “This address is not allowed”                | The address is not in `AI_LOCAL_ENDPOINTS` (or resolves to a refused range); add its origin and restart the app                                                                       |
| “Key unreadable — re-enter it”               | `DATA_ENCRYPTION_KEY` changed since the key was saved; edit the connection and type the key again                                                                                     |
| Env error at start                           | A value in `.env` is missing or still a placeholder; rerun `pnpm setup:env` (it never overwrites existing values without `--force`)                                                   |
