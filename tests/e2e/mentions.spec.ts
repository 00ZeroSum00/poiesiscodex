import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// P17-05 (CDX-022): an entry's Mentions tab groups the mentions Book → Act → Chapter → Scene
// in story order, with the excerpts under each scene; musings come after, under Elsewhere; a
// mention opens Write at its place. Synthetic names only.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.33.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

async function api<T = { id: string }>(page: Page, method: string, url: string, body?: unknown) {
  const response = await page.request.fetch(`${E2E_ORIGIN}/api/v1${url}`, {
    method,
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  expect(response.ok(), `${method} ${url}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

async function book(
  page: Page,
  title: string,
  seriesId: string,
  act: string,
  chapter: string,
  scenes: [string, string][],
) {
  const novel = await api(page, "POST", "/novels", { title, seriesId });
  const a = await api(page, "POST", `/novels/${novel.id}/acts`, { title: act });
  const c = await api(page, "POST", `/acts/${a.id}/chapters`, { title: chapter });
  const ids: string[] = [];
  for (const [name, text] of scenes) {
    const scene = await api(page, "POST", `/chapters/${c.id}/scenes`, {
      title: name,
      ...(ids.length ? { afterId: ids[ids.length - 1] } : {}),
    });
    await api(page, "PUT", `/scenes/${scene.id}/content`, {
      expectedVersion: 0,
      clientId: "e2e-mentions-seed",
      schemaVersion: 1,
      doc: { type: "doc", content: [paragraph(text)] },
    });
    ids.push(scene.id);
  }
  return { novelId: novel.id, sceneIds: ids };
}

test("mentions: grouped by book, act, chapter and scene, opening Write at the place", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const series = await api(page, "POST", "/series", { title: `Lantern Years ${tag}` });
  const ember = await book(page, `Ember ${tag}`, series.id, "Rising", "The Quay", [
    ["Dawn", "Orla woke early. Later Orla sang to the gulls."],
    ["Dusk", "Orla slept by the nets."],
  ]);
  await book(page, `Wick ${tag}`, series.id, "Falling", "Harbour Gate", [
    ["Return", "Orla came home at last."],
  ]);
  const orla = await api(page, "POST", `/novels/${ember.novelId}/codex`, {
    type: "character",
    name: "Orla",
    scope: "series",
  });
  await api(page, "POST", `/novels/${ember.novelId}/snippets`, {
    title: "Questions",
    doc: { type: "doc", content: [paragraph("Ask Orla about the lamp.")] },
  });

  await page.goto(`/novels/${ember.novelId}/write?openEntry=${orla.id}`);
  const panel = page
    .getByRole("complementary", { name: /Codex entry/ })
    .or(page.getByRole("dialog", { name: /Codex entry/ }));
  await panel.getByRole("tab", { name: "Mentions" }).click();
  const list = panel.getByRole("region", { name: "Mentions" });
  // Indexing runs in the background: five mentions (four in scenes, one in a musing).
  await expect(list.getByRole("button")).toHaveCount(5, { timeout: 20_000 });
  const headings = await list
    .getByRole("heading")
    .evaluateAll((els) => els.map((el) => `${el.tagName} ${el.textContent}`));
  expect(headings).toEqual([
    "H3 In the text",
    `H4 Book 1 · Ember ${tag}`,
    "H5 Rising",
    "H6 The Quay",
    `H4 Book 2 · Wick ${tag}`,
    "H5 Falling",
    "H6 Harbour Gate",
    "H4 Elsewhere",
  ]);
  await expect(list).toContainText("Dawn");
  await expect(list).toContainText("Return");
  await expect(list.getByRole("button").last()).toContainText("Musing: Questions");
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // The second mention in Dawn opens Write there, with the name selected.
  await list.getByRole("button").nth(1).click();
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString() ?? ""))
    .toBe("Orla");
  await expect(page.getByRole("textbox", { name: "Text of Dawn", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
