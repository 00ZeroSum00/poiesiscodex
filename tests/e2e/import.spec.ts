import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 11 import (IO-005…007): a synthetic Word file with acts, chapters, lists, accented
// names, an image and a footnote; the preview reports what is not imported, the author maps
// headings, checks the result and imports after the existing outline; the text arrives in the
// Write view and the original file is in the import history.

const DOCX = "tests/fixtures/import/lantern-coast.docx";

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.25.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

async function api<T = { id: string; version: number }>(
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

test("Import: preview, report, mapping, append and history", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  const novel = await api(page, "POST", "/novels", { title: `Import ${testInfo.project.name}` });
  await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Already here" });
  await page.goto(`/novels/${novel.id}/plan`);
  await page.getByRole("button", { name: "Import file" }).click();
  const dialog = page.getByRole("dialog", { name: "Import a manuscript file" });
  await expect(dialog).toBeVisible();

  // A refused file explains itself and saves nothing.
  await dialog.getByLabel("File to import").setInputFiles({
    name: "old.doc",
    mimeType: "application/msword",
    buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]),
  });
  await expect(dialog.getByRole("alert")).toContainText("save it as .docx");

  await dialog.getByLabel("File to import").setInputFiles({
    name: "Lantern Coast.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: await readFile(DOCX),
  });
  await expect(dialog.getByTestId("import-file")).toContainText(
    "Lantern Coast.docx · Word document",
  );
  const notImported = dialog.getByRole("list", { name: "Not imported as it is" });
  await expect(notImported).toContainText("Lighthouse sketch");
  await expect(notImported).toContainText("Footnotes and endnotes (not imported): 1");

  // Suggested: the title is left out, parts become chapters. Change parts to acts.
  await expect(dialog.getByTestId("import-counts")).toContainText("2 chapters and 4 scenes");
  await dialog.getByLabel(/^Level 1 headings/).selectOption("act");
  await dialog.getByLabel(/^Level 2 headings/).selectOption("chapter");
  await expect(dialog.getByTestId("import-counts")).toContainText(
    "Will add 2 acts, 3 chapters and 4 scenes",
  );
  const tree = dialog.getByRole("list", { name: "Acts, chapters and scenes to add" });
  await expect(tree).toContainText("Chapter 1 — Élodie");
  await expect(tree).toContainText("Chapter 3 — Zoë");
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);

  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog).toBeHidden();
  // The Plan view is a saved preference other specs change; show the grid.
  await page.getByRole("button", { name: "Grid", exact: true }).click();
  await expect(page.getByText("Part One: Arrival").first()).toBeVisible();
  await expect(page.getByText("Already here").first()).toBeVisible();

  // The imported text is in the scene, and the original is in the history.
  const structure = await api<{
    acts: { title: string; chapters: { scenes: { id: string }[] }[] }[];
  }>(page, "GET", `/novels/${novel.id}/structure`);
  expect(structure.acts.map((act) => act.title)).toEqual([
    "Already here",
    "Part One: Arrival",
    "Part Two: Storm",
  ]);
  const sceneId = structure.acts[1]?.chapters[0]?.scenes[0]?.id ?? "";
  await page.goto(`/novels/${novel.id}/write?scene=${sceneId}`);
  await expect(page.getByText("Élodie Marchetti").first()).toBeVisible();
  const history = await api<{ id: string; fileName: string }[]>(
    page,
    "GET",
    `/novels/${novel.id}/imports`,
  );
  expect(history.map((row) => row.fileName)).toEqual(["Lantern Coast.docx"]);
  const original = await page.request.get(
    `${E2E_ORIGIN}/api/v1/imports/${history[0]?.id ?? ""}/original`,
  );
  expect(Buffer.from(await original.body()).equals(await readFile(DOCX))).toBe(true);

  // Export the novel as a web page, and its project data as one ZIP (IO-008, IO-009).
  if ((page.viewportSize()?.width ?? 0) >= 1280) {
    await page.getByRole("button", { name: "Export" }).click();
    const exportDialog = page.getByRole("dialog", { name: "Export" });
    await expect(exportDialog.getByLabel("Format")).toBeEnabled();
    await exportDialog.getByLabel("Format").selectOption("html");
    let download = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "Download", exact: true }).click();
    const html = await readFile(await (await download).path(), "utf8");
    expect(html).toContain("<h2>Part One: Arrival</h2>");
    expect(html).toContain("Élodie Marchetti");
    expect(html).not.toMatch(/<script/i);
    await page.getByRole("button", { name: "Export" }).click();
    await exportDialog.getByLabel("Your Workshop chats (Markdown)").check();
    download = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "Download project data" }).click();
    const zip = await download;
    expect(zip.suggestedFilename()).toMatch(/project-data\.zip$/);
    const bytes = await readFile(await zip.path());
    expect(bytes.subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
  }

  // History and storage: revision counts, the import with its original, restore from the
  // archive, and the retention preview (not saved: browser projects share one workspace).
  const entry = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "item",
    name: `Lamp ${testInfo.project.name}`,
  });
  await api(page, "POST", `/codex/entries/${entry.id}/lifecycle`, {
    action: "archive",
    expectedVersion: entry.version,
  });
  await page.goto(`/novels/${novel.id}/settings`);
  await page.getByRole("tab", { name: "History and storage" }).click();
  await expect(page.getByRole("row", { name: /^Scenes 0 0 4 4$/ })).toBeVisible();
  const importsList = page.getByRole("list", { name: "Imported files" });
  await expect(importsList).toContainText("Lantern Coast.docx");
  await expect(importsList).toContainText("3 chapters, 4 scenes");
  await expect(
    page.getByRole("link", { name: "Download original Lantern Coast.docx" }),
  ).toBeVisible();
  await page.getByRole("button", { name: `Restore Lamp ${testInfo.project.name}` }).click();
  await expect(page.getByText("Nothing in this novel is archived.")).toBeVisible();
  await page.getByLabel("When to remove automatic revisions", { exact: true }).selectOption("365");
  await expect(page.getByTestId("retention-preview")).toContainText("would be removed now");
  await expect(page.getByRole("button", { name: "Save rule…" })).toBeEnabled();
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);
  expect(errors).toEqual([]);
});
