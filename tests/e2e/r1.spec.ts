import { readFileSync } from "node:fs";
import sharp from "sharp";
import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 6 gate, R1 (MP§11 P6): the whole non-AI workflow with every request that does not go
// to this server refused — create a project, outline it, fill the Codex, write five chapters,
// research, revise, search, export to Word, export a project bundle, import it as a new
// project and compare the two. No AI service is configured or reachable in this run.
// Also the accessibility sweep of the Phase 6 screens at every width (P6-13).
// Synthetic text only; titles carry the project's name (projects share one owner).

// Its own client address (198.19.x.y instead of the project's 198.18.x.y), so these sign-ins
// do not share the per-client sign-in budget (10 a minute) with the project's other specs.
test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.19.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

interface Created {
  id: string;
  version: number;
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

interface Scene {
  id: string;
  title: string;
  summary: string;
  version: number;
  povEntryId: string | null;
}
interface Structure {
  acts: {
    title: string;
    summary: string;
    chapters: { title: string; summary: string; scenes: Scene[] }[];
  }[];
}
interface Content {
  version: number;
  wordCount: number;
  doc: unknown;
}

/** Refuses and records every request that would leave this computer. */
async function offline(page: Page): Promise<string[]> {
  const outside: string[] = [];
  await page.context().route(/.*/, async (route) => {
    const url = new URL(route.request().url());
    if (
      ["127.0.0.1", "localhost"].includes(url.hostname) ||
      ["data:", "blob:"].includes(url.protocol)
    ) {
      await route.fallback();
      return;
    }
    outside.push(route.request().url());
    await route.abort("internetdisconnected");
  });
  return outside;
}

const scenesOf = (structure: Structure) =>
  structure.acts.flatMap((act) => act.chapters.flatMap((chapter) => chapter.scenes));

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

/** What a project holds, keyed by titles and positions (not IDs), for comparing copies. */
async function snapshot(page: Page, novelId: string) {
  const structure = await api<Structure>(page, "GET", `/novels/${novelId}/structure`);
  const contents = await Promise.all(
    scenesOf(structure).map((scene) => api<Content>(page, "GET", `/scenes/${scene.id}/content`)),
  );
  const entries = await api<{ id: string; name: string; type: string }[]>(
    page,
    "GET",
    `/novels/${novelId}/codex`,
  );
  const entryDetails = await Promise.all(
    entries.map((entry) =>
      api<{ name: string; description: unknown; research: unknown; aliases: string[] }>(
        page,
        "GET",
        `/codex/entries/${entry.id}`,
      ),
    ),
  );
  const names = new Map(entries.map((entry) => [entry.id, entry.name]));
  const snippets = await api<{ id: string; title: string }[]>(
    page,
    "GET",
    `/novels/${novelId}/snippets`,
  );
  const snippetDocs = await Promise.all(
    snippets.map((snippet) =>
      api<{ title: string; doc: unknown }>(page, "GET", `/snippets/${snippet.id}`),
    ),
  );
  return {
    outline: structure.acts.map((act) => ({
      title: act.title,
      summary: act.summary,
      chapters: act.chapters.map((chapter) => ({
        title: chapter.title,
        scenes: chapter.scenes.map((scene) => ({
          title: scene.title,
          summary: scene.summary,
          pov: scene.povEntryId ? names.get(scene.povEntryId) : null,
        })),
      })),
    })),
    prose: contents.map((content) => ({ doc: content.doc, words: content.wordCount })),
    codex: entryDetails
      .map((entry) => ({
        name: entry.name,
        aliases: [...entry.aliases].sort(),
        description: entry.description,
        research: entry.research,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    snippets: snippetDocs
      .map((snippet) => ({ title: snippet.title, doc: snippet.doc }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  };
}

const OUTLINE = (tag: string) =>
  [
    `# Part One ${tag}`,
    "The harbor town before the storm.",
    "## The Lantern",
    "- Arrival",
    "  Mira reaches the harbor at dusk.",
    "- The keeper",
    "## The Ledger",
    "- Counting ships",
    "- A missing name",
    "## Low Water",
    "- The flats",
    "# Part Two",
    "## The Storm",
    "- Night watch",
    "- The wreck",
    "## Morning",
    "- What the tide left",
  ].join("\n");

test("R1: the whole writing workflow works offline and a bundle round-trips", async ({
  page,
}, testInfo) => {
  test.skip(
    !testInfo.project.name.endsWith("-1440"),
    "The full workflow runs at 1440 px in each browser.",
  );
  test.setTimeout(300_000);
  const tag = testInfo.project.name;
  const errors = collectConsoleErrors(page);
  const outside = await offline(page);

  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  // ---- 1. Create the project through the library.
  const title = `Harbor R1 ${tag}`;
  await page.getByRole("button", { name: "New novel" }).first().click();
  const create = page.getByRole("dialog", { name: "New novel" });
  await create.getByLabel("Title", { exact: true }).fill(title);
  await create.getByRole("button", { name: "Create novel" }).click();
  await expect(create).toBeHidden();
  const listed = await api<{ items: { id: string; title: string }[] }>(
    page,
    "GET",
    `/novels?q=${encodeURIComponent(title)}`,
  );
  const novelId = listed.items.find((item) => item.title === title)?.id ?? "";
  expect(novelId).not.toBe("");

  // ---- 2. Outline it by pasting text (Create from Outline): two acts, five chapters.
  await page.goto(`/novels/${novelId}/plan`);
  await page.getByRole("button", { name: "Paste an outline" }).click();
  const outlineDialog = page.getByRole("dialog", { name: "Create from outline" });
  await outlineDialog.getByLabel("Outline text").fill(OUTLINE(tag));
  await expect(outlineDialog.getByTestId("outline-counts")).toHaveText(
    "Will add 2 acts, 5 chapters and 8 scenes.",
  );
  await expectAccessible(page);
  await outlineDialog.getByRole("button", { name: "Add to outline" }).click();
  await expect(outlineDialog).toBeHidden();
  await expect(page.getByTestId("plan-counts")).toHaveText("2 acts · 5 chapters · 8 scenes");
  const structure = await api<Structure>(page, "GET", `/novels/${novelId}/structure`);
  const scenes = scenesOf(structure);
  expect(scenes.map((scene) => scene.title)).toEqual([
    "Arrival",
    "The keeper",
    "Counting ships",
    "A missing name",
    "The flats",
    "Night watch",
    "The wreck",
    "What the tide left",
  ]);

  // ---- 3. Fill the Codex: an entry through the sidebar, more through the API.
  const side = page.getByTestId("resource-sidebar");
  await side.getByRole("tab", { name: "Codex" }).click();
  await side.getByRole("button", { name: "New entry" }).click();
  const newEntry = page.getByRole("dialog", { name: "New Codex entry" });
  await newEntry.getByLabel("Name").fill("Mira Vale");
  await newEntry.getByLabel("Aliases").fill("Mira");
  await newEntry.getByRole("button", { name: "Create entry" }).click();
  const entryPanel = page.getByRole("complementary", { name: "Codex entry" });
  await expect(entryPanel.getByLabel("Name")).toHaveValue("Mira Vale");

  // A picture, cropped to a square in the browser (CDX-002).
  const picture = await sharp({
    create: { width: 640, height: 320, channels: 3, background: { r: 30, g: 90, b: 120 } },
  })
    .png()
    .toBuffer();
  await entryPanel
    .getByLabel("Choose a picture")
    .setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: picture });
  const crop = page.getByRole("dialog", { name: "Crop the new picture" });
  await crop.getByLabel("Horizontal position").fill("0");
  await crop.getByLabel("Alt text").fill("A synthetic blue square");
  await expectAccessible(page);
  await crop.getByRole("button", { name: "Save picture" }).click();
  await expect(crop).toBeHidden();
  await expect(entryPanel.getByRole("button", { name: "Adjust crop" })).toBeVisible();
  await entryPanel.getByRole("button", { name: "Close panel" }).click();

  const entries = await api<{ id: string; name: string }[]>(
    page,
    "GET",
    `/novels/${novelId}/codex`,
  );
  const mira = entries.find((entry) => entry.name === "Mira Vale");
  if (!mira) throw new Error("Mira Vale missing");
  const keeper = await api(page, "POST", `/novels/${novelId}/codex`, {
    type: "character",
    name: "Old Tomas",
    aliases: ["Tomas", "the keeper"],
  });
  await api(page, "POST", `/novels/${novelId}/codex`, {
    type: "location",
    name: "Greywater Harbor",
  });

  // ---- 4. Research: a snippet and research notes on an entry.
  await api(page, "POST", `/novels/${novelId}/snippets`, {
    title: "Tide tables",
    doc: { type: "doc", content: [p("Spring tides run highest two days after the new moon.")] },
  });
  await api(page, "PATCH", `/codex/entries/${keeper.id}`, {
    expectedVersion: keeper.version,
    research: { type: "doc", content: [p("Lighthouse keepers logged every passing ship.")] },
  });

  // ---- 5. Write five chapters: the first scene through the editor, the rest saved by API.
  const first = scenes[0];
  if (!first) throw new Error("no scenes");
  await page.goto(`/novels/${novelId}/write?scene=${first.id}`);
  const editor = page.getByRole("textbox", { name: "Text of Arrival", exact: true });
  await editor.click();
  await page.keyboard.insertText(`Mira watched the lantern swing above the quay ${tag}.`);
  await page.keyboard.press("ControlOrMeta+s");
  await expect
    .poll(async () =>
      JSON.stringify((await api<Content>(page, "GET", `/scenes/${first.id}/content`)).doc),
    )
    .toContain("lantern swing");
  for (const [i, scene] of scenes.slice(1).entries()) {
    await api(page, "PUT", `/scenes/${scene.id}/content`, {
      expectedVersion: 0,
      clientId: "tab-r1gate01",
      schemaVersion: 1,
      doc: {
        type: "doc",
        content: [
          p(`Tomas counted ${String(i + 2)} ships while the keeper watched the grey water.`),
        ],
      },
    });
  }
  const pov = await api<Scene>(page, "GET", `/novels/${novelId}/structure`).then(
    (current) => scenesOf(current as unknown as Structure)[1],
  );
  if (pov) {
    await api(page, "PATCH", `/scenes/${pov.id}`, {
      expectedVersion: pov.version,
      povEntryId: mira.id,
    });
  }

  // ---- 6. Revise: a named checkpoint, then a change in the editor.
  const saved = await api<Content>(page, "GET", `/scenes/${first.id}/content`);
  await api(page, "POST", `/scenes/${first.id}/revisions`, {
    expectedVersion: saved.version,
    label: "First draft",
  });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" The tide was already turning.");
  // A coloured highlight from the format bubble (ADR-075).
  await page.keyboard.press("Shift+Home");
  await page.getByRole("button", { name: "Highlight colour" }).click();
  await page.getByRole("button", { name: "Highlight in Moss" }).click();
  await page.keyboard.press("ControlOrMeta+s");
  await expect
    .poll(async () =>
      JSON.stringify((await api<Content>(page, "GET", `/scenes/${first.id}/content`)).doc),
    )
    .toContain('"color":"moss"');
  await expect(page.getByRole("navigation", { name: "Timeline" })).toBeVisible();
  await expectAccessible(page);

  // ---- 7. Search (Ctrl+K) finds prose in another scene and opens it at the match.
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("searchbox").fill("counted 4 ships");
  const hit = search.getByRole("button", { name: /A missing name/ });
  await expect(hit).toBeVisible();
  await expectAccessible(page);
  await hit.click();
  await expect(search).toBeHidden();
  await expect(
    page.getByRole("textbox", { name: "Text of A missing name", exact: true }),
  ).toBeFocused();

  // ---- 8. The Matrix shows the POV and the mentions.
  await page.goto(`/novels/${novelId}/plan`);
  await page.getByRole("button", { name: "Matrix", exact: true }).click();
  const matrix = page.getByTestId("plan-matrix");
  await expect(matrix.getByRole("columnheader", { name: "Mira Vale" })).toBeVisible();
  await expect(matrix.getByText("POV").first()).toBeVisible({ timeout: 15_000 });
  await expectAccessible(page);
  await page.getByRole("button", { name: "Grid", exact: true }).click();

  // ---- 9. Export the manuscript to Word.
  await page.goto(`/novels/${novelId}/write`);
  await page.getByRole("button", { name: "Export" }).click();
  const exportDialog = page.getByRole("dialog", { name: "Export" });
  await expect(exportDialog.getByLabel("Format")).toHaveValue("docx");
  let download = page.waitForEvent("download");
  await exportDialog.getByRole("button", { name: "Download", exact: true }).click();
  const docx = readFileSync(await (await download).path());
  expect(docx.subarray(0, 2).toString("latin1")).toBe("PK");
  expect(docx.includes(Buffer.from("word/document.xml"))).toBe(true);

  // ---- 10. Export a project bundle from the novel's settings.
  await page.goto(`/novels/${novelId}/settings`);
  await page.getByRole("tab", { name: "Export" }).click();
  await expectAccessible(page);
  download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download project bundle" }).click();
  const bundleDownload = await download;
  expect(bundleDownload.suggestedFilename()).toMatch(/\.poiesis\.zip$/);
  const bundlePath = await bundleDownload.path();

  // ---- 11. Import it from the library as a new project, and compare.
  const before = await snapshot(page, novelId);
  await page.goto("/");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const importDialog = page.getByRole("dialog", { name: "Import a project bundle" });
  await importDialog.getByLabel("Bundle file").setInputFiles(bundlePath);
  await expect(importDialog.getByText(`Novel: ${title}`)).toBeVisible();
  await expect(importDialog.getByText("8 scenes")).toBeVisible();
  await expect(importDialog.getByText("Everything in the file can be imported.")).toBeVisible();
  await expectAccessible(page);
  await importDialog.getByRole("button", { name: "Import as a new project" }).click();
  await page.waitForURL(
    (url) => /\/novels\/[0-9a-f-]{36}\/plan/.test(url.pathname) && !url.pathname.includes(novelId),
  );
  const copyId = /\/novels\/([0-9a-f-]{36})\//.exec(page.url())?.[1] ?? "";
  expect(copyId).not.toBe(novelId);
  await expect(page.getByTestId("plan-counts")).toHaveText("2 acts · 5 chapters · 8 scenes");
  const after = await snapshot(page, copyId);
  expect(after).toEqual(before);

  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test("Phase 6 screens are accessible at every width", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const tag = testInfo.project.name;
  const errors = collectConsoleErrors(page);
  const outside = await offline(page);
  const wide = (page.viewportSize()?.width ?? 0) >= 1024;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  const series = await api(page, "POST", "/series", { title: `A11y Series ${tag}` });
  const novel = await api(page, "POST", "/novels", { title: `A11y ${tag}`, seriesId: series.id });
  await api(page, "POST", `/novels/${novel.id}/structure/outline`, {
    text: "## One\n- Dawn\n- Dusk\n## Two\n- Night",
  });
  await api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name: "Ada Quill" });

  // Library: search and import dialogs.
  await page.goto("/");
  await page.getByRole("button", { name: "Search" }).first().click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("searchbox").fill("A11y");
  await expect(
    search.getByRole("button", { name: new RegExp(`A11y ${tag}`) }).first(),
  ).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(search.locator("[data-result]").first()).toBeFocused();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  if (wide) {
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Import a project bundle" })).toBeVisible();
    await expectAccessible(page);
    await page.keyboard.press("Escape");
  }

  // Series page with its bundle section.
  await page.goto(`/series/${series.id}`);
  await expect(page.getByRole("button", { name: "Download project bundle" })).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Plan: matrix and card settings.
  await page.goto(`/novels/${novel.id}/plan`);
  await expect(page.getByTestId("plan-counts")).toHaveText("1 act · 2 chapters · 3 scenes");
  await page.getByRole("button", { name: "Matrix", exact: true }).click();
  await expect(page.getByTestId("plan-matrix")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Ada Quill" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Grid", exact: true }).click();
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Compact" })).toBeVisible();
  await expect(page.getByRole("menuitemcheckbox", { name: "Normal" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.getByRole("menuitemcheckbox", { name: "One per row" }).click();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Novel settings: export defaults.
  await page.goto(`/novels/${novel.id}/settings`);
  await page.getByRole("tab", { name: "Export" }).click();
  await page.getByLabel("Format").selectOption("markdown");
  await page.getByRole("button", { name: "Save export defaults" }).click();
  await expect
    .poll(
      async () =>
        (await api<{ exportDefaults: { format: string } }>(page, "GET", `/novels/${novel.id}`))
          .exportDefaults.format,
    )
    .toBe("markdown");
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Write with the timeline.
  await page.goto(`/novels/${novel.id}/write`);
  await expect(page.getByRole("textbox", { name: "Text of Dawn", exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});
