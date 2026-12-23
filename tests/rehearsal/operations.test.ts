// Production operational rehearsal (P16-05, MP§12 "Operational"). Opt-in, about 6 minutes
// with cached image layers: `pnpm test:rehearsal`. Never at the same time as E2E or a production build.
//
// Builds a temporary clean checkout of the working tree, installs it as a throwaway stack
// (poiesiscodex-rehearsal-ops<time>, 127.0.0.1:3231, restore check on 5436), and checks, in
// order: clean install; restart; database outage; Ollama unavailable; no internet; disk full;
// upgrade with data kept; backup and recovery with counts, hashes, sign-in and an export
// compared. Synthetic content only. Production, the dev database, the real Ollama (never
// contacted) and other containers are not touched. Everything it creates is removed at the
// end, unless REHEARSAL_KEEP=1.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { broadReaders } from "../../scripts/lib/backup-access.ts";
import { parseEnvFile, setEnvValue } from "../../scripts/lib/prod.ts";
import { doc, maskedCount, secretsOf, sh, waitFor } from "./harness.ts";
import { Rehearsal, portFree } from "./stack.ts";

const R = new Rehearsal("ops", 3231);
const { project, work, checkout, settings, log, base, email, password, api, target } = R;
const port = R.port;
const restorePort = 5436;
const checkoutNext = path.join(work, "checkout-next");
// An unused local port stands in for an Ollama that isn't running.
// Below 49152: Windows (Hyper-V) reserves changing ranges of the ports above it at each start.
const DEAD_OLLAMA_PORT = 29_998;
const deadOllama = `http://host.docker.internal:${String(DEAD_OLLAMA_PORT)}`;
const CANARY = `canary-${randomBytes(16).toString("hex")}`;

/** Every file under a folder. */
function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

const state: {
  failed: boolean;
  version: string;
  nextVersion: string;
  novelId: string;
  sceneId: string;
  sceneVersion: number;
  markdown: string;
  coverBytes: Buffer | null;
  counts: Record<string, number>;
} = {
  failed: false,
  version: "",
  nextVersion: "",
  novelId: "",
  sceneId: "",
  sceneVersion: 0,
  markdown: "",
  coverBytes: null,
  counts: {},
};

const compose = (extraFiles: string[] = []) => R.compose(extraFiles);
const docker = (args: string[], allowFail = false) => R.docker(args, allowFail);
const pnpm = (dir: string, args: string[]) => R.pnpm(dir, args);
const psql = (sql: string) => R.psql(sql);
const signIn = () => R.signIn();
const ready = () => R.ready();

async function counts(): Promise<Record<string, number>> {
  // Content tables (sessions, audit events, jobs and stored-file rows change on their own).
  const tables = [
    "User",
    "Workspace",
    "Novel",
    "Act",
    "Chapter",
    "Scene",
    "SceneContent",
    "SceneRevision",
    "CodexEntry",
  ];
  const out: Record<string, number> = {};
  for (const table of tables) out[table] = Number(await psql(`SELECT count(*) FROM "${table}"`));
  return out;
}

async function sceneText(): Promise<{ version: number; text: string }> {
  const r = await api.json<{ version: number; doc: unknown }>(
    `/api/v1/scenes/${state.sceneId}/content`,
  );
  expect(r.status, "scene content").toBe(200);
  return { version: r.body.version, text: JSON.stringify(r.body.doc) };
}

async function save(paragraphs: string[]): Promise<{ status: number; body: unknown }> {
  const r = await api.json<{ version?: number }>(`/api/v1/scenes/${state.sceneId}/content`, "PUT", {
    expectedVersion: state.sceneVersion,
    clientId: "rehearsal-client-1",
    schemaVersion: 1,
    doc: doc(paragraphs),
  });
  if (r.status === 200 && typeof r.body.version === "number") state.sceneVersion = r.body.version;
  return r;
}

async function exportMarkdown(): Promise<string> {
  const r = await api.text(`/api/v1/novels/${state.novelId}/export?format=markdown`);
  expect(r.status, "markdown export").toBe(200);
  return r.text;
}

/** The cover's path on this server, if the novel has one. */
async function coverUrl(): Promise<string | null> {
  const novel = await api.json<{ cover?: { coverUrl?: string } | null }>(
    `/api/v1/novels/${state.novelId}`,
  );
  const url = novel.body.cover?.coverUrl;
  return url ? url.replace(/^https?:\/\/[^/]+/, "") : null;
}

async function coverBytes(): Promise<Buffer | null> {
  const novel = await api.json<{ cover?: { coverUrl?: string } | null }>(
    `/api/v1/novels/${state.novelId}`,
  );
  const url = novel.body.cover?.coverUrl;
  if (!url) return null;
  const r = await api.bytes(url.replace(/^https?:\/\/[^/]+/, ""));
  return r.status === 200 ? r.bytes : null;
}

async function uploadCover(png: Buffer): Promise<{ status: number; body: unknown }> {
  const novel = await api.json<{ version: number }>(`/api/v1/novels/${state.novelId}`);
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "cover.png");
  form.set("expectedVersion", String(novel.body.version));
  const response = await api.call(`/api/v1/novels/${state.novelId}/cover`, {
    method: "PUT",
    body: form,
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: response.status, body };
}

/** Details for the test report: printed, and appended to REHEARSAL_NOTES if set. */
function note(text: string): void {
  console.warn(text);
  const file = process.env.REHEARSAL_NOTES;
  if (file) appendFileSync(file, `${text}\n`);
}

/** Each step needs the ones before it; after a failure the rest are skipped, not run blind. */
function step(name: string, fn: () => Promise<void>, timeout = 900_000): void {
  it(
    name,
    async (context) => {
      if (state.failed) context.skip();
      try {
        await fn();
      } catch (error) {
        state.failed = true;
        throw error;
      }
    },
    timeout,
  );
}

beforeAll(async () => {
  for (const p of [port, restorePort, DEAD_OLLAMA_PORT]) {
    expect(await portFree(p), `port ${String(p)} must be free`).toBe(true);
  }
}, 60_000);

afterAll(async () => {
  await R.teardown();
}, 600_000);

describe(`production rehearsal ${project}`, () => {
  step("1. installs from a clean checkout and creates the owner", async () => {
    await R.checkOut([checkoutNext]);
    // A local settings file with a canary: .dockerignore must keep it out of every image.
    for (const dir of [checkout, checkoutNext]) {
      writeFileSync(path.join(dir, ".env.production.local"), `REHEARSAL_CANARY=${CANARY}\n`);
    }
    state.version = R.version();
    // The next version for the upgrade: the patch number plus one.
    const [major, minor, patch] = state.version.split(/[.-]/).map(Number);
    state.nextVersion = `${String(major)}.${String(minor)}.${String((patch ?? 0) + 1)}-rehearsal`;
    const pkgNext = path.join(checkoutNext, "package.json");
    writeFileSync(
      pkgNext,
      readFileSync(pkgNext, "utf8").replace(
        `"version": "${state.version}"`,
        `"version": "${state.nextVersion}"`,
      ),
    );

    R.versions.add(state.nextVersion);
    await R.install();
    expect(await ready()).toBe(200);
    // Setup again is harmless.
    const again = await pnpm(checkout, ["prod:setup", "--", ...target]);
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/already installed and running/i);
  });

  step("2. writes synthetic content: novel, scene text, Codex entry, cover", async () => {
    const novel = await api.json<{ id: string }>(
      "/api/v1/novels",
      "POST",
      { title: "The Lighthouse Rehearsal" },
      { "idempotency-key": randomUUID() },
    );
    expect(novel.status).toBe(201);
    state.novelId = novel.body.id;
    const act = await api.json<{ id: string }>(`/api/v1/novels/${state.novelId}/acts`, "POST", {
      title: "Act One",
    });
    expect(act.status, JSON.stringify(act.body)).toBe(201);
    const chapter = await api.json<{ id: string }>(`/api/v1/acts/${act.body.id}/chapters`, "POST", {
      title: "Arrival",
    });
    expect(chapter.status, JSON.stringify(chapter.body)).toBe(201);
    const scene = await api.json<{ id: string }>(
      `/api/v1/chapters/${chapter.body.id}/scenes`,
      "POST",
      { title: "The keeper's log" },
    );
    expect(scene.status, JSON.stringify(scene.body)).toBe(201);
    state.sceneId = scene.body.id;
    const saved = await save([
      "The lamp turned all night.",
      "By morning the fog had lifted from the harbour.",
    ]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const entry = await api.json(`/api/v1/novels/${state.novelId}/codex`, "POST", {
      type: "character",
      name: "Marta Vell",
    });
    expect(entry.status, JSON.stringify(entry.body)).toBe(201);
    const png = await sharp({
      create: { width: 400, height: 600, channels: 3, background: { r: 30, g: 60, b: 90 } },
    })
      .png()
      .toBuffer();
    const cover = await uploadCover(png);
    expect(cover.status, JSON.stringify(cover.body)).toBe(200);
    state.coverBytes = await coverBytes();
    expect(state.coverBytes?.length ?? 0).toBeGreaterThan(0);
    state.markdown = await exportMarkdown();
    expect(state.markdown).toContain("By morning the fog had lifted");
    state.counts = await counts();
    expect(state.counts.Novel).toBe(1);
  });

  step("3. a restart of the whole stack keeps everything", async () => {
    await docker([...compose(), "restart"]);
    await waitFor("ready after restart", async () => (await ready()) === 200, 120_000);
    await signIn();
    expect((await sceneText()).text).toContain("fog had lifted");
    expect(await exportMarkdown()).toBe(state.markdown);
    expect(await counts()).toEqual(state.counts);
  });

  step("4. a database outage is reported, nothing is lost, and it recovers", async () => {
    const before = await sceneText();
    await docker([...compose(), "stop", "db"]);
    await waitFor("ready to report the outage", async () => (await ready()) === 503, 30_000);
    const health = await fetch(`${base}/api/health`);
    expect(health.status, "liveness stays up").toBe(200);
    const read = await api.json<{ error?: { code?: string } }>(
      `/api/v1/scenes/${state.sceneId}/content`,
    );
    expect(read.status, JSON.stringify(read.body)).toBeGreaterThanOrEqual(500);
    expect(read.body.error?.code, "error envelope").toBeTruthy();
    const write = await save(["Written while the database was down."]);
    expect(write.status).toBeGreaterThanOrEqual(500);
    const appState = await docker([
      "ps",
      "--filter",
      `label=com.docker.compose.project=${project}`,
      "--filter",
      "label=com.docker.compose.service=app",
      "--format",
      "{{.State}}",
    ]);
    expect(appState.out.trim()).toBe("running");

    await docker([...compose(), "start", "db"]);
    const seconds = await waitFor(
      "ready after the database is back",
      async () => (await ready()) === 200,
      120_000,
    );
    note(`  ready again ${String(Math.round(seconds / 1000))} s after the database started`);
    await signIn();
    const after = await sceneText();
    expect(after).toEqual(before);
    expect(after.text).not.toContain("database was down");
    const retry = await save([
      "The lamp turned all night.",
      "By morning the fog had lifted from the harbour.",
      "Saved after the outage.",
    ]);
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    state.markdown = await exportMarkdown();
    state.counts = await counts();
  });

  step("5. with Ollama unavailable the app says so and writing still works", async () => {
    // Point the app at an unused port; the real Ollama is never contacted.
    const original = readFileSync(settings, "utf8");
    let text = setEnvValue(original, "OLLAMA_BASE_URL", deadOllama);
    text = setEnvValue(text, "AI_LOCAL_ENDPOINTS", deadOllama);
    writeFileSync(settings, text);
    try {
      await docker([...compose(), "up", "-d", "--no-deps", "--wait", "app"]);
      await signIn();
      const status = await api.json<{ suggestedOllamaUrl: string | null }>("/api/v1/ai/status");
      expect(status.body.suggestedOllamaUrl).toBe(deadOllama);
      const connection = await api.json<{ id: string }>("/api/v1/ai/connections", "POST", {
        name: "Ollama (stopped)",
        type: "ollama",
        baseUrl: deadOllama,
      });
      expect(connection.status, JSON.stringify(connection.body)).toBe(201);
      const test = await api.json<{ ok: boolean; category: string | null; message: string }>(
        `/api/v1/ai/connections/${connection.body.id}/test`,
        "POST",
        {},
      );
      expect(test.status).toBe(200);
      expect(test.body.ok).toBe(false);
      note(`  connection test: ${String(test.body.category)}: ${test.body.message}`);
      const saved = await save([
        "The lamp turned all night.",
        "By morning the fog had lifted from the harbour.",
        "Saved after the outage.",
        "Written with no model running.",
      ]);
      expect(saved.status).toBe(200);
      expect(await exportMarkdown()).toContain("Written with no model running.");
    } finally {
      writeFileSync(settings, original);
      await docker([...compose(), "up", "-d", "--no-deps", "--wait", "app"]);
    }
    await signIn();
    state.markdown = await exportMarkdown();
    state.counts = await counts();
  });

  step("6. with no internet (internal network only) the core works", async () => {
    const override = path.join(work, "no-internet.yaml");
    writeFileSync(
      override,
      `services:\n  app:\n    networks: !override [internal]\n    ports: !reset []\n`,
    );
    await docker([...compose([override]), "up", "-d", "--no-deps", "--wait", "app"]);
    try {
      // Inside the container: the internet is unreachable, and sign-in, reading, saving and
      // exporting work over the container's own port. Credentials come in through the
      // environment and are not printed.
      const script = `
        const base = "http://127.0.0.1:3000";
        const origin = process.env.APP_URL;
        const out = {};
        try { await fetch("https://example.com", { signal: AbortSignal.timeout(8000) }); out.internet = "reachable"; }
        catch { out.internet = "unreachable"; }
        let r = await fetch(base + "/api/auth/sign-in/email", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ email: process.env.R_EMAIL, password: process.env.R_PASSWORD }) });
        out.signIn = r.status;
        const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
        r = await fetch(base + "/api/v1/scenes/" + process.env.R_SCENE + "/content", { headers: { origin, cookie } });
        const content = await r.json();
        out.read = r.status;
        r = await fetch(base + "/api/v1/scenes/" + process.env.R_SCENE + "/content", { method: "PUT", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify({ expectedVersion: content.version, clientId: "rehearsal-client-1", schemaVersion: 1, doc: { type: "doc", content: [...content.doc.content, { type: "paragraph", content: [{ type: "text", text: "Saved with no internet." }] }] } }) });
        out.save = r.status;
        out.version = (await r.json()).version;
        r = await fetch(base + "/api/v1/novels/" + process.env.R_NOVEL + "/export?format=markdown", { headers: { origin, cookie } });
        out.export = r.status;
        out.exportHasText = (await r.text()).includes("Saved with no internet.");
        console.log(JSON.stringify(out));
      `;
      const container = `${project}-app-1`;
      const result = await sh(
        "docker",
        [
          "exec",
          "-i",
          "-e",
          `R_EMAIL=${email}`,
          "-e",
          `R_PASSWORD=${password}`,
          "-e",
          `R_SCENE=${state.sceneId}`,
          "-e",
          `R_NOVEL=${state.novelId}`,
          container,
          "node",
          "--input-type=module",
          "-",
        ],
        { log, input: script, secrets: [password] },
      );
      const line = result.out.trim().split(/\r?\n/).at(-1) ?? "";
      const out = JSON.parse(line) as Record<string, unknown>;
      expect(out).toMatchObject({
        internet: "unreachable",
        signIn: 200,
        read: 200,
        save: 200,
        export: 200,
        exportHasText: true,
      });
      state.sceneVersion = out.version as number;
      expect(await ready(), "no host port while internal-only").toBe(0);
    } finally {
      await docker([...compose(), "up", "-d", "--no-deps", "--wait", "app"]);
    }
    await signIn();
    state.markdown = await exportMarkdown();
    state.counts = await counts();
  });

  step(
    "7. a full disk is reported, the upload is refused cleanly and text still saves",
    async () => {
      // For this step only, the app stores files on a 1 MB tmpfs (ASSET_ROOT moved there).
      // Overriding the volume itself isn't honoured by Compose, so a second path is used.
      const override = path.join(work, "small-disk.yaml");
      writeFileSync(
        override,
        [
          "services:",
          "  app:",
          "    environment:",
          "      ASSET_ROOT: /data/small",
          "    tmpfs: !override",
          "      - /tmp",
          "      - /app/.next/cache:uid=1000,gid=1000",
          "      - /data/small:size=1m,uid=1000,gid=1000,mode=0755",
          "",
        ].join("\n"),
      );
      // Not --wait: with almost no free space the app is, rightly, not ready.
      await docker([...compose([override]), "up", "-d", "--no-deps", "app"]);
      try {
        await waitFor(
          "the app to answer",
          async () => (await fetch(`${base}/api/health`)).ok,
          120_000,
        );
        const readiness = await fetch(`${base}/api/ready`);
        const body = (await readiness.json()) as { checks: { disk: { state: string } } };
        expect(readiness.status, "readiness reports the disk").toBe(503);
        expect(body.checks.disk.state).toBe("fail");
        await signIn();
        // Random pixels don't compress, so the stored variants are large.
        const noise = await sharp(randomBytes(1500 * 1500 * 3), {
          raw: { width: 1500, height: 1500, channels: 3 },
        })
          .png()
          .toBuffer();
        const df = await sh("docker", ["exec", `${project}-app-1`, "df", "-k", "/data/small"], {
          log,
        });
        note(
          `  stored-files mount: ${df.out.trim().split(/\r?\n/).at(-1) ?? ""}; upload ${String(noise.length)} bytes`,
        );
        let refused: { status: number; body: unknown } | undefined;
        for (let i = 0; i < 12 && !refused; i += 1) {
          const r = await uploadCover(noise);
          note(`  upload ${String(i + 1)}: ${String(r.status)}`);
          if (r.status !== 200) refused = r;
        }
        expect(refused, "an upload is refused").toBeDefined();
        note(
          `  full disk: ${String(refused?.status)} ${JSON.stringify(refused?.body).slice(0, 300)}`,
        );
        expect(refused?.status).toBe(507);
        expect(JSON.stringify(refused?.body)).toMatch(/disk_full/);
        expect((await fetch(`${base}/api/health`)).status, "the app keeps running").toBe(200);
        // Nothing half-written is left, and the refused file isn't referenced.
        const leftovers = await sh(
          "docker",
          ["exec", `${project}-app-1`, "sh", "-c", "find /data/small -name '*.tmp' | wc -l"],
          { log },
        );
        expect(leftovers.out.trim()).toBe("0");
        const unreferenced = await psql(
          `SELECT count(*) FROM "Asset" WHERE status IN ('staged','ready') AND kind = 'cover' AND id NOT IN (SELECT "coverAssetId" FROM "Novel" WHERE "coverAssetId" IS NOT NULL)`,
        );
        expect(unreferenced).toBe("0");
        const saved = await save(["The lamp turned all night.", "Saved while the disk was full."]);
        expect(saved.status, "text still saves (it is in the database)").toBe(200);
      } finally {
        await docker([...compose(), "up", "-d", "--no-deps", "--wait", "app"]);
      }
      await signIn();
      // Back on the real volume; put the scene text back and choose a cover that exists there.
      const png = await sharp({
        create: { width: 400, height: 600, channels: 3, background: { r: 90, g: 40, b: 20 } },
      })
        .png()
        .toBuffer();
      expect((await uploadCover(png)).status).toBe(200);
      expect(
        (
          await save([
            "The lamp turned all night.",
            "By morning the fog had lifted from the harbour.",
          ])
        ).status,
      ).toBe(200);
      state.coverBytes = await coverBytes();
      state.markdown = await exportMarkdown();
      state.counts = await counts();
    },
  );

  step("8. an upgrade to the next version keeps the data", async () => {
    expect((await pnpm(checkoutNext, ["install", "--frozen-lockfile"])).code).toBe(0);
    const upgrade = await pnpm(checkoutNext, ["prod:upgrade", "--", ...target]);
    expect(upgrade.code, upgrade.out.slice(-2000)).toBe(0);
    expect(upgrade.out).toContain(
      `UPGRADED ${project} from ${state.version} to ${state.nextVersion}`,
    );
    expect(parseEnvFile(readFileSync(settings, "utf8")).get("POIESIS_VERSION")).toBe(
      state.nextVersion,
    );
    await signIn();
    const system = await api.json<{ app?: { version?: string } }>("/api/v1/system");
    expect(system.body.app?.version).toBe(state.nextVersion);
    expect(await exportMarkdown()).toBe(state.markdown);
    expect(await coverBytes()).toEqual(state.coverBytes);
    const now = await counts();
    // The upgrade's own backup run adds nothing to these tables.
    expect(now).toEqual(state.counts);
  });

  step("9. backup, then recovery: counts, file hashes, sign-in and the export match", async () => {
    const backup = await pnpm(checkoutNext, ["prod:backup", "--", ...target]);
    expect(backup.code, backup.out.slice(-1500)).toBe(0);
    const name = /Backup complete: (poiesiscodex-\d{8}T\d{6}Z)/.exec(backup.out)?.[1] ?? "";
    expect(name).not.toBe("");
    const backupDir = parseEnvFile(readFileSync(settings, "utf8")).get("BACKUP_DIR") ?? "";
    const manifest = JSON.parse(
      readFileSync(path.join(backupDir, name, "manifest.json"), "utf8"),
    ) as { assets: { files: { path: string; sha256: string }[] } };
    const expectedMarkdown = state.markdown;
    const expectedCover = state.coverBytes;
    const expectedCounts = await counts();

    // Changes after the backup, which the recovery must undo.
    expect((await save(["Written after the backup; the recovery removes this."])).status).toBe(200);
    expect(
      (
        await api.json(`/api/v1/novels/${state.novelId}/codex`, "POST", {
          type: "location",
          name: "The Breakwater",
        })
      ).status,
    ).toBe(201);

    const check = await pnpm(checkoutNext, [
      "prod:recover",
      path.join(backupDir, name),
      "--",
      ...target,
    ]);
    expect(check.code).toBe(0);
    expect(check.out).toContain("Nothing was changed");
    const recover = await pnpm(checkoutNext, [
      "prod:recover",
      path.join(backupDir, name),
      "--confirm",
      name,
      "--restore-port",
      String(restorePort),
      "--",
      ...target,
    ]);
    expect(recover.code, recover.out.slice(-2500)).toBe(0);
    expect(recover.out).toContain("RESTORE VERIFIED");
    expect(recover.out).toContain(`RECOVERED ${project} from ${name}`);

    await signIn();
    expect(await exportMarkdown()).toBe(expectedMarkdown);
    expect((await sceneText()).text).not.toContain("after the backup");
    expect(await coverBytes()).toEqual(expectedCover);
    expect(await counts()).toEqual(expectedCounts);
    // Every stored file's hash in the live volume matches the backup's manifest.
    const hashes = await sh(
      "docker",
      [
        "exec",
        `${project}-app-1`,
        "sh",
        "-c",
        "cd /data/assets && find . -path ./.recover-* -prune -o -type f -print0 | xargs -0 sha256sum",
      ],
      { log },
    );
    const live = new Map(
      hashes.out
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [sha = "", file = ""] = line.split(/\s+/);
          return [file.replace(/^\.\//, ""), sha] as const;
        }),
    );
    expect(live.size).toBe(manifest.assets.files.length);
    for (const file of manifest.assets.files)
      expect(live.get(file.path), file.path).toBe(file.sha256);
    // The cover served is one of the backup's stored files, byte for byte.
    const thumbHash = createHash("sha256")
      .update(expectedCover ?? Buffer.alloc(0))
      .digest("hex");
    expect(manifest.assets.files.some((f) => f.sha256 === thumbHash)).toBe(true);
  });

  step(
    "10. security review of the production build: headers, cookies, secrets, backup access",
    async () => {
      // Pages: the per-request CSP with a nonce on every script, and the static headers.
      const signInPage = await fetch(`${base}/sign-in`);
      expect(signInPage.status).toBe(200);
      const html = await signInPage.text();
      const csp = signInPage.headers.get("content-security-policy") ?? "";
      const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/=]+)' 'strict-dynamic'(;|$)/.exec(
        csp,
      )?.[1];
      expect(nonce, csp).toBeTruthy();
      for (const directive of [
        "default-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "connect-src 'self';",
      ]) {
        expect(csp).toContain(directive);
      }
      expect(csp).not.toMatch(/unsafe-eval|ws:|https?:/);
      const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
      expect(scripts.length).toBeGreaterThan(0);
      const withoutNonce = scripts.filter(
        (tag) =>
          !tag.includes(`nonce="${nonce ?? ""}"`) && !/type="application\/(ld\+)?json"/.test(tag),
      );
      expect(withoutNonce).toEqual([]);
      const staticUrl = /(\/_next\/static\/[^"']+\.js)/.exec(html)?.[1] ?? "";
      expect(staticUrl).not.toBe("");

      const fixed = {
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "same-origin",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-resource-policy": "same-origin",
      };
      const cover = await coverUrl();
      const checked: Record<string, Response> = {
        page: signInPage,
        static: await fetch(`${base}${staticUrl}`),
        health: await fetch(`${base}/api/health`),
        unauthenticated: await fetch(`${base}/api/v1/system`),
        signedIn: await api.call(`/api/v1/novels/${state.novelId}`),
        notFound: await fetch(`${base}/no-such-page`),
        ...(cover ? { cover: await api.call(cover) } : {}),
      };
      for (const [name, response] of Object.entries(checked)) {
        for (const [header, value] of Object.entries(fixed)) {
          expect(response.headers.get(header), `${name} ${header}`).toBe(value);
        }
        expect(response.headers.get("permissions-policy"), name).toContain("camera=()");
        expect(response.headers.get("x-powered-by"), name).toBeNull();
      }
      expect(checked.unauthenticated?.status).toBe(401);
      expect(checked.notFound?.status).toBe(404);
      for (const name of ["health", "unauthenticated", "signedIn"]) {
        expect(checked[name]?.headers.get("content-security-policy"), name).toBe(
          "default-src 'none'; frame-ancestors 'none'",
        );
      }
      expect(checked.signedIn?.headers.get("cache-control")).toBe("no-store");
      expect(checked.static?.headers.get("cache-control")).toContain("immutable");
      expect(checked.cover?.headers.get("cache-control") ?? "private").toMatch(/^private/);
      note(`CSP: ${csp.replace(/'nonce-[^']+'/, "'nonce-…'")}`);

      // Cookies: the session cookie is HttpOnly and SameSite; not Secure, because production
      // is plain http on localhost (ADR-133). A foreign Origin can't sign in.
      const signIn = await fetch(`${base}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: base, "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      expect(signIn.status).toBe(200);
      const cookies = signIn.headers.getSetCookie();
      const session = cookies.find((c) => c.startsWith("poiesis.session_token="));
      expect(session, cookies.map((c) => c.split("=")[0]).join(", ")).toBeTruthy();
      for (const cookie of cookies) {
        expect(cookie).toMatch(/;\s*HttpOnly/i);
        expect(cookie).toMatch(/;\s*SameSite=(Lax|Strict)/i);
        expect(cookie).toMatch(/;\s*Path=\//i);
      }
      note(`Cookies: ${cookies.map((c) => c.replace(/=[^;]*/, "=…")).join(" | ")}`);
      const sessionToken = decodeURIComponent(/^[^=]+=([^;.]+)/.exec(session ?? "")?.[1] ?? "");
      const foreign = await fetch(`${base}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: "http://attacker.example", "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      expect(foreign.status).toBe(403);

      // Secrets: the settings file's secrets, the owner password, the session token and the
      // canary planted in the checkouts (proves .dockerignore keeps local .env files out).
      const secrets = [...secretsOf(settings), password, sessionToken, CANARY].filter(
        (s) => s.length >= 8,
      );
      const leaks = (text: string) => secrets.filter((s) => text.includes(s)).length;
      for (const version of [state.version, state.nextVersion]) {
        for (const image of [
          "poiesiscodex-rehearsal",
          "poiesiscodex-rehearsal-migrate",
          "poiesiscodex-rehearsal-backup",
        ]) {
          const tag = `${image}:${version}`;
          const meta = R.raw("docker", [
            "image",
            "inspect",
            "--format",
            "{{json .Config.Env}}",
            tag,
          ]);
          expect(meta.code, tag).toBe(0);
          const history = R.raw("docker", [
            "history",
            "--no-trunc",
            "--format",
            "{{.CreatedBy}}",
            tag,
          ]);
          expect(leaks(meta.out) + leaks(history.out), `${tag} metadata`).toBe(0);
          // Every file in the image, read as root, with the secrets given on stdin (never on a
          // command line); and any .env, key or certificate file outside node_modules.
          const scan = R.raw(
            "docker",
            [
              "run",
              "--rm",
              "-i",
              "--network",
              "none",
              "--user",
              "0:0",
              "--entrypoint",
              "sh",
              tag,
              "-c",
              "grep -rlF -f /dev/stdin / --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev 2>/dev/null; " +
                "find / -xdev \\( -name '.env' -o -name '.env.*' \\) -not -path '*/node_modules/*' " +
                "-not -name '.env.example' 2>/dev/null; " +
                // Key and certificate files only if they hold a private key: the system's
                // public CA bundle (/usr/lib/ssl/cert.pem) is expected.
                "find / -xdev -type f \\( -name '*.pem' -o -name '*.key' \\) -not -path '*/node_modules/*' " +
                "-exec grep -l 'PRIVATE KEY' {} + 2>/dev/null; true",
            ],
            `${secrets.join("\n")}\n`,
          );
          expect(scan.out.trim(), `${tag} files`).toBe("");
        }
      }
      // The database image is PostgreSQL's own; it ships Debian's shared self-signed test key,
      // which is only harmless while the server doesn't use TLS (internal network only).
      expect(await psql("SHOW ssl")).toBe("off");
      // Logs of every service: no secret, no session token, no manuscript text.
      const logs = R.raw("docker", [...compose(), "logs", "--no-color"]);
      expect(logs.code).toBe(0);
      expect(logs.out.length).toBeGreaterThan(0);
      expect(leaks(logs.out), "secrets in logs").toBe(0);
      expect(logs.out.includes("By morning the fog had lifted"), "manuscript text in logs").toBe(
        false,
      );
      // Backups: manifests, checksums and every other file, byte for byte.
      const backupDir = parseEnvFile(readFileSync(settings, "utf8")).get("BACKUP_DIR") ?? "";
      let files = 0;
      for (const file of walk(backupDir)) {
        files += 1;
        const bytes = readFileSync(file);
        expect(secrets.filter((s) => bytes.includes(s)).length, path.basename(file)).toBe(0);
      }
      expect(files).toBeGreaterThan(2);
      note(
        `Secrets: none in ${String(files)} backup files, the logs, or 6 images (files, history, env)`,
      );

      // Backup folder access (Windows): the check warns when every account can read it, the
      // documented restriction silences it, and Docker can still write backups afterwards.
      if (process.platform === "win32") {
        expect(broadReaders(backupDir)).toEqual([]);
        const icacls = (args: string[], folder = backupDir) => {
          const r = R.raw("icacls", [folder, ...args]);
          expect(r.code, r.out).toBe(0);
        };
        // Like a folder on D:, which inherits "Authenticated Users" from the drive: grant it
        // on the parent (this rehearsal's own temporary folder) and let it be inherited.
        icacls(["/grant", "*S-1-5-11:(OI)(CI)(RX)"], path.dirname(backupDir));
        expect(broadReaders(backupDir)).toEqual(["Authenticated Users"]);
        const warned = await pnpm(checkoutNext, ["prod:backup", "--", ...target]);
        expect(warned.code, warned.out.slice(-1500)).toBe(0);
        expect(warned.out).toContain("other accounts on this computer can open the backup folder");
        // The command from docs/OPERATIONS.md "Backup folder access".
        icacls([
          "/inheritance:r",
          "/grant:r",
          `${process.env.USERNAME ?? ""}:(OI)(CI)F`,
          "*S-1-5-18:(OI)(CI)F",
          "*S-1-5-32-544:(OI)(CI)F",
        ]);
        expect(broadReaders(backupDir)).toEqual([]);
        const limited = await pnpm(checkoutNext, ["prod:backup", "--", ...target]);
        expect(limited.code, limited.out.slice(-1500)).toBe(0);
        expect(limited.out).not.toContain("other accounts");
        expect(limited.out).toMatch(/Backup complete/);
        note(
          "Backup folder: warning shown for Authenticated Users; after the documented icacls command, no warning and backups still written",
        );
      }
    },
  );

  step("11. no secret appeared in any command output", () => {
    // sh() masks secrets before logging and counts every time it had to.
    expect(maskedCount()).toBe(0);
    expect(readFileSync(log, "utf8")).toContain("UPGRADED");
    return Promise.resolve();
  });
});
