# Installing PoiesisCodex with Docker

PoiesisCodex runs on your own computer, inside Docker, and you use it in your browser. Your books stay on that computer. It needs no account anywhere, no AI and, once installed, no internet connection.

**Tested on Windows 11.** The same steps should work on macOS and Linux, but nobody has tried them there yet.

## 1. What you need

| Program          | Where to get it                                                                       | Notes                                                                      |
| ---------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Docker           | [Docker Desktop](https://www.docker.com/products/docker-desktop/) for Windows and Mac | On Linux: Docker Engine with the Compose plugin. Start it before you go on |
| Node.js 26       | [nodejs.org](https://nodejs.org/en/download)                                          | 26.13 or later. It runs the setup commands                                 |
| About 10 GB free |                                                                                       | Mostly for building the app the first time. Your books take far less       |

## 2. Get PoiesisCodex

On the project's GitHub page choose **Code → Download ZIP** and unpack it, or clone the repository with Git. Put the folder somewhere it can stay, such as your Documents folder: you need it again for backups and new versions.

## 3. Install

Open a terminal in that folder. On Windows, open the folder in File Explorer, right-click an empty spot and choose **Open in Terminal**. Then run:

```sh
node scripts/prod-setup.ts
```

It asks where your backups should go. Press Enter for the suggested place, or type another one, such as your Documents folder; a different drive is safest. You don't need to make a folder: PoiesisCodex makes one named `PoiesisCodexBackups` in the place you name. Then it builds and starts the app, which takes several minutes the first time and needs the internet.

## 4. Create your account

```sh
node scripts/prod-owner-token.ts
```

This shows a token that works once, for 30 minutes. Open `http://localhost:3230/setup`, enter it, and choose your name, email and password. The email is only your sign-in name: nothing is sent to it.

From then on, open **http://localhost:3230** whenever Docker is running. **Help** in the top bar explains everything else, including how to give PoiesisCodex its own window.

## 5. Keep your work safe

- **Make a backup** now, and regularly:

  ```sh
  node scripts/prod-backup.ts
  ```

  [Daily backups on Windows](OPERATIONS.md#backups-adr-134) can run by themselves. On macOS and Linux, use cron or another scheduler to run the same command in this folder. **Settings → System** in the app warns you when the last backup is too old.

- **Keep a copy of the file `.env.production`** from the PoiesisCodex folder, somewhere other than your backups. Without it a new installation can't open your existing data. It contains passwords, so don't share it.
- **Never run `docker compose down -v`** or remove the volumes named `poiesiscodex_…` in Docker: that deletes your books.

## Where your work is kept

| What               | Where                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| Books and pictures | In Docker's own storage (volumes `poiesiscodex_pgdata` and `poiesiscodex_assets`)                  |
| Backups            | `PoiesisCodexBackups` in the place you chose. To change it, edit `BACKUP_DIR` in `.env.production` |
| Settings           | `.env.production` in the PoiesisCodex folder                                                       |

## New versions

Make sure the new version's files are in the **same folder**, keeping your `.env.production`: `git pull`, or unpack the new ZIP over the old files. Then run:

```sh
node scripts/prod-upgrade.ts
```

It makes a backup first, and goes back to the old version if something fails early on. [Upgrades and recovery](OPERATIONS.md#upgrades-and-recovery-adr-135) explains the details, and how to put a backup back. Putting a backup back needs the project's packages first: run `npx pnpm@11.28.9 install --frozen-lockfile` once in this folder.

## If something goes wrong

| What you see                                 | What to do                                                                                                                    |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| “Docker isn't running or can't be reached”   | Start Docker Desktop, wait until it says it is running, and try again                                                         |
| “Something else … is using port 3230”        | Close the other program. PoiesisCodex always uses this port                                                                   |
| Node reports an unknown file extension `.ts` | Your Node.js is too old: install version 26                                                                                   |
| The page doesn't open                        | Check that Docker is running, then run `node scripts/prod-setup.ts` again. It is safe to repeat and never replaces your books |
| You forgot your password                     | `node scripts/prod-reset-password.ts` prints a link to choose a new one                                                       |
| Backups can't be written, on Linux           | The backup runs as user 1000, usually the first account on the computer. Give that user write access to the backup folder     |

## Good to know

- **Only this computer can open it.** Don't put it on the internet or open it to your network: it isn't set up for that.
- **One person.** There is one owner account; sharing with others isn't built.
- **AI is optional.** To use it, install [Ollama](https://ollama.com) on the same computer and add it in **Settings → AI models**.
- The rest of what it doesn't do: [known limitations](KNOWN_LIMITATIONS.md).
