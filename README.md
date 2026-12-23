# PoiesisCodex

A private novel-writing studio that runs on your own computer: a library with series, visual story planning, a manuscript editor, a Codex for your characters and world, musings, chronology, atlas, graph and family trees, research, review charts, import and export, and optional AI that runs locally. Writing works with no internet and no AI.

**Version 1.3.1.** Tested on Windows 11 with Docker Desktop. macOS and Linux should work the same way but haven't been tried.

## Install

You need [Docker](https://www.docker.com/products/docker-desktop/) running and [Node.js 26](https://nodejs.org/en/download). Download this project, open a terminal in its folder, and run:

```sh
node scripts/prod-setup.ts         # asks where backups go, then builds and starts the app
node scripts/prod-owner-token.ts   # shows a one-time token for creating your account
```

Then open `http://localhost:3230/setup`. **Step by step, with backups and help when something goes wrong: [installation guide](docs/INSTALL.md).**

## Using it

- [User guide](docs/USER_GUIDE.md), also under **Help** in the app
- [Known limitations](docs/KNOWN_LIMITATIONS.md)
- [What changed in each version](CHANGELOG.md)
- [Running it day to day](docs/OPERATIONS.md): backups, upgrades, recovery, troubleshooting

## Privacy

Nothing is sent anywhere: no telemetry, analytics or outside services. Only the computer it runs on can open it. Online AI providers are off unless you switch one on yourself.

## Development

Needs Node.js 26 (`>=26.13 <27`), pnpm 11.28 and Docker. On Windows PowerShell, use `pnpm.cmd` if `pnpm` is blocked.

```sh
pnpm install --frozen-lockfile   # exact versions from pnpm-lock.yaml
pnpm setup:env                   # creates .env with fresh local secrets (never overwrites)
pnpm db:up                       # PostgreSQL 18.7 on 127.0.0.1:5434
pnpm db:migrate                  # apply migrations
pnpm owner:setup-token           # one-time link to create the owner account (30 minutes)
pnpm dev                         # http://localhost:3210
```

### Commands

| Command                                             | What it does                                                                                             |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `pnpm setup:env`                                    | Generate `.env` from `.env.example` with random secrets. `--force` regenerates and keeps a backup.       |
| `pnpm db:up` / `pnpm db:stop`                       | Start / stop the dev database (data is kept)                                                             |
| `pnpm db:migrate` / `pnpm db:status`                | Apply migrations / show migration status                                                                 |
| `pnpm owner:setup-token`                            | Print a one-time owner setup link (refuses once an owner exists)                                         |
| `pnpm dev`                                          | Development server on 127.0.0.1:3210                                                                     |
| `pnpm build` / `pnpm start`                         | Production build / run it on 127.0.0.1:3210                                                              |
| `pnpm backup` / `pnpm restore <folder> [--cleanup]` | Backup to `BACKUP_ROOT`; verified restore into an isolated project                                       |
| `pnpm prod:setup`                                   | Install and start the production stack on http://localhost:3230 (Docker; see OPERATIONS.md)              |
| `pnpm prod:owner-token`                             | One-time owner setup token for the production stack                                                      |
| `pnpm prod:backup`                                  | Back up the production stack now (daily via Task Scheduler; retention 7 daily / 4 weekly / 6 monthly)    |
| `pnpm prod:upgrade`                                 | Upgrade production to this checkout's version (backup first; stops with recovery steps if needed)        |
| `pnpm prod:recover <backup>`                        | Put a backup back into production (checks first; `--confirm <name>` to go ahead; keeps what it replaces) |
| `pnpm lint` / `pnpm format` / `pnpm format:check`   | ESLint (strict, type-aware) and Prettier                                                                 |
| `pnpm typecheck`                                    | TypeScript strict, no emit                                                                               |
| `pnpm test`                                         | Unit tests                                                                                               |
| `pnpm test:int`                                     | Integration tests against real PostgreSQL (needs `pnpm db:up`)                                           |
| `pnpm test:ops`                                     | Backup/restore and restart-persistence tests (restarts the dev database container)                       |
| `pnpm test:e2e`                                     | Builds, then Playwright in Chromium and WebKit at 4 widths                                               |
| `pnpm share:copy <folder>`                          | Copy the source without history or private records, and check it for personal details                    |
| `pnpm licenses:check`                               | Enforce the dependency licence policy                                                                    |
| `pnpm audit`                                        | Known-vulnerability check for production dependencies                                                    |
| `pnpm verify`                                       | Format, lint, typecheck, unit, integration, licences                                                     |

### Documents

| Document                                  | Contents                                  |
| ----------------------------------------- | ----------------------------------------- |
| [`ARCHITECTURE.md`](docs/ARCHITECTURE.md) | System design and data model              |
| [`SECURITY.md`](docs/SECURITY.md)         | Threat model and security controls        |
| [`DESIGN.md`](docs/DESIGN.md)             | Visual identity                           |
| [`DEPENDENCIES.md`](docs/DEPENDENCIES.md) | Pinned versions and licences              |
| [`OPERATIONS.md`](docs/OPERATIONS.md)     | Running, backup, restore, troubleshooting |

Codes in the code and documents, such as ADR-133 or P16-03, refer to the project's planning records, which are not part of shared copies.

## License

PoiesisCodex is free for noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). You can also sell the books you write with it. See [WRITING-PERMISSION.md](WRITING-PERMISSION.md).
