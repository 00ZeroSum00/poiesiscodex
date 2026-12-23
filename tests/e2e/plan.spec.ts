import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 3 gate (MP§11): three acts, 10 chapters and 40 scenes can be rearranged and
// edited; Grid and Outline agree after a refresh; a concurrent edit reports a conflict;
// archive and restore keep content and order. Runs once per browser × viewport; every
// title carries the project's name because projects share one owner account.

interface Created {
  id: string;
  version: number;
}

async function api<T = Created>(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await page.request.fetch(`${E2E_ORIGIN}/api/v1${path}`, {
    method,
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

/** 3 acts, 10 chapters (4/3/3), 40 scenes (4 each), created through the API. */
async function gateNovel(page: Page, title: string): Promise<string> {
  const novel = await api(page, "POST", "/novels", { title });
  let n = 0;
  for (const [a, chapters] of [4, 3, 3].entries()) {
    const act = await api(page, "POST", `/novels/${novel.id}/acts`, {
      title: `Act ${String(a + 1)}`,
    });
    for (let c = 0; c < chapters; c++) {
      const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, {
        title: `A${String(a + 1)}C${String(c + 1)}`,
      });
      for (let s = 0; s < 4; s++) {
        n++;
        const label = `S${String(n).padStart(2, "0")}`;
        await api(page, "POST", `/chapters/${chapter.id}/scenes`, {
          title: label,
          summary: `Summary of ${label}`,
        });
      }
    }
  }
  return novel.id;
}

/** Scene titles in on-screen order, grouped by chapter: "A1C1: S01 S02 …". */
async function sceneOrder(page: Page): Promise<string[]> {
  return page.getByTestId("chapter").evaluateAll((chapters) =>
    chapters.map((chapter) => {
      const name = chapter.querySelector("h3")?.textContent.trim() ?? "";
      const scenes = [...chapter.querySelectorAll('[data-testid="scene"] h4')].map((h) =>
        h.textContent.trim(),
      );
      return `${name}: ${scenes.join(" ")}`;
    }),
  );
}

async function choose(page: Page, name: string | RegExp) {
  const item = page.getByRole("menuitem", { name });
  await expect(item).toBeVisible();
  await item.press("Enter");
  await expect(item).toBeHidden();
}

async function nodeAction(page: Page, name: string, action: string | RegExp) {
  await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await choose(page, action);
}

function moveSettled(page: Page) {
  return page.waitForResponse(
    (r) => /\/api\/v1\/(scenes|chapters|acts)\/[^/]+\/move$/.test(r.url()) && r.status() === 200,
  );
}

test("story structure gate", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  const wide = (page.viewportSize()?.width ?? 0) >= 768;

  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novelId = await gateNovel(page, `Tidewater ${tag}`);
  await page.goto(`/novels/${novelId}/plan`);
  await expect(page.getByTestId("plan-counts")).toHaveText("3 acts · 10 chapters · 40 scenes");

  // Always start from the grid (the view is a saved preference shared by all projects).
  const gridButton = page.getByRole("button", { name: "Grid", exact: true });
  if ((await gridButton.getAttribute("aria-pressed")) !== "true") await gridButton.click();
  await expect(page.getByTestId("plan-grid")).toBeVisible();
  const initial = await sceneOrder(page);
  expect(initial[0]).toBe("A1C1: S01 S02 S03 S04");
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);

  // Keyboard move within a chapter, announced to screen readers.
  let settled = moveSettled(page);
  await nodeAction(page, "S01", "Move down");
  await settled;
  await expect(page.getByTestId("plan-announcer")).toHaveText("Moved to A1C1, position 2 of 4.");
  // Crossing into the next chapter at its edge.
  settled = moveSettled(page);
  await nodeAction(page, "S04", "Move down");
  await settled;

  // "Move to…" dialog: a scene to another act's chapter, and a chapter to another act.
  await nodeAction(page, "S05", "Move to…");
  let dialog = page.getByRole("dialog", { name: "Move “S05”" });
  await dialog.getByLabel("Chapter").selectOption({ label: "Act 3 — A3C3" });
  await dialog.getByLabel("Position").selectOption({ label: "At the start" });
  settled = moveSettled(page);
  await dialog.getByRole("button", { name: "Move" }).click();
  await settled;
  await expect(dialog).toBeHidden();

  await nodeAction(page, "A2C3", "Move to…");
  dialog = page.getByRole("dialog", { name: "Move “A2C3”" });
  await dialog.getByLabel("Act").selectOption({ label: "Act 1" });
  await dialog.getByLabel("Position").selectOption({ label: "At the start" });
  settled = moveSettled(page);
  await dialog.getByRole("button", { name: "Move" }).click();
  await settled;

  const expected = ["A2C3: S25 S26 S27 S28", "A1C1: S02 S01 S03", "A1C2: S04 S06 S07 S08"];
  expect((await sceneOrder(page)).slice(0, 3)).toEqual(expected);
  expect((await sceneOrder(page)).at(-1)).toBe("A3C3: S05 S37 S38 S39 S40");

  // Drag and drop (pointer): drag S40 above S37 in the same chapter (Chromium, wide views).
  if (wide && tag.startsWith("chromium")) {
    const source = page
      .getByTestId("scene")
      .filter({ hasText: "S40" })
      .locator("span[title^='Drag']");
    const target = page.getByTestId("scene").filter({ hasText: "S37" });
    settled = moveSettled(page);
    await source.dragTo(target, { targetPosition: { x: 20, y: 4 } });
    await settled;
    expect((await sceneOrder(page)).at(-1)).toBe("A3C3: S05 S40 S37 S38 S39");
  }
  const rearranged = await sceneOrder(page);

  // Labels, then edit a scene's details.
  await page.getByRole("button", { name: "Labels", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Labels" });
  await dialog.getByLabel("New label", { exact: true }).fill("Harbour plot");
  await dialog.getByRole("button", { name: "Add label" }).click();
  await expect(dialog.getByLabel("Name of label Harbour plot")).toBeVisible();
  await dialog.press("Escape");

  await page.getByRole("button", { name: "S02", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Scene: S02" });
  await dialog.getByLabel("Title", { exact: true }).fill("Night watch");
  await dialog.getByLabel("Summary").fill("Mira sees a ship with no lanterns.");
  await dialog.getByLabel("Point of view").fill("Mira Vell");
  await dialog.getByLabel("Status").selectOption("drafted");
  await dialog.getByLabel("Harbour plot").check();
  await dialog.getByLabel(/Never send this scene to AI/).check();
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const edited = page.getByTestId("scene").filter({ hasText: "Night watch" });
  await expect(edited).toContainText("Mira sees a ship with no lanterns.");
  await expect(edited).toContainText("Mira Vell");
  await expect(edited).toContainText("Drafted");
  await expect(edited).toContainText("Harbour plot");
  await expect(edited).toContainText("Not sent to AI");

  // Outline shows the same document; after a reload both views still agree.
  const afterEdit = await sceneOrder(page);
  expect(afterEdit).toEqual(rearranged.map((line) => line.replace("S02", "Night watch")));
  await page.getByRole("button", { name: "Outline", exact: true }).click();
  await expect(page.getByTestId("plan-outline")).toBeVisible();
  expect(await sceneOrder(page)).toEqual(afterEdit);
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);
  await page.reload();
  await expect(page.getByTestId("plan-outline")).toBeVisible();
  expect(await sceneOrder(page)).toEqual(afterEdit);
  await page.getByRole("button", { name: "Grid", exact: true }).click();
  await expect(page.getByTestId("plan-grid")).toBeVisible();
  expect(await sceneOrder(page)).toEqual(afterEdit);

  // Concurrent edit: another tab renames S03 while this dialog is open.
  await page.getByRole("button", { name: "S03", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Scene: S03" });
  const structure = await api<{
    acts: { chapters: { scenes: { id: string; title: string; version: number }[] }[] }[];
  }>(page, "GET", `/novels/${novelId}/structure`);
  const s03 = structure.acts
    .flatMap((a) => a.chapters.flatMap((c) => c.scenes))
    .find((s) => s.title === "S03");
  if (!s03) throw new Error("S03 missing");
  await api(page, "PATCH", `/scenes/${s03.id}`, {
    expectedVersion: s03.version,
    summary: "Changed in another tab",
  });
  await dialog.getByLabel("Title", { exact: true }).fill("The dark ship");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("was changed somewhere else");
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("The dark ship");
  await dialog.getByRole("button", { name: "Save my version" }).click();
  await expect(dialog).toBeHidden();
  const merged = page.getByTestId("scene").filter({ hasText: "The dark ship" });
  await expect(merged).toContainText("Changed in another tab");

  // Archive a chapter: its scenes disappear; restoring brings them back in place.
  const beforeArchive = await sceneOrder(page);
  await nodeAction(page, "A1C2", "Archive chapter");
  await expect(page.getByTestId("plan-counts")).toHaveText("3 acts · 9 chapters · 36 scenes");
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Archived acts, chapters and scenes" });
  await expect(dialog).toContainText("contains 4 scenes");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Restore A1C2" }).click();
  await expect(dialog).toContainText("Nothing is archived");
  await dialog.press("Escape");
  await expect(page.getByTestId("plan-counts")).toHaveText("3 acts · 10 chapters · 40 scenes");
  expect(await sceneOrder(page)).toEqual(beforeArchive);

  // Search filters scenes and turns moving off until cleared.
  await page.getByRole("searchbox", { name: "Search the outline" }).fill("lanterns");
  await expect(page.getByRole("status").filter({ hasText: "Showing 1 scene of 40" })).toBeVisible();
  await expect(page.getByTestId("scene")).toHaveCount(1);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByTestId("scene")).toHaveCount(40);

  // Final refresh: everything persisted.
  await page.reload();
  await expect(page.getByTestId("plan-counts")).toHaveText("3 acts · 10 chapters · 40 scenes");
  expect(await sceneOrder(page)).toEqual(beforeArchive);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test("empty novel: start from a template", async ({ page }, testInfo) => {
  const errors = collectConsoleErrors(page);
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Blank ${testInfo.project.name}` });
  await page.goto(`/novels/${novel.id}/plan`);
  await expect(page.getByRole("heading", { name: "Start your outline" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Use a template" }).click();
  const dialog = page.getByRole("dialog", { name: "Outline templates" });
  for (const name of [
    "Seven-point structure",
    "Save the Cat! beat sheet",
    "The hero's journey",
    "Freytag's pyramid",
  ]) {
    await expect(dialog.getByRole("button", { name: `Add to outline: ${name}` })).toBeVisible();
  }
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await dialog.getByRole("button", { name: "Add to outline: Three acts" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("plan-counts")).toHaveText("3 acts · 8 chapters · 13 scenes");
  await expect(page.getByRole("heading", { name: "Act one: the setup" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});
