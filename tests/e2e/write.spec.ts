import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page, type Request } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 4 gate (MP§11): write a 10k-word sample across scenes, format it and reorder;
// reopen without loss; a browser killed or a server unreachable during a pending save
// recovers; two tabs are protected from overwriting each other; export leaves non-prose
// out by default; the editor needs no AI; long chapters navigate; custom nodes persist.
// Synthetic text only. Titles carry the project's name (projects share one owner).

// These tests sign in often: their own addresses keep them clear of the per-address limit.
test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.34.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

interface Created {
  id: string;
  version: number;
}
interface Content {
  version: number;
  wordCount: number;
  doc: { content?: unknown[] } | null;
}

async function api<T = Created>(
  page: Page,
  method: string,
  url: string,
  body?: unknown,
): Promise<T> {
  const response = await page.request.fetch(`${E2E_ORIGIN}/api/v1${url}`, {
    method,
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  expect(response.ok(), `${method} ${url}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

/** The i-th element, or a clear failure. */
function at<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new Error(`no element ${String(index)}`);
  return value;
}

const content = (page: Page, sceneId: string) =>
  api<Content>(page, "GET", `/scenes/${sceneId}/content`);

/** Waits until the server holds text containing `needle` for the scene. */
async function serverHas(page: Page, sceneId: string, needle: string, timeout = 15_000) {
  await expect
    .poll(async () => JSON.stringify((await content(page, sceneId)).doc ?? {}), { timeout })
    .toContain(needle);
}

const WORDS = "the tide turned slowly while Mira counted ships along the grey harbour wall".split(
  " ",
);
function prose(words: number, seed: number): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(WORDS[(i + seed) % WORDS.length] ?? "word");
  // Sentences of 14 words, paragraphs of 7 sentences.
  const sentences: string[] = [];
  for (let i = 0; i < out.length; i += 14) sentences.push(`${out.slice(i, i + 14).join(" ")}.`);
  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += 7)
    paragraphs.push(sentences.slice(i, i + 7).join(" "));
  return paragraphs.join("\n");
}

async function novelWithScenes(page: Page, title: string, chapters: number[]) {
  const novel = await api(page, "POST", "/novels", { title });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const scenes: { id: string; title: string; chapterId: string }[] = [];
  let n = 0;
  for (const [c, count] of chapters.entries()) {
    const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, {
      title: `Chapter ${String(c + 1)}`,
    });
    for (let s = 0; s < count; s++) {
      n++;
      const sceneTitle = `S${String(n).padStart(2, "0")}`;
      const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, {
        title: sceneTitle,
      });
      scenes.push({ id: scene.id, title: sceneTitle, chapterId: chapter.id });
    }
  }
  return { novelId: novel.id, actId: act.id, scenes };
}

const editorOf = (page: Page, sceneTitle: string) =>
  page.getByRole("textbox", { name: `Text of ${sceneTitle}`, exact: true });

async function typeInto(page: Page, sceneTitle: string, text: string) {
  // Scenes far down are mounted when scrolled near, as for a reader.
  await page.getByRole("article", { name: sceneTitle, exact: true }).scrollIntoViewIfNeeded();
  const editor = editorOf(page, sceneTitle);
  await editor.scrollIntoViewIfNeeded();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  for (const [i, line] of text.split("\n").entries()) {
    if (i > 0) await page.keyboard.press("Enter");
    await page.keyboard.insertText(line);
  }
}

async function setScope(page: Page, scope: "Scene" | "Chapter" | "Act" | "Whole novel") {
  await page
    .getByRole("toolbar", { name: "Write tools" })
    .getByLabel("Show", { exact: true })
    .selectOption({ label: scope });
}

test("manuscript editor gate", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const errors = collectConsoleErrors(page);
  const outside: string[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    if (
      !["localhost", "127.0.0.1"].includes(url.hostname) &&
      !url.protocol.startsWith("data") &&
      !url.protocol.startsWith("blob")
    ) {
      outside.push(request.url());
    }
  });
  const tag = testInfo.project.name;
  const wide = (page.viewportSize()?.width ?? 0) >= 768;

  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const { novelId, scenes } = await novelWithScenes(page, `Write ${tag}`, [5, 5]);
  await page.goto(`/novels/${novelId}/write`);
  await setScope(page, "Whole novel");
  await expect(page.getByRole("heading", { name: "Chapter 1", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // ---- A 10,000-word sample across ten scenes, written through the editor.
  for (const [i, scene] of scenes.entries()) {
    await typeInto(page, scene.title, prose(1000, i));
  }
  for (const scene of scenes) await serverHas(page, scene.id, "harbour");
  const counts = await Promise.all(
    scenes.map(async (scene) => (await content(page, scene.id)).wordCount),
  );
  expect(counts.reduce((a, b) => a + b, 0)).toBe(10_000);

  // ---- Formatting: bold from the keyboard, a heading and a beat and a section from "/".
  const first = editorOf(page, "S01");
  await first.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(first.locator("strong").first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/head");
  await expect(page.getByRole("listbox", { name: "Insert block" })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Low water");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/beat");
  await page.keyboard.press("Enter");
  const beat = first.locator("[data-scene-beat]");
  await expect(beat).toBeVisible();
  await beat.getByLabel("Beat instruction").fill(`Mira finds the letter ${tag}`);
  // A section around a new paragraph, excluded from export.
  await first.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/section");
  await page.keyboard.press("Enter");
  const section = first.locator("section[data-manuscript-section]");
  await expect(section).toBeVisible();
  await page.keyboard.insertText(`An alternative ending ${tag}`);
  await section.getByLabel("Section title").fill("Alt ending");
  await section.getByLabel("Section colour").selectOption({ label: "Plum" });
  await section.getByLabel("Export").uncheck();
  await expect(section.getByTestId("section-words")).toHaveText("4 words");
  // Move the section above the beat, and check the order on screen.
  // (An empty paragraph sits between them, so two steps up.)
  await section.getByRole("button", { name: "Move section up" }).click();
  await section.getByRole("button", { name: "Move section up" }).click();
  const order = await first.evaluate((root) =>
    [...root.querySelectorAll("[data-scene-beat], section[data-manuscript-section]")].map((node) =>
      node.hasAttribute("data-scene-beat") ? "beat" : "section",
    ),
  );
  expect(order).toEqual(["section", "beat"]);
  await page.keyboard.press("ControlOrMeta+s");
  await serverHas(page, at(scenes, 0).id, "Alt ending");
  await serverHas(page, at(scenes, 0).id, `Mira finds the letter ${tag}`);
  await expectAccessible(page);

  // ---- Pasting from elsewhere keeps text and basic formatting, never scripts or styles.
  const s04 = editorOf(page, "S04");
  await page.getByRole("article", { name: "S04", exact: true }).scrollIntoViewIfNeeded();
  await s04.click();
  await page.keyboard.press("ControlOrMeta+End");
  await s04.evaluate((element, html) => {
    const data = new DataTransfer();
    data.setData("text/html", html);
    data.setData("text/plain", "Pasted (plain fallback)");
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, '<p>Pasted <b>boldly</b> <a href="javascript:alert(1)">bad link</a> <a href="https://example.test/ok">good link</a></p><script>window.__pwned = 1</script><img src="x" onerror="window.__pwned = 2"><p style="color:red" onclick="window.__pwned = 3">styled words</p><pre><code>codeSample()</code></pre>');
  await serverHas(page, at(scenes, 3).id, "styled words");
  const pasted = JSON.stringify((await content(page, at(scenes, 3).id)).doc);
  expect(pasted).toContain("https://example.test/ok");
  expect(pasted).toContain('"bold"');
  for (const banned of [
    "javascript:",
    "<script",
    "onerror",
    "onclick",
    "color:red",
    "codeBlock",
    "image",
  ]) {
    expect(pasted).not.toContain(banned);
  }
  expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();

  // ---- Reorder: move S05 to the start of chapter 2 (in Plan's API); the prose follows it.
  const s05 = at(scenes, 4);
  const structure = await api<{
    acts: { chapters: { id: string; scenes: { id: string; version: number }[] }[] }[];
  }>(page, "GET", `/novels/${novelId}/structure`);
  const version =
    at(at(structure.acts, 0).chapters, 0).scenes.find((s) => s.id === s05.id)?.version ?? 0;
  await api(page, "POST", `/scenes/${s05.id}/move`, {
    expectedVersion: version,
    parentId: at(scenes, 5).chapterId,
    afterId: null,
  });

  // ---- Reopen without loss.
  const before = await Promise.all(scenes.map((scene) => content(page, scene.id)));
  await page.reload();
  await setScope(page, "Whole novel");
  const chapter2 = page.getByRole("region", { name: "Chapter 2", exact: true });
  await expect(chapter2.getByRole("article").first()).toHaveAttribute("aria-label", "S05");
  await expect(editorOf(page, "S01").locator("strong").first()).toBeVisible();
  await expect(editorOf(page, "S01").getByLabel("Beat instruction")).toHaveValue(
    `Mira finds the letter ${tag}`,
  );
  await expect(editorOf(page, "S01").getByLabel("Section title")).toHaveValue("Alt ending");
  const savedSection = editorOf(page, "S01").locator("section[data-manuscript-section]");
  await expect(savedSection.getByLabel("Export")).not.toBeChecked();
  await expect(savedSection.getByLabel("Section colour")).toHaveValue("plum");
  const after = await Promise.all(scenes.map((scene) => content(page, scene.id)));
  expect(after.map((c) => [c.version, c.wordCount])).toEqual(
    before.map((c) => [c.version, c.wordCount]),
  );
  expect(JSON.stringify(after.map((c) => c.doc))).toBe(JSON.stringify(before.map((c) => c.doc)));

  // ---- Display settings persist (saved preferences), focus mode, page settings.
  const column = page.locator("[data-write-column]");
  await page.getByRole("button", { name: "Display settings" }).click();
  const display = page.getByRole("dialog", { name: "Display settings" });
  await display.getByLabel("Paragraphs").selectOption("indented");
  await display.getByLabel("Alignment").selectOption("justify");
  await display.getByLabel("Scene divider").selectOption("line");
  await display.getByRole("button", { name: "Larger text" }).click();
  await page.keyboard.press("Escape");
  await expect(column).toHaveAttribute("data-paragraphs", "indented");
  await expect(page.locator('[data-scene-divider="line"]').first()).toBeAttached();
  await expect
    .poll(
      async () =>
        (await api<{ layout: { write: { divider: string } } }>(page, "GET", "/me/preferences"))
          .layout.write.divider,
    )
    .toBe("line");
  await page.reload();
  await expect(page.locator("[data-write-column]")).toHaveAttribute("data-paragraphs", "indented");
  await expect(page.locator("[data-write-column]")).toHaveCSS("text-align", "justify");
  // Back to the defaults (the account is shared by every test project).
  await page.getByRole("button", { name: "Display settings" }).click();
  await display.getByLabel("Paragraphs").selectOption("small");
  await display.getByLabel("Alignment").selectOption("left");
  await display.getByLabel("Scene divider").selectOption("asterism");
  await display.getByRole("button", { name: "Smaller text" }).click();
  await page.keyboard.press("Escape");
  await setScope(page, "Whole novel");

  await page.getByRole("button", { name: "Focus mode" }).click();
  await expect(page.getByRole("button", { name: "Leave focus mode" }).first()).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Manuscript contents" })).toBeHidden();
  await editorOf(page, "S01").click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Focus mode" })).toBeVisible();

  if ((page.viewportSize()?.width ?? 0) >= 1280) {
    const details = page.getByRole("complementary", { name: "Scene details" });
    await details.getByText("Page and reading-speed settings").click();
    await details.getByLabel("Words per page").fill("300");
    await details.getByLabel("Words per page").blur();
    await expect(details.getByText("Pages (300 words each)")).toBeVisible();
    await details.getByLabel("Words per page").fill("250");
    await details.getByLabel("Words per page").blur();
    await expect(details.getByText("Pages (250 words each)")).toBeVisible();
  }

  // ---- Export leaves beats and excluded sections out unless asked.
  if (wide) {
    await page.getByRole("button", { name: "Export" }).click();
    const dialog = page.getByRole("dialog", { name: "Export" });
    // Word is the default format (IO-002); this check reads the Markdown.
    await expect(dialog.getByLabel("Format")).toBeEnabled();
    await dialog.getByLabel("Format").selectOption("markdown");
    let download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Download", exact: true }).click();
    let file = await (await download).path();
    const { readFileSync } = await import("node:fs");
    let text = readFileSync(file, "utf8");
    expect(text).toContain(`# Write ${tag}`);
    expect(text).toContain("## Low water");
    expect(text).not.toContain("Mira finds the letter");
    expect(text).not.toContain("alternative ending");
    await page.getByRole("button", { name: "Export" }).click();
    await expect(dialog.getByLabel("Format")).toBeEnabled();
    await dialog.getByLabel("Scene beats").check();
    await dialog.getByLabel("Sections set not to export").check();
    await dialog.getByLabel("Format").selectOption("text");
    download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Download", exact: true }).click();
    file = await (await download).path();
    text = readFileSync(file, "utf8");
    expect(text).toContain(`[Beat: Mira finds the letter ${tag}]`);
    expect(text).toContain(`An alternative ending ${tag}`);
    // An e-book of the same novel (P18-05).
    await page.getByRole("button", { name: "Export" }).click();
    await expect(dialog.getByLabel("Format")).toBeEnabled();
    await dialog.getByLabel("Format").selectOption("epub");
    await expect(dialog.getByLabel("Act titles")).toBeChecked();
    download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Download", exact: true }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toMatch(/\.epub$/);
    expect(
      readFileSync(await saved.path())
        .subarray(30, 58)
        .toString("latin1"),
    ).toBe("mimetypeapplication/epub+zip");
    // A PDF is made in the background, then saved (P18-06).
    await page.getByRole("button", { name: "Export" }).click();
    await expect(dialog.getByLabel("Format")).toBeEnabled();
    await dialog.getByLabel("Format").selectOption("pdf");
    await expect(dialog.getByLabel("Page size")).toHaveValue("a4");
    await dialog.getByLabel("Layout").selectOption({ label: "Book" });
    await expect(dialog.getByLabel("Page size")).toHaveValue("a5");
    await dialog.getByLabel("Page size").selectOption({ label: "6 × 9 in" });
    await expectAccessible(page);
    download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Make PDF" }).click();
    const made = await download;
    expect(made.suggestedFilename()).toMatch(/\.pdf$/);
    const bytes = readFileSync(await made.path());
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    await expect(dialog.getByRole("status")).toContainText(/Your PDF is ready: \d+ pages/);
    await expectAccessible(page);
    await page.screenshot({ path: testInfo.outputPath("export-pdf.png") });
    download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Download again" }).click();
    expect(readFileSync(await (await download).path()).equals(bytes)).toBe(true);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }

  // ---- Server unreachable during a pending save: kept on the device, then saved.
  await page.route("**/api/v1/scenes/*/content", (route) =>
    route.request().method() === "PUT" ? route.abort("connectionrefused") : route.fallback(),
  );
  await typeInto(page, "S02", ` Written while the server was down ${tag}.`);
  await expect(page.getByText("Offline — kept on this device, will retry")).toBeVisible({
    timeout: 10_000,
  });
  await page.unroute("**/api/v1/scenes/*/content");
  await serverHas(page, at(scenes, 1).id, `Written while the server was down ${tag}`, 20_000);

  // ---- Same browser, second tab: a save in one tab refreshes the other (no edits there).
  const tab2 = await page.context().newPage();
  await tab2.goto(`/novels/${novelId}/write?scene=${at(scenes, 2).id}`);
  await setScope(tab2, "Scene");
  await expect(editorOf(tab2, "S03")).toBeVisible();
  await setScope(page, "Scene");
  await page.goto(`/novels/${novelId}/write?scene=${at(scenes, 2).id}`);
  await typeInto(page, "S03", ` Seen in the other tab ${tag}.`);
  await serverHas(page, at(scenes, 2).id, `Seen in the other tab ${tag}`);
  await expect(editorOf(tab2, "S03")).toContainText(`Seen in the other tab ${tag}`, {
    timeout: 10_000,
  });
  await tab2.close();

  // ---- AI absence: nothing here needs a model; no request left this app.
  expect(outside).toEqual([]);
  // The only expected error is the refused request from the "server down" step above.
  expect(errors.filter((error) => !error.includes("net::ERR_CONNECTION_REFUSED"))).toEqual([]);
});

test("two independent tabs cannot overwrite each other", async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const { novelId, scenes } = await novelWithScenes(page, `Conflict ${tag}`, [1]);
  const scene = at(scenes, 0);
  await api(page, "PUT", `/scenes/${scene.id}/content`, {
    expectedVersion: 0,
    clientId: "seed-client-01",
    schemaVersion: 1,
    doc: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Shared start." }] }],
    },
  });

  // A second, separate browser session (no shared storage or channel): "another device".
  const other = await browser.newContext({
    ...(testInfo.project.use.viewport ? { viewport: testInfo.project.use.viewport } : {}),
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders ?? {},
  });
  const pageB = await other.newPage();
  await signInThroughForm(pageB);
  await expect(pageB.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  for (const p of [page, pageB]) {
    await p.goto(`/novels/${novelId}/write?scene=${scene.id}`);
    await expect(editorOf(p, "S01")).toContainText("Shared start.");
  }
  await typeInto(page, "S01", " Tab A's line.");
  await serverHas(page, scene.id, "Tab A's line.");
  await typeInto(pageB, "S01", " Tab B's line.");
  const banner = pageB
    .getByRole("alert")
    .filter({ hasText: "This scene was changed somewhere else." });
  await expect(banner).toBeVisible({ timeout: 10_000 });
  // Compare the two versions before choosing.
  await banner.getByRole("button", { name: "Compare" }).click();
  const compare = pageB.getByRole("dialog", { name: "Compare versions of “S01”" });
  await expect(compare.locator("ins")).toContainText("Tab B's line.");
  await expect(compare.locator("del")).toContainText("Tab A's line.");
  await pageB.keyboard.press("Escape");
  await expect(compare).toBeHidden();
  // Nothing was overwritten.
  expect(JSON.stringify((await content(page, scene.id)).doc)).not.toContain("Tab B's line.");

  // B keeps its version; A's is kept in history.
  await banner.getByRole("button", { name: "Keep my version" }).click();
  await serverHas(page, scene.id, "Tab B's line.");
  const history = await api<{ label: string }[]>(page, "GET", `/scenes/${scene.id}/revisions`);
  expect(history.map((r) => r.label)).toContain("Replaced by a version from another tab");

  // A is now stale: its next edit conflicts, and it can take the saved version.
  await typeInto(page, "S01", " A again.");
  const bannerA = page.getByRole("alert").filter({ hasText: "changed somewhere else" });
  await expect(bannerA).toBeVisible({ timeout: 10_000 });
  await bannerA.getByRole("button", { name: "Use the saved version" }).click();
  await page
    .getByRole("dialog", { name: "Use the saved version?" })
    .getByRole("button", { name: "Discard my changes" })
    .click();
  await expect(editorOf(page, "S01")).toContainText("Tab B's line.");
  await expect(editorOf(page, "S01")).not.toContainText("A again.");

  // History restores the earlier version (and keeps the current one first).
  await page.getByRole("button", { name: "Scene actions for S01" }).click();
  await page.getByRole("menuitem", { name: "History…" }).click();
  const dialog = page.getByRole("dialog", { name: "History of “S01”" });
  await dialog.getByRole("button", { name: /Replaced by a version from another tab/ }).click();
  await expect(dialog.getByLabel("Revision text")).toContainText("Tab A's line.");
  await dialog.getByRole("button", { name: "Compare with current" }).click();
  const differences = dialog.getByRole("list", { name: "Differences" });
  await expect(differences.locator("del")).toContainText("Tab A's line.");
  await expect(differences.locator("ins")).toContainText("Tab B's line.");
  await dialog.getByRole("button", { name: "Restore this version" }).click();
  await page
    .getByRole("dialog", { name: "Restore this version?" })
    .getByRole("button", { name: "Restore" })
    .click();
  await expect(editorOf(page, "S01")).toContainText("Tab A's line.");
  await expect(editorOf(page, "S01")).not.toContainText("Tab B's line.");
  await other.close();
});

test("a long chapter stays navigable", async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const { novelId, scenes } = await novelWithScenes(page, `Long ${tag}`, [40]);
  for (const [i, scene] of scenes.entries()) {
    await api(page, "PUT", `/scenes/${scene.id}/content`, {
      expectedVersion: 0,
      clientId: "seed-client-02",
      schemaVersion: 1,
      doc: {
        type: "doc",
        content: prose(400, i)
          .split("\n")
          .map((text) => ({
            type: "paragraph",
            content: [{ type: "text", text: `${scene.title}: ${text}` }],
          })),
      },
    });
  }
  await page.goto(`/novels/${novelId}/write?scene=${at(scenes, 0).id}`);
  await setScope(page, "Chapter");
  await expect(editorOf(page, "S01")).toContainText("S01:");
  // Editors far down the chapter are not mounted yet.
  const mounted = await page.locator("[data-scene-editor]").count();
  expect(mounted).toBeLessThan(40);

  // The scenes above the target arrive late, one after another, as on a busy computer: the
  // target must stay where the jump put it.
  for (const [i, wait] of [
    [35, 800],
    [34, 1600],
    [33, 3000],
  ] as const)
    await page.route(`**/scenes/${at(scenes, i).id}/content`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, wait));
      await route.fallback();
    });
  // Jump from the contents to scene 37 and type there.
  if ((page.viewportSize()?.width ?? 0) < 768)
    await page.getByRole("button", { name: "Contents" }).click();
  await page
    .getByRole("navigation", { name: /Manuscript contents/ })
    .getByRole("button", { name: /^S37/ })
    .click();
  await expect(editorOf(page, "S37")).toBeInViewport({ timeout: 10_000 });
  await expect(editorOf(page, "S37")).toBeFocused();
  await expect(page.locator("[data-scene-loading]")).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(500);
  // Its start, not just any part of it.
  const start = await page
    .locator(`#scene-${at(scenes, 36).id}`)
    .evaluate((scene) => scene.getBoundingClientRect().top);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(start).toBeLessThan(300);
  // Ctrl+Alt+Down goes to the next scene.
  await page.keyboard.press("ControlOrMeta+Alt+ArrowDown");
  await expect(editorOf(page, "S38")).toBeFocused();
  await page.keyboard.insertText(`Edited deep in the chapter ${tag}. `);
  await serverHas(page, at(scenes, 37).id, `Edited deep in the chapter ${tag}`);
  await expectNoHorizontalOverflow(page);
});

test("a browser killed during a pending save recovers its text", async ({
  playwright,
  browserName,
}, testInfo) => {
  test.skip(!testInfo.project.name.endsWith("1440"), "Runs once per browser engine.");
  test.setTimeout(150_000);
  const tag = testInfo.project.name;
  const profile = mkdtempSync(path.join(tmpdir(), "poiesis-e2e-"));
  const options = {
    baseURL: E2E_ORIGIN,
    ...(testInfo.project.use.viewport ? { viewport: testInfo.project.use.viewport } : {}),
    // A separate browser is a separate client for the server's per-IP sign-in limit.
    extraHTTPHeaders: { "x-forwarded-for": `198.18.9.${browserName === "webkit" ? "2" : "1"}` },
  };
  try {
    let context = await playwright[browserName].launchPersistentContext(profile, options);
    let page = context.pages()[0] ?? (await context.newPage());
    await signInThroughForm(page);
    await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
    const { novelId, scenes } = await novelWithScenes(page, `Crash ${tag}`, [2]);
    const unsent = at(scenes, 0);
    const unanswered = at(scenes, 1);

    // 1. Never sent: the server can't be reached when the browser dies.
    await page.goto(`/novels/${novelId}/write?scene=${unsent.id}`);
    await page.route("**/api/v1/scenes/*/content", (route) =>
      route.request().method() === "PUT" ? route.abort("connectionrefused") : route.fallback(),
    );
    await typeInto(page, "S01", `Words that never reached the server ${tag}.`);
    await expect(page.getByText("Offline — kept on this device, will retry")).toBeVisible({
      timeout: 10_000,
    });

    // 2. Sent and applied, but the answer was lost when the browser died.
    // S01 stays unreachable; S02's save reaches the server but its answer is lost.
    await page.unroute("**/api/v1/scenes/*/content");
    await page.route("**/api/v1/scenes/*/content", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      if (route.request().url().includes(unsent.id)) return route.abort("connectionrefused");
      await route.fetch(); // reaches the server and is saved…
      return route.abort("connectionreset"); // …but the browser never hears back.
    });
    await typeInto(page, "S02", `Saved but unanswered ${tag}.`);
    await serverHas(page, unanswered.id, `Saved but unanswered ${tag}`);
    await page.waitForTimeout(500); // the draft is on the device
    const cookies = await context.cookies(); // for checking the server afterwards
    // Closing takes the routes down first; without this a retry due just then reaches the server.
    await context.setOffline(true);
    await context.close(); // the "crash": no chance to finish anything

    // Before reopening, the server really doesn't have the unsent words.
    // (Reuses this session; another sign-in could meet the sign-in rate limit.)
    const probe = await playwright.request.newContext({
      baseURL: E2E_ORIGIN,
      extraHTTPHeaders: { ...options.extraHTTPHeaders, origin: E2E_ORIGIN },
      storageState: { cookies, origins: [] },
    });
    const storedResponse = await probe.get(`/api/v1/scenes/${unsent.id}/content`);
    expect(storedResponse.status()).toBe(200);
    const stored = await storedResponse.text();
    expect(stored).not.toContain("never reached");
    await probe.dispose();

    context = await playwright[browserName].launchPersistentContext(profile, options);
    page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`/novels/${novelId}/write`);
    if (page.url().includes("/sign-in")) {
      await signInThroughForm(page);
      await page.goto(`/novels/${novelId}/write`);
    }
    await setScope(page, "Chapter");
    await serverHas(page, unsent.id, `Words that never reached the server ${tag}`);
    await expect(editorOf(page, "S02")).toContainText(`Saved but unanswered ${tag}`);
    // The replay was recognised: no conflict, one version.
    await expect(page.getByRole("alert").filter({ hasText: "conflict" })).toHaveCount(0);
    expect((await content(page, unanswered.id)).version).toBe(1);
    await context.close();
  } finally {
    // On Windows the closed browser can hold its profile files for a moment; retry, and
    // leave a stray temporary folder rather than fail a test whose checks all passed.
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      console.warn(`Temporary browser profile not removed: ${String(error)}`);
    }
  }
});
