// Performance benchmark (P16-06, FND-027, MP§12). Opt-in: `pnpm test:benchmark`.
// Never at the same time as E2E, the operational rehearsal or a production build.
//
// Installs a throwaway stack (poiesiscodex-rehearsal-bench<time>, 127.0.0.1:3232) from a clean
// checkout of the working tree, fills it through the API with a synthetic novel (150,000
// words in 300 scenes, 1,000 Codex entries, 5,000 snippets, mentions from both), then
// measures, with p50/p95, cold (right after the app restarted) and warm:
//   - navigation: opening the writing view on a scene, in a real browser (Chromium);
//   - API reads: outline, scene text, Codex list, snippet list, the graph (P17-05), and how smoothly it moves in the browser (P17-06);
//   - save acknowledgement: the server's answer to saving a 500-word scene, alone and while
//     other requests run, and in the browser from typing to "Saved" (includes the 700 ms
//     autosave pause);
//   - search across scenes, Codex and snippets, and by meaning with everything indexed (P19-07);
//   - keystroke to next frame in the editor; page size (DOM nodes) and browser memory;
//   - memory of the app and database containers, idle and at the peak under load.
// Results (with the PC's hardware) go to BENCH_OUT, else poiesis-benchmark-<time>.json in the
// system temp folder. The targets from the master plan are checked last; the measurements
// themselves never fail the run. Everything is removed afterwards unless REHEARSAL_KEEP=1.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { passageHash, passagesOf } from "@/server/ai/meaning/passages.ts";
import { joinVectors, packVectors } from "@/server/ai/meaning/vectors.ts";
import { aiParagraphs } from "@/shared/text/ai-text.ts";
import { setEnvValue } from "../../scripts/lib/prod.ts";
import { checkEpub } from "../support/epub-check.ts";
import { readPdf } from "../support/read-pdf.ts";
import { measureGraphMotion, type MotionResult } from "./graph-motion.ts";
import { sh, waitFor } from "./harness.ts";
import { Rehearsal, portFree } from "./stack.ts";

const R = new Rehearsal("bench", 3232);
const api = R.api;
const out = process.env.BENCH_OUT ?? path.join(tmpdir(), `poiesis-benchmark-${R.stamp}.json`);

const SIZE = {
  scenes: 300,
  wordsPerScene: 500,
  codex: 1000,
  snippets: 5000,
  actsOf: 3,
  chaptersOf: 30,
};
// graphP95: P17-05 (the graph with its appear-together pairs, ADR-139).
// meaningP95: P19-07, without the time the model needs for the question.
const TARGETS = {
  navigationWarmP95: 2000,
  saveP95: 1000,
  searchP95: 500,
  graphP95: 500,
  meaningP95: 500,
};
// P17-06 (EXN-014): the graph moves at 30 frames a second or more and rests within 5 seconds.
const GRAPH_MOTION = { fps: 30, settleMs: 5000 };

// ----- synthetic text --------------------------------------------------------------------

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = prng(20261221);
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;

const WORDS = (
  "the a and of to in was her his it that with on for as at by from they she he had were but " +
  "not this all their been one would there which out when what so up into some could time them " +
  "than then over only very after where most through back still even under again before never " +
  "harbour lamp tide stone road wind rain light night morning letter ship door window river " +
  "bridge market field winter summer voice hand shadow silence fire table bread salt rope gate " +
  "tower bell garden mountain forest village city storm cloud season answer question promise " +
  "walked waited listened turned watched carried remembered opened closed whispered laughed " +
  "slowly quietly suddenly carefully almost already perhaps together alone beyond toward"
).split(" ");
const FIRST = [
  "Ar",
  "Bel",
  "Cor",
  "Dar",
  "El",
  "Fen",
  "Gal",
  "Hal",
  "Ir",
  "Jor",
  "Kel",
  "Lor",
  "Mar",
  "Nor",
  "Or",
  "Pel",
  "Quin",
  "Ros",
  "Sel",
  "Tor",
  "Ul",
  "Var",
  "Wen",
  "Yor",
  "Zan",
];
const MIDDLE = ["a", "e", "i", "o", "u", "ae", "ia", "on", "en", "ar"];
const LAST = ["d", "n", "r", "s", "th", "l", "x", "m", "v", "k"];
const NAMES: string[] = [];
for (const f of FIRST) for (const m of MIDDLE) for (const l of LAST) NAMES.push(`${f}${m}${l}`);
NAMES.sort(() => rand() - 0.5);
const CODEX = NAMES.slice(0, SIZE.codex);
const TYPES = ["character", "location", "item", "lore", "other"] as const;

function sentence(words: number, names: number): string {
  const parts: string[] = [];
  for (let i = 0; i < words - names; i += 1) parts.push(pick(WORDS));
  for (let i = 0; i < names; i += 1)
    parts.splice(Math.floor(rand() * parts.length), 0, pick(CODEX));
  const text = parts.join(" ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** 500 words in five paragraphs, three Codex names each, and a marker unique to the scene. */
function sceneDoc(n: number, extra = "") {
  const paragraphs: string[] = [];
  const per = SIZE.wordsPerScene / 5;
  for (let p = 0; p < 5; p += 1) {
    let text = "";
    let count = 0;
    while (count < per) {
      const len = Math.min(per - count, 8 + Math.floor(rand() * 10));
      text += `${sentence(len, p === 0 && count === 0 ? 0 : len > 12 ? 1 : 0)} `;
      count += len;
    }
    paragraphs.push(text.trim());
  }
  paragraphs[0] = `Ledgermark${String(n).padStart(4, "0")} ${paragraphs[0] ?? ""}${extra}`;
  return {
    type: "doc",
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  };
}

// ----- a pretend Ollama (P19-07) ---------------------------------------------------------
// Answers at once with vectors made from the text, so the program is measured and not a model.
// The owner's Ollama is never contacted: the stack may only reach this port.

const STUB_PORT = 29_997;
const DIMENSIONS = 1024;

function vectorOf(text: string): number[] {
  const next = prng(createHash("sha256").update(text).digest().readUInt32LE(0));
  return Array.from({ length: DIMENSIONS }, () => next() - 0.5);
}

const stub = createServer((req, res) => {
  const parts: Buffer[] = [];
  req.on("data", (part: Buffer) => parts.push(part));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}") as {
      model?: string;
      input?: string[];
    };
    const answers: Record<string, () => unknown> = {
      "/api/version": () => ({ version: "0.0.0-benchmark" }),
      "/api/tags": () => ({
        models: [
          { name: "bench-embed:1b", details: {} },
          { name: "bench-chat:1b", details: {} },
        ],
      }),
      "/api/show": () => ({
        details: {},
        model_info: { "general.architecture": "llama", "llama.context_length": 8192 },
        capabilities: [body.model?.startsWith("bench-embed") ? "embedding" : "completion"],
      }),
      "/api/embed": () => ({ model: "bench-embed:1b", embeddings: body.input?.map(vectorOf) }),
    };
    const answer = answers[req.url ?? ""];
    res.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(answer ? answer() : { error: "not found" }));
  });
});

// ----- measurement helpers ---------------------------------------------------------------

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? Number.NaN;
}
interface Stat {
  n: number;
  p50: number;
  p95: number;
  max: number;
}
function stat(values: number[]): Stat {
  const round = (x: number) => Math.round(x * 10) / 10;
  return {
    n: values.length,
    p50: round(percentile(values, 50)),
    p95: round(percentile(values, 95)),
    max: round(Math.max(...values)),
  };
}

async function timed(fn: () => Promise<number>, expectStatus = 200): Promise<number> {
  const start = performance.now();
  const status = await fn();
  const ms = performance.now() - start;
  if (status !== expectStatus)
    throw new Error(`answered ${String(status)}, expected ${String(expectStatus)}`);
  return ms;
}

async function repeat(
  n: number,
  warmup: number,
  fn: (i: number) => Promise<number>,
): Promise<Stat> {
  for (let i = 0; i < warmup; i += 1) await fn(-1 - i);
  const values: number[] = [];
  for (let i = 0; i < n; i += 1) values.push(await fn(i));
  return stat(values);
}

async function pool<T>(
  items: T[],
  size: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        await fn(items[index] as T, index);
      }
    }),
  );
}

/** docker stats for this stack's app and db, in MiB. */
async function memory(): Promise<Record<string, number>> {
  const r = await sh("docker", ["stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}"], {
    log: R.log,
  });
  const result: Record<string, number> = {};
  for (const line of r.out.split(/\r?\n/)) {
    const [name = "", usage = ""] = line.split("\t");
    if (!name.startsWith(`${R.project}-`)) continue;
    const m = /^([\d.]+)\s*(KiB|MiB|GiB|kB|MB|GB|B)/.exec(usage.trim());
    if (!m) continue;
    const factor: Record<string, number> = {
      B: 1 / 1024 ** 2,
      KiB: 1 / 1024,
      kB: 1 / 1024,
      MiB: 1,
      MB: 1,
      GiB: 1024,
      GB: 1024,
    };
    const service = name.slice(R.project.length + 1).replace(/-\d+$/, "");
    result[service] = Math.round(Number(m[1]) * (factor[m[2] ?? "MiB"] ?? 1));
  }
  return result;
}

/** Samples memory once a second until stopped; returns the peak per service. */
function memorySampler(): { stop: () => Promise<Record<string, number>> } {
  const peak: Record<string, number> = {};
  const control = { running: true };
  const loop = (async () => {
    while (control.running) {
      for (const [k, v] of Object.entries(await memory())) peak[k] = Math.max(peak[k] ?? 0, v);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  })();
  return {
    stop: async () => {
      control.running = false;
      await loop;
      return peak;
    },
  };
}

// ----- state -----------------------------------------------------------------------------

const state = {
  failed: false,
  novelId: "",
  scenes: [] as { id: string; version: number; title: string; n: number }[],
  results: {} as Record<string, unknown>,
};

function record(key: string, value: unknown): void {
  state.results[key] = value;
  writeFileSync(out, `${JSON.stringify(state.results, null, 2)}\n`);
  console.warn(`  ${key}: ${JSON.stringify(value)}`);
}

function step(name: string, fn: () => Promise<void>, timeout = 1_800_000): void {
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

let browser: Browser | undefined;

async function openWriting(sceneId: string, page: Page, title: string): Promise<number> {
  const start = performance.now();
  await page.goto(`${R.base}/novels/${state.novelId}/write?scene=${sceneId}`, {
    waitUntil: "commit",
  });
  await page
    .getByRole("textbox", { name: `Text of ${title}`, exact: true })
    .waitFor({ state: "visible", timeout: 30_000 });
  return performance.now() - start;
}

async function newSignedInPage() {
  if (!browser) browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const r = await context.request.post(`${R.base}/api/auth/sign-in/email`, {
    data: { email: R.email, password: R.password },
    headers: { origin: R.base },
  });
  expect(r.status()).toBe(200);
  return { context, page: await context.newPage() };
}

beforeAll(async () => {
  for (const p of [R.port, STUB_PORT])
    expect(await portFree(p), `port ${String(p)} must be free`).toBe(true);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  stub.closeAllConnections();
  stub.close();
  await R.teardown();
}, 600_000);

describe(`performance benchmark ${R.project}`, () => {
  step("1. hardware, then a clean install", async () => {
    const ps = await sh(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$c = Get-CimInstance Win32_Processor | Select-Object -First 1; $s = Get-CimInstance Win32_ComputerSystem; $o = Get-CimInstance Win32_OperatingSystem; $d = Get-PhysicalDisk | Select-Object FriendlyName, MediaType, BusType; [pscustomobject]@{ cpu = $c.Name.Trim(); cores = $c.NumberOfCores; threads = $c.NumberOfLogicalProcessors; ramGiB = [math]::Round($s.TotalPhysicalMemory / 1GB, 1); os = $o.Caption + ' ' + $o.Version; disks = $d } | ConvertTo-Json -Compress -Depth 3",
      ],
      { log: R.log },
    );
    const docker = await sh(
      "docker",
      ["info", "--format", "{{.NCPU}}\t{{.MemTotal}}\t{{.ServerVersion}}\t{{.OperatingSystem}}"],
      { log: R.log },
    );
    const [ncpu = "", mem = "", version = "", os = ""] = docker.out.trim().split("\t");
    record("hardware", {
      host: JSON.parse(ps.out.trim()) as unknown,
      docker: {
        cpus: Number(ncpu),
        memGiB: Math.round((Number(mem) / 1024 ** 3) * 10) / 10,
        version,
        os,
      },
      limits: "app 1 GiB / 2 CPUs, database 1 GiB / 2 CPUs (compose.yaml)",
    });
    await R.checkOut();
    await R.install();
  });

  step("2. fills a synthetic novel through the API", async () => {
    const started = performance.now();
    const novel = await api.json<{ id: string }>(
      "/api/v1/novels",
      "POST",
      { title: "The Long Ledger (benchmark)" },
      { "idempotency-key": randomUUID() },
    );
    expect(novel.status).toBe(201);
    state.novelId = novel.body.id;
    const chapters: string[] = [];
    for (let a = 0; a < SIZE.actsOf; a += 1) {
      const act = await api.json<{ id: string }>(`/api/v1/novels/${state.novelId}/acts`, "POST", {
        title: `Part ${String(a + 1)}`,
      });
      expect(act.status).toBe(201);
      for (let c = 0; c < SIZE.chaptersOf / SIZE.actsOf; c += 1) {
        const ch = await api.json<{ id: string }>(`/api/v1/acts/${act.body.id}/chapters`, "POST", {
          title: `Chapter ${String(chapters.length + 1)}`,
        });
        expect(ch.status).toBe(201);
        chapters.push(ch.body.id);
      }
    }
    // Scenes in order per chapter (sequential within a chapter keeps the order stable).
    const perChapter = SIZE.scenes / chapters.length;
    await pool(chapters, 4, async (chapterId, c) => {
      for (let s = 0; s < perChapter; s += 1) {
        const n = c * perChapter + s + 1;
        const title = `Scene ${String(n)}`;
        const scene = await api.json<{ id: string }>(
          `/api/v1/chapters/${chapterId}/scenes`,
          "POST",
          { title },
        );
        expect(scene.status).toBe(201);
        const saved = await api.json<{ version: number }>(
          `/api/v1/scenes/${scene.body.id}/content`,
          "PUT",
          {
            expectedVersion: 0,
            clientId: "benchmark-seed-1",
            schemaVersion: 1,
            doc: sceneDoc(n),
          },
        );
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        state.scenes.push({ id: scene.body.id, version: saved.body.version, title, n });
      }
    });
    state.scenes.sort((a, b) => a.n - b.n);
    await pool(CODEX, 6, async (name, i) => {
      const r = await api.json(`/api/v1/novels/${state.novelId}/codex`, "POST", {
        type: TYPES[i % TYPES.length],
        name,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    });
    await pool(
      Array.from({ length: SIZE.snippets }, (_, i) => i),
      6,
      async (i) => {
        const r = await api.json(`/api/v1/novels/${state.novelId}/snippets`, "POST", {
          title: `Note ${String(i + 1)}`,
          doc: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: sentence(30, 1) }] }],
          },
        });
        expect(r.status, JSON.stringify(r.body)).toBe(201);
      },
    );
    const seedSeconds = Math.round((performance.now() - started) / 1000);
    // Mention indexing runs in background jobs; measure once they are done.
    const indexSeconds = Math.round(
      (await waitFor(
        "background jobs to finish",
        async () =>
          Number(await R.psql(`SELECT count(*) FROM "Job" WHERE state IN ('queued','running')`)) ===
          0,
        1_200_000,
      )) / 1000,
    );
    // The everyday case: one more Codex entry re-indexes every source in the novel.
    const oneEntry = performance.now();
    const added = await api.json(`/api/v1/novels/${state.novelId}/codex`, "POST", {
      type: "character",
      name: "Wrenfield",
    });
    expect(added.status).toBe(201);
    await waitFor(
      "the re-index after one new entry",
      async () =>
        Number(await R.psql(`SELECT count(*) FROM "Job" WHERE state IN ('queued','running')`)) ===
        0,
      1_200_000,
    );
    const reindexOneEntrySeconds = Math.round((performance.now() - oneEntry) / 1000);
    const words = Number(
      await R.psql(
        `SELECT coalesce(sum(array_length(regexp_split_to_array(trim(regexp_replace(t, '\\s+', ' ', 'g')), ' '), 1)), 0) FROM (SELECT jsonb_path_query(c.doc, 'strict $.**.text') #>> '{}' AS t FROM "SceneContent" c) x`,
      ).catch(() => "0"),
    );
    record("data", {
      scenes: Number(await R.psql(`SELECT count(*) FROM "Scene"`)),
      words,
      codexEntries: Number(await R.psql(`SELECT count(*) FROM "CodexEntry"`)),
      snippets: Number(await R.psql(`SELECT count(*) FROM "Snippet"`)),
      mentions: Number(await R.psql(`SELECT count(*) FROM "Mention"`)),
      databaseMiB: Math.round(
        Number(await R.psql("SELECT pg_database_size(current_database())")) / 1024 ** 2,
      ),
      failedJobs: Number(await R.psql(`SELECT count(*) FROM "Job" WHERE state = 'failed'`)),
      seedSeconds,
      indexSecondsAfterSeed: indexSeconds,
      reindexOneEntrySeconds,
    });
    record("memoryIdleAfterSeedMiB", await memory());
  });

  step("3. cold: the first navigation and reads after the app restarts (3 restarts)", async () => {
    const nav: number[] = [];
    const structure: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      await R.docker([...R.compose(), "restart", "app"]);
      await waitFor("ready", async () => (await R.ready()) === 200, 120_000);
      await R.signIn();
      const scene = state.scenes[(i * 97) % state.scenes.length];
      if (!scene) throw new Error("no scene");
      structure.push(
        await timed(
          async () => (await api.call(`/api/v1/novels/${state.novelId}/structure`)).status,
        ),
      );
      const { context, page } = await newSignedInPage();
      nav.push(await openWriting(scene.id, page, scene.title));
      await context.close();
    }
    record("cold", { navigationMs: stat(nav), structureMs: stat(structure) });
  });

  step("4. warm: API reads, search and save acknowledgement", async () => {
    await R.signIn();
    const sampler = memorySampler();
    const sceneAt = (i: number) =>
      state.scenes[Math.abs(i * 37) % state.scenes.length] ?? state.scenes[0];
    const read = async (url: string) =>
      timed(async () => {
        const r = await api.call(url);
        await r.arrayBuffer();
        return r.status;
      });
    const results: Record<string, Stat> = {};
    results.structure = await repeat(50, 5, () =>
      read(`/api/v1/novels/${state.novelId}/structure`),
    );
    results.sceneContent = await repeat(50, 5, (i) =>
      read(`/api/v1/scenes/${sceneAt(i)?.id ?? ""}/content`),
    );
    results.codexList = await repeat(30, 3, () => read(`/api/v1/novels/${state.novelId}/codex`));
    results.snippetList = await repeat(30, 3, () =>
      read(`/api/v1/novels/${state.novelId}/snippets`),
    );
    // World → Graph data: 1,000 entries with the pairs that appear in the same scenes (P17-05).
    results.graph = await repeat(30, 3, () => read(`/api/v1/novels/${state.novelId}/graph`));
    const graph = await api.json<{ nodes: unknown[]; together: { scenes: number }[] }>(
      `/api/v1/novels/${state.novelId}/graph`,
    );
    record("graphData", {
      nodes: graph.body.nodes.length,
      togetherPairs: graph.body.together.length,
      mostSharedScenes: graph.body.together[0]?.scenes ?? 0,
    });
    // A fast answer must still have found the pairs (the text names three entries a paragraph).
    expect(graph.body.together.length).toBeGreaterThan(0);
    const q = (text: string) =>
      `/api/v1/search?scope=novel&novelId=${state.novelId}&q=${encodeURIComponent(text)}`;
    results.searchName = await repeat(25, 3, (i) =>
      read(q(CODEX[Math.abs(i * 13) % CODEX.length] ?? "Arad")),
    );
    results.searchCommonWord = await repeat(25, 3, () => read(q("harbour")));
    results.searchPhrase = await repeat(25, 3, () => read(q("the lamp")));
    results.searchRareMarker = await repeat(25, 3, (i) =>
      read(q(`Ledgermark${String((Math.abs(i * 7) % 300) + 1).padStart(4, "0")}`)),
    );
    results.searchNoHit = await repeat(25, 3, () => read(q("zzqxv")));
    // The searches above find what they should (a fast empty answer would prove nothing).
    const hits = async (text: string) => {
      const r = await api.json<{ scenes: unknown[]; entries: unknown[]; snippets: unknown[] }>(
        q(text),
      );
      expect(r.status).toBe(200);
      return {
        scenes: r.body.scenes.length,
        entries: r.body.entries.length,
        snippets: r.body.snippets.length,
      };
    };
    const found = {
      name: await hits(CODEX[13] ?? "Arad"),
      commonWord: await hits("harbour"),
      rareMarker: await hits("Ledgermark0150"),
      noHit: await hits("zzqxv"),
    };
    record("searchHits", found);
    expect(found.name.entries).toBeGreaterThan(0);
    expect(found.commonWord.scenes).toBeGreaterThan(0);
    expect(found.rareMarker.scenes).toBe(1);
    expect(found.noHit).toEqual({ scenes: 0, entries: 0, snippets: 0 });
    // Save acknowledgement: the server's answer to a 500-word scene save.
    const save = async (i: number) => {
      const scene = sceneAt(i + 1000);
      if (!scene) throw new Error("no scene");
      const start = performance.now();
      const r = await api.json<{ version: number }>(`/api/v1/scenes/${scene.id}/content`, "PUT", {
        expectedVersion: scene.version,
        clientId: "benchmark-save-1",
        schemaVersion: 1,
        doc: sceneDoc(scene.n, ` Edit ${String(i)}.`),
      });
      const ms = performance.now() - start;
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      scene.version = r.body.version;
      return ms;
    };
    results.save = await repeat(60, 5, save);
    // The same while four readers keep asking for outlines and searches.
    let loading = true;
    const readers = Array.from({ length: 4 }, async (_, k) => {
      let n = 0;
      while (loading) {
        await (
          n % 2 === 0
            ? api.call(`/api/v1/novels/${state.novelId}/structure`)
            : api.call(q(CODEX[(n * 17 + k) % CODEX.length] ?? "Arad"))
        ).then((r) => r.arrayBuffer());
        n += 1;
      }
    });
    results.saveUnderLoad = await repeat(30, 0, (i) => save(i + 500));
    loading = false;
    await Promise.all(readers);
    record("warmApiMs", results);
    record("memoryPeakUnderApiLoadMiB", await sampler.stop());
  });

  step("5. warm browser: navigation, page size, keystrokes and typing to Saved", async () => {
    const sampler = memorySampler();
    const { context, page } = await newSignedInPage();
    const first = state.scenes[0];
    if (!first) throw new Error("no scene");
    await openWriting(first.id, page, first.title);
    const nav: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const scene = state.scenes[(i * 53 + 11) % state.scenes.length];
      if (!scene) throw new Error("no scene");
      nav.push(await openWriting(scene.id, page, scene.title));
    }
    // Page size on a scene in the middle, and whether other scenes' text is in the page.
    const middle = state.scenes[150];
    if (!middle) throw new Error("no scene");
    await openWriting(middle.id, page, middle.title);
    const dom = await page.evaluate(
      (markers: string[]) => {
        const text = document.body.innerText;
        return {
          nodes: document.getElementsByTagName("*").length,
          editors: document.querySelectorAll("[contenteditable=true]").length,
          otherScenesInPage: markers.filter((m) => text.includes(m)).length,
          jsHeapMiB: Math.round(
            ((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
              ?.usedJSHeapSize ?? 0) /
              1024 ** 2,
          ),
        };
      },
      state.scenes
        .filter((s) => s.id !== middle.id)
        .map((s) => `Ledgermark${String(s.n).padStart(4, "0")}`),
    );
    // Keystroke to next frame while typing in the editor.
    const editor = page.getByRole("textbox", { name: `Text of ${middle.title}`, exact: true });
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.evaluate(() => {
      const w = window as unknown as { __lat: number[] };
      w.__lat = [];
      document.addEventListener(
        "keydown",
        (event) => {
          const t0 = event.timeStamp;
          requestAnimationFrame(() => {
            setTimeout(() => w.__lat.push(performance.now() - t0), 0);
          });
        },
        { capture: true },
      );
    });
    await page.keyboard.type(" the keeper wrote one more line in the ledger before dawn", {
      delay: 30,
    });
    await page.waitForTimeout(500);
    const keystrokes = stat(
      await page.evaluate(() => (window as unknown as { __lat: number[] }).__lat),
    );
    // Typing to "Saved" (includes the autosave pause).
    // In the page (a function: the production CSP rightly forbids evaluating strings): is a
    // status line showing "Saved"? ("Unsaved" has a lower-case s.)
    const showsSaved = (want: boolean) =>
      [...document.querySelectorAll("[role=status]")].some((e) =>
        e.textContent.includes("Saved"),
      ) === want;
    const typed: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      await page.waitForFunction(showsSaved, true, { timeout: 30_000 });
      const start = performance.now();
      await page.keyboard.type(` word${String(i)}`);
      // "Saved" goes away while there are unsaved changes, then comes back with the answer.
      await page.waitForFunction(showsSaved, false, { timeout: 5000 });
      await page.waitForFunction(showsSaved, true, { timeout: 30_000 });
      typed.push(performance.now() - start);
    }
    // World → Graph with every entry and as many links as it ever draws.
    await page.goto(`${R.base}/novels/${state.novelId}/world/graph`);
    await page.getByLabel("Include entries without links").check();
    const minimum = page.getByRole("slider", { name: "Minimum shared scenes" });
    await minimum.press("Home");
    await page.locator('[data-together="2000"]').waitFor();
    record("graphMotion", await measureGraphMotion(page));
    await context.close();
    record("warmBrowser", {
      navigationMs: stat(nav),
      page: dom,
      keystrokeToFrameMs: keystrokes,
      typingToSavedMs: stat(typed),
    });
    record("memoryPeakUnderBrowserMiB", await sampler.stop());
    record("memoryIdleAfterRunMiB", await memory());
  });

  step("5b. the whole novel as an e-book and as PDFs (P18-07)", async () => {
    await R.signIn();
    // One more scene with a section kept out of exports: its words must be in none of them.
    const secret = "Hiddenledger";
    const last = state.scenes.at(-1);
    if (!last) throw new Error("no scene");
    const now = await api.json<{ version: number; doc: { content: unknown[] } }>(
      `/api/v1/scenes/${last.id}/content`,
    );
    const put = await api.json(`/api/v1/scenes/${last.id}/content`, "PUT", {
      expectedVersion: now.body.version,
      clientId: "benchmark-exports",
      schemaVersion: 1,
      doc: {
        type: "doc",
        content: [
          ...now.body.doc.content,
          {
            type: "manuscriptSection",
            attrs: { export: false },
            content: [{ type: "paragraph", content: [{ type: "text", text: secret }] }],
          },
        ],
      },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const expected = state.scenes.map((s) => `Ledgermark${String(s.n).padStart(4, "0")}`);
    const complete = (what: string, text: string) => {
      expect(text.match(/Ledgermark\d{4}/g), `${what}: every scene once, in order`).toEqual(
        expected,
      );
      expect(text, what).not.toContain(secret);
    };
    const sampler = memorySampler();
    // While a file is made, the app keeps answering.
    const during: number[] = [];
    const control = { running: true };
    const reader = (async () => {
      while (control.running) {
        during.push(
          await timed(
            async () => (await api.call(`/api/v1/novels/${state.novelId}/structure`)).status,
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();
    const results: Record<string, unknown> = {};
    let start = performance.now();
    const epub = await api.bytes(`/api/v1/novels/${state.novelId}/export?format=epub`);
    results.epub = {
      ms: Math.round(performance.now() - start),
      kiB: Math.round(epub.bytes.length / 1024),
    };
    expect(epub.status).toBe(200);
    const pdfs: [string, Buffer][] = [];
    for (const [layout, paper] of [
      ["book", "a5"],
      ["manuscript", "a4"],
    ] as const) {
      start = performance.now();
      const asked = await api.json<{ id: string }>(`/api/v1/novels/${state.novelId}/pdf`, "POST", {
        scope: "novel",
        beats: false,
        excluded: false,
        acts: true,
        subtitles: true,
        summaries: false,
        layout,
        paper,
      });
      expect(asked.status, JSON.stringify(asked.body)).toBeLessThan(300);
      const at = `/api/v1/novels/${state.novelId}/pdf/${asked.body.id}`;
      let made = { state: "queued", pages: 0 };
      while (made.state !== "ready") {
        if (made.state === "failed" || performance.now() - start > 120_000)
          throw new Error(`the ${layout} PDF: ${made.state}`);
        await new Promise((resolve) => setTimeout(resolve, 200));
        made = (await api.json<typeof made>(at)).body;
      }
      const file = await api.bytes(`${at}/file`);
      results[`pdf-${layout}-${paper}`] = {
        ms: Math.round(performance.now() - start),
        kiB: Math.round(file.bytes.length / 1024),
        pages: made.pages,
      };
      pdfs.push([layout, file.bytes]);
    }
    control.running = false;
    await reader;
    results.readsWhileExportingMs = stat(during);
    results.memoryPeakMiB = await sampler.stop();
    record("exports", results);

    const book = checkEpub(epub.bytes);
    expect(book.problems).toEqual([]);
    complete("EPUB", book.pages.map((p) => p.xml).join("\n"));
    for (const [layout, bytes] of pdfs)
      complete(`PDF ${layout}`, (await readPdf(bytes)).pages.map((p) => p.text).join("\n"));
  });

  step(
    "5c. search by meaning with every text indexed, and a check of the whole novel",
    async () => {
      await new Promise<void>((resolve) => stub.listen(STUB_PORT, "127.0.0.1", resolve));
      const endpoint = `http://host.docker.internal:${String(STUB_PORT)}`;
      writeFileSync(
        R.settings,
        setEnvValue(readFileSync(R.settings, "utf8"), "AI_LOCAL_ENDPOINTS", endpoint),
      );
      await R.docker([...R.compose(), "up", "-d", "--no-deps", "--wait", "app"]);
      await R.signIn();
      const connection = await api.json<{ id: string }>("/api/v1/ai/connections", "POST", {
        name: "Benchmark",
        type: "ollama",
        baseUrl: endpoint,
      });
      expect(connection.status, JSON.stringify(connection.body)).toBe(201);
      const found = await api.json<{ models: { id: string; modelId: string }[] }>(
        `/api/v1/ai/connections/${connection.body.id}/models`,
        "POST",
      );
      const model = (name: string) => found.body.models.find((m) => m.modelId.startsWith(name))?.id;
      const meaning = `/api/v1/novels/${state.novelId}/meaning`;
      const on = await api.json(meaning, "PUT", { on: true, modelId: model("bench-embed") });
      expect(on.status, JSON.stringify(on.body)).toBe(200);

      // The app's own pace, resting between texts, for a minute; and reading meanwhile.
      const indexed = async () => Number(await R.psql(`SELECT count(*) FROM "PassageIndex"`));
      await waitFor("the first text", async () => (await indexed()) > 0, 120_000);
      const from = { count: await indexed(), at: performance.now() };
      const reads: number[] = [];
      while (performance.now() - from.at < 60_000) {
        reads.push(
          await timed(
            async () => (await api.call(`/api/v1/novels/${state.novelId}/structure`)).status,
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const textsPerMinute = Math.round(
        ((await indexed()) - from.count) / ((performance.now() - from.at) / 60_000),
      );
      expect(textsPerMinute).toBeGreaterThan(0);

      // The rest would take the better part of an hour, so it is written the way the app does.
      const paused = await api.json(meaning, "POST", { action: "pause" });
      expect(paused.status, JSON.stringify(paused.body)).toBe(200);
      const sources = (
        await R.psql(`
        SELECT json_build_object('column', 'sceneId', 'id', s.id, 'title', '',
          'stamp', s.version || ':' || c.version, 'doc', c.doc)
          FROM "Scene" s JOIN "SceneContent" c ON c."sceneId" = s.id
        UNION ALL SELECT json_build_object('column', 'entryId', 'id', id, 'title', name,
          'stamp', version::text, 'doc', description) FROM "CodexEntry"
        UNION ALL SELECT json_build_object('column', 'snippetId', 'id', id, 'title', title,
          'stamp', version || ':' || "bodyVersion", 'doc', doc) FROM "Snippet"`)
      )
        .split(/\r?\n/)
        .map(
          (line) =>
            JSON.parse(line) as {
              column: string;
              id: string;
              title: string;
              stamp: string;
              doc: unknown;
            },
        );
      const workspace = await R.psql(`SELECT "workspaceId" FROM "MeaningIndex"`);
      const statements = sources.map(({ column, id, title, stamp, doc }) => {
        const texts = passagesOf(aiParagraphs(doc)).map((passage) => passage.text);
        const vectors = packVectors(
          texts.map((text) => vectorOf(title ? `${title}\n${text}` : text)),
          texts.length,
        );
        const hashes = texts.map((text) => `'${passageHash(title, text)}'`).join(",");
        const bytes = Buffer.from(joinVectors(vectors)).toString("hex");
        return `INSERT INTO "PassageIndex" ("id", "workspaceId", "${column}", "stamp", "hashes", "vectors", "updatedAt")
        VALUES (gen_random_uuid(), '${workspace}', '${id}', '${stamp}', ARRAY[${hashes}]::text[], '\\x${bytes}', now())
        ON CONFLICT DO NOTHING;`;
      });
      R.load(statements.join("\n"));
      // The app agrees that nothing is missing or out of date.
      const goOn = await api.json(meaning, "POST", { action: "continue" });
      expect(goOn.status, JSON.stringify(goOn.body)).toBe(200);
      await waitFor(
        "the index to be ready",
        async () => (await api.json<{ state: string }>(meaning)).body.state === "ready",
        120_000,
      );

      const scenes = sources.filter((s) => s.column === "sceneId");
      const sampler = memorySampler();
      const ask = async (i: number) => {
        const scene = scenes[Math.abs(i * 37) % scenes.length];
        const q = (passagesOf(aiParagraphs(scene?.doc))[0]?.text ?? "").slice(0, 200);
        const start = performance.now();
        const r = await api.json<{ hits: { id: string }[] }>("/api/v1/search/meaning", "POST", {
          q,
          scope: "novel",
          novelId: state.novelId,
        });
        const ms = performance.now() - start;
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect(r.body.hits.length).toBeGreaterThan(0);
        return ms;
      };
      const search = await repeat(30, 3, ask);
      const previews: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        const start = performance.now();
        const r = await api.json<{ scenes: unknown[] }>(
          `/api/v1/novels/${state.novelId}/story-checks/preview`,
          "POST",
          { check: { modelId: model("bench-chat") } },
        );
        previews.push(performance.now() - start);
        expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(200);
        expect(r.body.scenes).toHaveLength(SIZE.scenes);
      }
      record("meaning", {
        texts: sources.length,
        passages: Number(await R.psql(`SELECT sum(cardinality(hashes)) FROM "PassageIndex"`)),
        dimensions: DIMENSIONS,
        tableMiB: Math.round(
          Number(await R.psql(`SELECT pg_total_relation_size('"PassageIndex"')`)) / 1024 ** 2,
        ),
        textsPerMinute,
        readsWhileIndexingMs: stat(reads),
        searchMs: search,
        checkPreviewWholeNovelMs: stat(previews),
        memoryPeakMiB: await sampler.stop(),
      });
    },
  );

  step("6. targets from the master plan", () => {
    const warm = state.results.warmBrowser as { navigationMs: Stat };
    const apiMs = state.results.warmApiMs as Record<string, Stat>;
    const searchP95 = Math.max(
      ...Object.entries(apiMs)
        .filter(([k]) => k.startsWith("search"))
        .map(([, v]) => v.p95),
    );
    const checks = {
      navigationWarmP95: { measured: warm.navigationMs.p95, target: TARGETS.navigationWarmP95 },
      saveP95: {
        measured: Math.max(apiMs.save?.p95 ?? Infinity, apiMs.saveUnderLoad?.p95 ?? Infinity),
        target: TARGETS.saveP95,
      },
      searchP95: { measured: searchP95, target: TARGETS.searchP95 },
      graphP95: { measured: apiMs.graph?.p95 ?? Infinity, target: TARGETS.graphP95 },
      meaningP95: {
        measured: (state.results.meaning as { searchMs: Stat }).searchMs.p95,
        target: TARGETS.meaningP95,
      },
    };
    record("targets", checks);
    for (const [name, c] of Object.entries(checks)) expect(c.measured, name).toBeLessThan(c.target);
    const motion = state.results.graphMotion as MotionResult;
    expect(motion.entries, "entries in the moving graph").toBeGreaterThanOrEqual(SIZE.codex);
    expect(motion.settleFps, "frames a second while settling").toBeGreaterThanOrEqual(
      GRAPH_MOTION.fps,
    );
    expect(motion.dragFps, "frames a second while dragging").toBeGreaterThanOrEqual(
      GRAPH_MOTION.fps,
    );
    expect(motion.settleMs, "time to rest").toBeLessThan(GRAPH_MOTION.settleMs);
    console.warn(`  results: ${out}`);
    return Promise.resolve();
  });
});
