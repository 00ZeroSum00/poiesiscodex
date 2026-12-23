import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Search by meaning (CTX-013, ADR-150) with a pretend embedding model: switching it on in a
// novel's settings, the background indexing of the running app, searching, opening a result.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.32.");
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

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

async function write(page: Page, sceneId: string, text: string, expectedVersion = 0) {
  await api(page, "PUT", `/scenes/${sceneId}/content`, {
    expectedVersion,
    clientId: "e2e-meaning-seed",
    schemaVersion: 1,
    doc: { type: "doc", content: [paragraph(text)] },
  });
}

const signedIn = async (page: Page) => {
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
};

test("Search by meaning: switch on, wait for the index, find, open, switch off", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  const picture = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  await signedIn(page);
  const novel = await api(page, "POST", "/novels", { title: `Meaning ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Arrival" });
  const gale = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Gale" });
  const bread = await api(page, "POST", `/chapters/${chapter.id}/scenes`, {
    title: "Kitchen",
    afterId: gale.id,
  });
  await write(page, gale.id, "The boat went down in the gale.");
  await write(page, bread.id, "Bread was baked at dawn.");
  const name = `Meaning ${tag}`;
  const connection = await api(page, "POST", "/ai/connections", { name, type: "mock" });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);

  // Off: the search says so and leads to the switch.
  await page.goto(`/novels/${novel.id}/plan`);
  await expect(page.getByRole("heading", { name: "Plan", exact: true }).first()).toBeAttached();
  const dialog = page.getByRole("dialog", { name: "Search" });
  const ask = async (text: string) => {
    await page.keyboard.press("Control+k");
    await dialog.getByRole("radio", { name: "By meaning" }).click();
    await dialog.getByRole("searchbox").fill(text);
    await dialog.getByRole("searchbox").press("Enter");
  };
  await ask("a ship in a storm");
  await expect(dialog.getByText("Search by meaning is off for this novel.")).toBeVisible();
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Open this novel’s search settings" }).click();

  const section = page.getByRole("region", { name: "Search by meaning" });
  await section.getByRole("button", { name: /^Embedding model/ }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await expect(picker.getByRole("button", { name: /^Test echo/ })).toHaveCount(0);
  await picker
    .getByRole("group", { name: `All models · ${name}`, exact: true })
    .getByRole("button", { name: /^Test meaning Meaning/ })
    .click();
  await section.getByRole("checkbox", { name: /Search this novel by meaning/ }).click();
  await expect(section.getByText(/^Reading: /)).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await picture("meaning-settings");
  // Texts are read once they have been left alone for a while.
  await expect(section.getByText("Ready: 2 texts can be found.")).toBeVisible({ timeout: 60_000 });

  await ask("a ship in a storm");
  const results = dialog.getByRole("listitem");
  await expect(results).toHaveCount(2);
  await expect(results.first()).toContainText("Gale");
  await expect(results.first()).toContainText("The boat went down in the gale.");
  await expect(dialog.getByText(/closest first/)).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await picture("meaning-results");
  // The exact search is where it was, and finds no such words.
  await dialog.getByRole("radio", { name: "Exact words" }).click();
  await expect(dialog.getByText("Nothing found for “a ship in a storm”.")).toBeVisible();
  await dialog.getByRole("radio", { name: "By meaning" }).click();
  await dialog.getByRole("searchbox").press("ArrowDown");
  await expect(results.first().getByRole("button")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/novels/${novel.id}/write`));
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe("The boat went down in the gale.");

  await page.goto(`/novels/${novel.id}/settings?tab=search`);
  await section.getByRole("checkbox", { name: /Search this novel by meaning/ }).click();
  await expect(section.getByText(/^Ready/)).toBeHidden();
  await ask("a ship in a storm");
  await expect(dialog.getByText("Search by meaning is off for this novel.")).toBeVisible();
  expect(errors).toEqual([]);
});
