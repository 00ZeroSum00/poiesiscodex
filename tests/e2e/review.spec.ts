import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 10 Review (REV-001…007): exact totals for a known fixture, table alternatives, CSV,
// heatmap with manual and detected presence, characters per scene, subplot and label matrix,
// archiving updates the numbers after a refresh, and an empty novel's zero state.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.24.");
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
  return response.status() === 204 ? (undefined as T) : ((await response.json()) as T);
}

const words = (n: number, lead = "") =>
  [lead, ...Array.from({ length: n }, () => "w")].filter(Boolean).join(" ");

async function write(page: Page, sceneId: string, text: string) {
  await api(page, "PUT", `/scenes/${sceneId}/content`, {
    expectedVersion: 0,
    clientId: "e2e-review-seed",
    schemaVersion: 1,
    doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
  });
}

test("Review: totals, tables, CSV, heatmap, characters, subplots, archive, zero state", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  const wide = (page.viewportSize()?.width ?? 0) >= 1280;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  // Fixture: 2 acts, 3 chapters, 4 scenes; 120 + 60 + 0 + 70 = 250 words.
  const novel = await api(page, "POST", "/novels", { title: `Review ${tag}` });
  const actOne = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Arrival" });
  const harbour = await api(page, "POST", `/acts/${actOne.id}/chapters`, { title: "Harbour" });
  const dock = await api(page, "POST", `/chapters/${harbour.id}/scenes`, { title: "Dock" });
  const stairs = await api(page, "POST", `/chapters/${harbour.id}/scenes`, {
    title: "Stairs",
    afterId: dock.id,
  });
  const actTwo = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Storm" });
  const lamp = await api(page, "POST", `/acts/${actTwo.id}/chapters`, { title: "Lamp room" });
  const empty = await api(page, "POST", `/chapters/${lamp.id}/scenes`, { title: "Unwritten" });
  const cliff = await api(page, "POST", `/acts/${actTwo.id}/chapters`, {
    title: "Cliff",
    afterId: lamp.id,
  });
  const ledge = await api(page, "POST", `/chapters/${cliff.id}/scenes`, { title: "Ledge" });

  const nell = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: "Nell Ward",
    aliases: ["Nell"],
  });
  await api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name: "Tom Pike" });
  const bell = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "subplot",
    name: "Lost bell",
  });
  const clue = await api(page, "POST", `/novels/${novel.id}/labels`, {
    name: "Clue",
    color: "ochre",
  });
  await write(page, dock.id, words(118, "Nell waited"));
  await write(page, stairs.id, words(58, "Tom Pike"));
  await write(page, ledge.id, words(70));
  await api(page, "PATCH", `/scenes/${ledge.id}`, {
    expectedVersion: ledge.version,
    povEntryId: nell.id,
    referenceIds: [bell.id],
    labelIds: [clue.id],
  });

  await page.goto(`/novels/${novel.id}/review`);
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
  // Mentions are indexed in the background; the page reads again until they are done.
  await expect(page.getByText("Detected mentions are up to date.")).toBeVisible({
    timeout: 30_000,
  });
  const summary = page.getByLabel("Manuscript totals");
  await expect(summary.getByText("Words", { exact: true }).locator("..")).toContainText("250");
  await expect(summary.getByText("Pages", { exact: true }).locator("..")).toContainText("1");
  await expect(summary.getByText("Chapters", { exact: true }).locator("..")).toContainText("3");
  await expect(summary.getByText("Scenes", { exact: true }).locator("..")).toContainText(
    "1 not written yet",
  );

  // Words by chapter: chart, then the same numbers as a table, then CSV.
  const chapters = page.getByRole("list", { name: "Words by chapter" });
  await expect(chapters.getByRole("listitem")).toHaveCount(3);
  await expect(chapters.getByRole("listitem").first()).toContainText("180 words");
  await expectAccessible(page);
  if (wide)
    await page.screenshot({ path: testInfo.outputPath("review-words.png"), fullPage: true });

  await page.getByRole("button", { name: "Show as table: Words by chapter" }).click();
  const table = page.getByRole("table", { name: "Words by chapter" });
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table.getByRole("row", { name: /Harbour/ })).toContainText("180");
  await expect(table.getByRole("row", { name: /Cliff/ })).toContainText("70");

  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: /CSV: download Words by chapter/ }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(`Review-${tag}-chapters.csv`);
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain('"Chapter","Act","Scenes","Words","Pages","Minutes"');
  expect(csv).toContain('"Harbour","Arrival","2","180"');

  await page.getByLabel("Show words by").selectOption("scene");
  await expect(page.getByRole("table", { name: "Words by scene" }).getByRole("row")).toHaveCount(5);

  // Heatmap: Nell has POV in Ledge and is named in Dock; Tom is named in Stairs.
  await page.getByRole("tab", { name: "Appearances" }).click();
  const heatmap = page.getByRole("table", { name: "Appearances of character entries by scene" });
  const nellRow = heatmap.getByRole("row", { name: /Nell Ward/ });
  await expect(nellRow).toContainText("POV");
  await expect(nellRow).toContainText("1 detected mention");
  await expect(heatmap.getByRole("row", { name: /Tom Pike/ })).toContainText("1 detected mention");
  await expectAccessible(page);
  if (wide)
    await page.screenshot({ path: testInfo.outputPath("review-heatmap.png"), fullPage: true });
  // Manual only: Tom no longer appears anywhere; Nell keeps the POV scene.
  await page.getByLabel("Count detected mentions as appearances").uncheck();
  await page.getByRole("button", { name: "Show as table: Appearance heatmap" }).click();
  const appearances = page.getByRole("table", { name: "Appearance heatmap" });
  await expect(appearances.getByRole("row", { name: /Nell Ward/ })).toContainText("1");
  await expect(
    appearances
      .getByRole("row", { name: /Tom Pike/ })
      .getByRole("cell")
      .first(),
  ).toHaveText("0");
  await page.getByLabel("Count detected mentions as appearances").check();

  // Characters per scene.
  await page.getByRole("tab", { name: "Characters per scene" }).click();
  const cast = page.getByRole("list", { name: "Characters per scene" });
  await expect(cast.getByRole("listitem")).toHaveCount(4);
  await expect(cast.getByRole("listitem").first()).toContainText("1 character");
  await page.getByLabel("Crowded above").fill("0");
  await page.getByLabel("Crowded above").fill("1");
  await expect(page.getByText(/0 crowded scenes/)).toBeVisible();
  await expectAccessible(page);

  // Subplots and labels.
  await page.getByRole("tab", { name: "Subplots and labels" }).click();
  const matrix = page.getByRole("table", { name: "Subplots and labels by scene" });
  await expect(matrix.getByRole("row", { name: /Lost bell/ })).toContainText("manual reference");
  await expect(matrix.getByRole("row", { name: /Clue/ })).toContainText("labelled");
  await expectAccessible(page);

  // Click-through: a scene number opens Write at that scene.
  await page.getByRole("tab", { name: "Words" }).click();
  // Archive a scene; Refresh shows the new totals.
  await api(page, "POST", `/scenes/${stairs.id}/lifecycle`, {
    action: "archive",
    expectedVersion: stairs.version,
  });
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(summary.getByText("Words", { exact: true }).locator("..")).toContainText("190");
  await expectNoHorizontalOverflow(page);

  await page.getByRole("tab", { name: "Appearances" }).click();
  await page
    .getByRole("table", { name: "Appearances of character entries by scene" })
    .getByRole("link", { name: /Scene 2: Unwritten/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/write\\?scene=${empty.id}`));

  // Empty novel: a useful zero state.
  const blank = await api(page, "POST", "/novels", { title: `Review empty ${tag}` });
  await page.goto(`/novels/${blank.id}/review`);
  await expect(page.getByRole("heading", { name: "Nothing to review yet" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Plan your scenes" })).toBeVisible();
  await expectAccessible(page);
  expect(errors).toEqual([]);
});
