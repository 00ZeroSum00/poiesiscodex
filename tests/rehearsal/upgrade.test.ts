// Upgrade rehearsal from the last release (P17-07). Opt-in, about 6 minutes with cached image
// layers: `pnpm test:upgrade`. Never at the same time as E2E, another rehearsal or a build.
//
// Installs the exact commit production runs as a throwaway stack
// (poiesiscodex-rehearsal-from<time>, 127.0.0.1:3231, restore check on 5436), fills it with
// synthetic content through that release's own API, upgrades it with this checkout's
// `prod:upgrade`, and checks that everything is still there and reads the same, that the new
// features work on the old content, that a project bundle downloaded from the old release
// still imports, and that a backup taken by the old release can be recovered into the new
// one. Production, the dev database and other containers are not touched. Everything it
// creates is removed at the end, unless REHEARSAL_KEEP=1.
//
// For the next release: set RELEASED to the commit of the version production then runs.
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseEnvFile, parseProdArgs } from "../../scripts/lib/prod.ts";
import { Stack } from "../../scripts/lib/stack.ts";
import { checkEpub } from "../support/epub-check.ts";
import { readPdf } from "../support/read-pdf.ts";
import { Api, doc, maskedCount, waitFor } from "./harness.ts";
import { Rehearsal, portFree, repo } from "./stack.ts";

const RELEASED = { version: "1.3.0", commit: "de4de2c" };

const R = new Rehearsal("from", 3231);
const { project, api, target, settings } = R;
const next = path.join(R.work, "checkout-next");
const restorePort = 5436;
const nextVersion = R.version(repo);

interface Row {
  id: string;
  version: number;
}
interface Relation extends Row {
  direction: "out" | "in";
  family: string;
  kind: string;
  sourceWord?: string;
  targetWord?: string;
  familyLabel?: string | null;
}

const state = {
  failed: false,
  seriesId: "",
  novelId: "",
  secondId: "",
  sceneId: "",
  ada: "",
  ben: "",
  cleo: "",
  snippetId: "",
  promptId: "",
  bundle: Buffer.alloc(0) as Buffer,
  backup: "",
  before: "",
  counts: "",
};

function note(text: string): void {
  console.warn(text);
  if (process.env.REHEARSAL_NOTES) appendFileSync(process.env.REHEARSAL_NOTES, `${text}\n`);
}

async function make<T extends { id: string } = Row>(url: string, body: unknown): Promise<T> {
  const r = await api.json<T>(`/api/v1${url}`, "POST", body, { "idempotency-key": randomUUID() });
  expect(r.status, `${url}: ${JSON.stringify(r.body)}`).toBe(201);
  return r.body;
}

async function get<T = unknown>(url: string): Promise<T> {
  const r = await api.json<T>(`/api/v1${url}`);
  expect(r.status, `${url}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
}

/** Row counts of every content table (sessions, jobs and audit rows change on their own). */
async function counts(): Promise<string> {
  const tables = [
    "User",
    "Workspace",
    "Series",
    "Novel",
    "Act",
    "Chapter",
    "Scene",
    "SceneContent",
    "SceneRevision",
    "CodexEntry",
    "CodexRelation",
    "Snippet",
    "Prompt",
    "PromptVersion",
  ];
  const parts = tables.map((t) => `SELECT '${t}' AS t, count(*) AS n FROM "${t}"`);
  return R.psql(`SELECT t || '=' || n FROM (${parts.join(" UNION ALL ")}) x ORDER BY t`);
}

/** Docker's restart rule for a service's container. */
async function restartRule(service: "app" | "db"): Promise<string> {
  const r = await R.docker([
    "inspect",
    "--format",
    "{{.HostConfig.RestartPolicy.Name}}",
    `${project}-${service}-1`,
  ]);
  return r.out.trim();
}

/** The author's words and links as stored: only columns both versions have. */
async function content(): Promise<string> {
  const rows = await R.psql(
    `SELECT 'scene', "sceneId", version, md5(doc::text) FROM "SceneContent"
     UNION ALL SELECT 'snippet', id, version, md5(doc::text) FROM "Snippet"
     UNION ALL SELECT 'relation', id, version, "sourceId" || ' ' || "targetId" || ' ' || family::text || ' ' || kind || ' ' || directional FROM "CodexRelation"
     UNION ALL SELECT 'novel', id, version, title || ' ' || coalesce("seriesRank", '') FROM "Novel"
     ORDER BY 1, 2`,
  );
  const markdown = await api.text(`/api/v1/novels/${state.novelId}/export?format=markdown`);
  expect(markdown.status).toBe(200);
  return `${rows}\n${markdown.text}`;
}

function step(name: string, fn: () => Promise<void>): void {
  it(name, async (context) => {
    if (state.failed) context.skip();
    try {
      await fn();
    } catch (error) {
      state.failed = true;
      throw error;
    }
  });
}

/** What the new release must say about the content made in the old one. */
async function expectOldContent(): Promise<void> {
  const ben = await get<Relation[]>(`/codex/entries/${state.ben}/relations`);
  expect(
    ben.map((r) => [r.family, r.sourceWord, r.targetWord, r.familyLabel]).sort(),
    "old family links keep their meaning, in neutral words",
  ).toEqual([
    ["parent_biological", "neutral", "neutral", "Child of"],
    ["partner", "neutral", "neutral", "Partner of"],
  ]);
  const series = await get<{ books: { id: string; number: number | null }[] }>(
    `/series/${state.seriesId}`,
  );
  expect(series.books.map((b) => [b.id, b.number])).toEqual([
    [state.novelId, null],
    [state.secondId, null],
  ]);
  const prompt = await get(`/prompts/${state.promptId}`);
  expect(JSON.stringify(prompt)).toContain("{{snippets}}");
}

beforeAll(async () => {
  for (const port of [R.port, restorePort]) {
    expect(await portFree(port), `port ${String(port)} must be free`).toBe(true);
  }
}, 60_000);

afterAll(async () => {
  await R.teardown();
}, 600_000);

describe(`upgrade ${RELEASED.version} → ${nextVersion} (${project})`, () => {
  step(`1. installs ${RELEASED.version} and writes content with it`, async () => {
    await R.checkOutCommit(RELEASED.commit, R.checkout);
    await R.checkOutCommit(await R.workingTreeCommit(), next);
    expect(R.version()).toBe(RELEASED.version);
    R.versions.add(nextVersion);
    await R.install();

    state.seriesId = (await make("/series", { title: "The Lamp Books" })).id;
    state.novelId = (await make("/novels", { title: "The Lamp", seriesId: state.seriesId })).id;
    state.secondId = (await make("/novels", { title: "The Tide", seriesId: state.seriesId })).id;
    const act = await make(`/novels/${state.novelId}/acts`, { title: "Act One" });
    const chapter = await make(`/acts/${act.id}/chapters`, { title: "Arrival" });
    state.sceneId = (await make(`/chapters/${chapter.id}/scenes`, { title: "The log" })).id;
    const entry = async (name: string) =>
      (await make(`/novels/${state.novelId}/codex`, { type: "character", name })).id;
    state.ada = await entry("Ada");
    state.ben = await entry("Ben");
    state.cleo = await entry("Cleo");
    const saved = await api.json(`/api/v1/scenes/${state.sceneId}/content`, "PUT", {
      expectedVersion: 0,
      clientId: "rehearsal-client-1",
      schemaVersion: 1,
      doc: doc(["Ada lit the lamp while Ben watched.", "By morning the fog had lifted."]),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await make(`/codex/entries/${state.ada}/relations`, {
      targetId: state.ben,
      family: "parent_biological",
    });
    await make(`/codex/entries/${state.ben}/relations`, {
      targetId: state.cleo,
      family: "partner",
      directional: false,
    });
    await make(`/codex/entries/${state.ada}/relations`, { targetId: state.cleo, kind: "trusts" });
    state.snippetId = (
      await make(`/novels/${state.novelId}/snippets`, {
        title: "Weather notes",
        doc: doc(["Fog in the mornings."]),
      })
    ).id;
    state.promptId = (
      await make("/prompts", {
        kind: "component",
        name: "Notes block",
        slug: "notes-block",
        userTemplate: "Notes: {{snippets}}",
      })
    ).id;
    const novel = await get<Row>(`/novels/${state.novelId}`);
    const form = new FormData();
    const png = await sharp({
      create: { width: 400, height: 600, channels: 3, background: { r: 30, g: 60, b: 90 } },
    })
      .png()
      .toBuffer();
    form.set("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "cover.png");
    form.set("expectedVersion", String(novel.version));
    const cover = await api.call(`/api/v1/novels/${state.novelId}/cover`, {
      method: "PUT",
      body: form,
    });
    expect(cover.status, await cover.text()).toBe(200);

    const bundle = await api.bytes(`/api/v1/series/${state.seriesId}/bundle`);
    expect(bundle.status).toBe(200);
    state.bundle = bundle.bytes;
    const backup = await R.pnpm(R.checkout, ["prod:backup", "--", ...target]);
    expect(backup.code, backup.out.slice(-1500)).toBe(0);
    state.backup = /Backup complete: (poiesiscodex-\d{8}T\d{6}Z)/.exec(backup.out)?.[1] ?? "";
    expect(state.backup).not.toBe("");
    state.before = await content();
    state.counts = await counts();
  });

  step(`2. upgrades to ${nextVersion} with everything kept`, async () => {
    const install = await R.pnpm(next, ["install", "--frozen-lockfile"]);
    expect(install.code, install.out.slice(-1500)).toBe(0);
    const upgrade = await R.pnpm(next, ["prod:upgrade", "--", ...target]);
    expect(upgrade.code, upgrade.out.slice(-2500)).toBe(0);
    expect(upgrade.out).toContain(`UPGRADED ${project} from ${RELEASED.version} to ${nextVersion}`);
    note(/Database updates to apply: .*/.exec(upgrade.out)?.[0] ?? "No database updates.");
    expect(parseEnvFile(readFileSync(settings, "utf8")).get("POIESIS_VERSION")).toBe(nextVersion);
    await R.signIn();
    const system = await get<{ app?: { version?: string } }>("/system");
    expect(system.app?.version).toBe(nextVersion);
    expect(await content()).toBe(state.before);
    expect(await counts()).toBe(state.counts);
    await expectOldContent();
  });

  step("2b. starts with Docker, except while an upgrade or recovery holds it stopped", async () => {
    // What Docker does with these rules when it starts is Docker's own; restarting Docker
    // here would stop other projects, so the rules themselves are checked (ADR-141).
    expect([await restartRule("app"), await restartRule("db")]).toEqual(["always", "always"]);
    const stack = new Stack(
      next,
      parseProdArgs(target, next),
      parseEnvFile(readFileSync(settings, "utf8")),
    );
    await stack.stopApp();
    expect(await restartRule("app"), "held stopped").toBe("no");
    expect(await restartRule("db")).toBe("always");
    await stack.startApp(nextVersion);
    expect(await restartRule("app"), "started again").toBe("always");
    expect(await R.ready()).toBe(200);
  });

  step("3. the new features work on the old content", async () => {
    // Graph: the old relations, and an appear-together link from text written in the old
    // release, without saving the scene again.
    interface Graph {
      nodes: unknown[];
      edges: unknown[];
      together: { sourceId: string; targetId: string; scenes: number }[];
    }
    await waitFor(
      "the appear-together link",
      async () => (await get<Graph>(`/novels/${state.novelId}/graph`)).together.length === 1,
      60_000,
    );
    const graph = await get<Graph>(`/novels/${state.novelId}/graph`);
    expect(graph.nodes).toHaveLength(3);
    expect(graph.edges).toHaveLength(3);
    const shared = await get(
      `/novels/${state.novelId}/graph/together?a=${state.ada}&b=${state.ben}`,
    );
    expect(JSON.stringify(shared)).toContain("lit the lamp");
    // Mentions name the act, chapter and scene.
    const mentions = await get(`/codex/entries/${state.ada}/mentions`);
    for (const word of ["Act One", "Arrival", "The log"]) {
      expect(JSON.stringify(mentions)).toContain(word);
    }

    // Family words on an existing link, and a book number.
    const link = (await get<Relation[]>(`/codex/entries/${state.ben}/relations`)).find(
      (r) => r.family === "parent_biological",
    );
    const worded = await api.json(`/api/v1/codex/relations/${link?.id ?? ""}`, "PATCH", {
      expectedVersion: link?.version,
      sourceWord: "feminine",
      targetWord: "masculine",
    });
    expect(worded.status, JSON.stringify(worded.body)).toBe(200);
    const labels = async (id: string) =>
      (await get<Relation[]>(`/codex/entries/${id}/relations`)).map((r) => r.familyLabel);
    expect(await labels(state.ben)).toContain("Son of");
    expect(await labels(state.ada)).toContain("Mother of");
    const second = await get<Row>(`/novels/${state.secondId}`);
    const numbered = await api.json<{ series: { number: number } }>(
      `/api/v1/novels/${state.secondId}`,
      "PATCH",
      { expectedVersion: second.version, seriesNumber: 1.5 },
    );
    expect(numbered.status, JSON.stringify(numbered.body)).toBe(200);
    expect(numbered.body.series.number).toBe(1.5);

    // A place in the graph is kept (P18-03).
    const placed = await api.json(`/api/v1/novels/${state.novelId}/graph/places`, "PUT", {
      entryId: state.ada,
      at: { x: 40, y: -25 },
      expectedVersion: 0,
    });
    expect(placed.status, JSON.stringify(placed.body)).toBe(200);
    const kept = await get<{ places: { entryId: string; x: number; y: number }[] }>(
      `/novels/${state.novelId}/graph`,
    );
    expect(kept.places).toMatchObject([{ entryId: state.ada, x: 40, y: -25 }]);

    // The old text as an e-book and, through the job worker of the built image, as a PDF.
    const epub = await api.bytes(`/api/v1/novels/${state.novelId}/export?format=epub`);
    expect(epub.status).toBe(200);
    const book = checkEpub(epub.bytes);
    expect(book.problems).toEqual([]);
    expect(book.pages.some((p) => p.xml.includes("By morning the fog had lifted."))).toBe(true);
    const asked = await api.json<{ id: string }>(`/api/v1/novels/${state.novelId}/pdf`, "POST", {
      scope: "novel",
      beats: false,
      excluded: false,
      acts: true,
      subtitles: true,
      summaries: false,
      layout: "book",
      paper: "a5",
    });
    expect(asked.status, JSON.stringify(asked.body)).toBeLessThan(300);
    const pdf = `/novels/${state.novelId}/pdf/${asked.body.id}`;
    await waitFor(
      "the PDF",
      async () => {
        const now = await get<{ state: string }>(pdf);
        if (now.state === "failed") throw new Error("the PDF failed");
        return now.state === "ready";
      },
      60_000,
    );
    const file = await api.bytes(`/api/v1${pdf}/file`);
    expect(file.status).toBe(200);
    const pages = (await readPdf(file.bytes)).pages.map((p) => p.text).join(" ");
    expect(pages).toContain("By morning the fog had lifted.");
  });

  step(
    "3a. story checks and search by meaning are still off or empty, and tabs find old content",
    async () => {
      const novel = `/novels/${state.novelId}`;
      expect(await get(`${novel}/story-checks`)).toEqual([]);
      expect(await get(`${novel}/story-findings`)).toEqual([]);
      expect(await get(`${novel}/meaning`)).toMatchObject({ on: false });
      const search = await api.json<{ state: string; hits: unknown[] }>(
        "/api/v1/search/meaning",
        "POST",
        { q: "a lamp by the sea", scope: "novel", novelId: state.novelId },
      );
      expect(search.status, JSON.stringify(search.body)).toBe(200);
      expect(search.body).toMatchObject({ state: "off", hits: [] });
      // Tabs name content written in the old release.
      const items = [`scene:${state.sceneId}`, `entry:${state.ada}`, `musing:${state.snippetId}`];
      const tabs = await get<{ title: string; closed: string | null }[]>(
        `${novel}/tabs?items=${encodeURIComponent(items.join(","))}`,
      );
      expect(tabs.map((t) => [t.title, t.closed])).toEqual([
        ["The log", null],
        ["Ada", null],
        ["Weather notes", null],
      ]);
      // The built image serves what installing as an app needs, also signed out.
      const manifest = await fetch(`${R.base}/manifest.webmanifest`);
      expect(manifest.status).toBe(200);
      const { icons } = (await manifest.json()) as { icons: { src: string }[] };
      expect(icons).toHaveLength(3);
      for (const icon of icons) {
        const file = await fetch(`${R.base}${icon.src}`);
        expect([file.status, file.headers.get("content-type")]).toEqual([200, "image/png"]);
      }
    },
  );

  step("3b. the password can be changed, and reset from this PC (P18-02)", async () => {
    const original = R.password;
    const fresh = () => `Rehearsal-${randomBytes(12).toString("hex")}`;
    const tryPassword = async (password: string) =>
      (
        await new Api(R.base).json("/api/auth/sign-in/email", "POST", {
          email: R.email,
          password,
        })
      ).status;
    // Another browser is signed in with the old password.
    const other = new Api(R.base);
    await other.json("/api/auth/sign-in/email", "POST", { email: R.email, password: original });
    expect((await other.json("/api/v1/me/preferences")).status).toBe(200);

    const changed = fresh();
    const change = await api.json("/api/v1/account/password", "POST", {
      currentPassword: original,
      newPassword: changed,
    });
    expect(change.status).toBe(200);
    expect((await api.json("/api/v1/me/preferences")).status, "this browser stays").toBe(200);
    expect((await other.json("/api/v1/me/preferences")).status, "the other is out").toBe(401);
    expect(await tryPassword(original), "the old password").toBe(401);
    expect(await tryPassword(changed), "the new password").toBe(200);

    const issued = await R.pnpm(next, ["prod:reset-password", "--", ...target, "--json"]);
    expect(issued.code, "prod:reset-password").toBe(0);
    const token = /"token":"([^"]+)"/.exec(issued.out)?.[1] ?? "";
    expect(token.length).toBeGreaterThan(20);
    const reset = fresh();
    const use = (newPassword: string) =>
      new Api(R.base).json("/api/v1/password-reset", "POST", { token, newPassword });
    expect((await use(reset)).status).toBe(200);
    expect((await use(fresh())).status, "a link works once").toBeGreaterThanOrEqual(400);
    expect((await api.json("/api/v1/me/preferences")).status, "everyone is out").toBe(401);
    expect(await tryPassword(changed), "the replaced password").toBe(401);
    R.password = reset;
    await R.signIn();
    // The older backup of step 5 brings its own password back.
    R.password = original;
  });

  step(`4. a project bundle downloaded from ${RELEASED.version} still imports`, async () => {
    const send = (mode: "check" | "import") => {
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(state.bundle)], { type: "application/zip" }));
      return api.call(`/api/v1/imports?mode=${mode}`, { method: "POST", body: form });
    };
    const check = await send("check");
    expect(check.status, await check.text()).toBe(200);
    const imported = await send("import");
    const text = await imported.text();
    expect(imported.status, text).toBe(201);
    const { novelIds } = JSON.parse(text) as { novelIds: string[] };
    expect(novelIds).toHaveLength(2);
    const exports = await Promise.all(
      novelIds.map((id) => api.text(`/api/v1/novels/${id}/export?format=markdown`)),
    );
    expect(exports.some((e) => e.text.includes("By morning the fog had lifted."))).toBe(true);
  });

  step(`5. a backup taken by ${RELEASED.version} recovers into ${nextVersion}`, async () => {
    const backupDir = parseEnvFile(readFileSync(settings, "utf8")).get("BACKUP_DIR") ?? "";
    const recover = await R.pnpm(next, [
      "prod:recover",
      path.join(backupDir, state.backup),
      "--confirm",
      state.backup,
      "--restore-port",
      String(restorePort),
      "--",
      ...target,
    ]);
    expect(recover.code, recover.out.slice(-2500)).toBe(0);
    expect(recover.out).toContain("RESTORE VERIFIED");
    expect(recover.out).toContain(`RECOVERED ${project} from ${state.backup}`);
    expect(await restartRule("app"), "after a recovery").toBe("always");
    await R.signIn();
    // Back to the old content (step 3's and 4's changes gone), brought up to date.
    expect(await content()).toBe(state.before);
    expect(await counts()).toBe(state.counts);
    await expectOldContent();
    expect(maskedCount(), "secrets in command output").toBe(0);
  });
});
