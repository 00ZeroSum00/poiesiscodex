import { expect, test, type Page } from "@playwright/test";
import { makePdf } from "../support/pdf-fixtures.ts";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 13 research library (EXN-002, ADR-123): add a PDF with citation details, its text read
// in the background, search with results by page, the reader view, a document listed with a
// scene, the file offered only as a download, and trash then permanent deletion. Synthetic
// documents only; each browser project uses its own words so results never collide.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.25.");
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

async function sceneDetails(page: Page) {
  const aside = page.getByRole("complementary", { name: "Scene details" });
  const dialog = page.getByRole("dialog", { name: "Scene details" });
  const show = page.getByRole("button", { name: "Show scene details" });
  await expect(aside.or(dialog).or(show).first()).toBeVisible();
  if (await aside.isVisible()) return aside;
  if (await dialog.isVisible()) return dialog;
  await show.click();
  await expect(dialog).toBeVisible();
  return dialog;
}

test("research: add a PDF, search it by page, read it, list it with a scene, delete it", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name.replace(/[^a-z0-9]/gi, "");
  const word = `beacon${tag.toLowerCase()}`;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Research ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Harbour" });

  // Library → Research: add a three-page PDF; page 2 has no text.
  await page.goto("/");
  // The button stays where it is when the storage bar beside it arrives.
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (arrive = resolve));
  await page.route("**/api/v1/library-assets/storage", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("tab", { name: "Research" }).click();
  const addButton = page.getByRole("button", { name: "Add document" });
  await expect(addButton).toBeVisible();
  const early = await addButton.boundingBox();
  arrive();
  await expect(page.getByRole("meter", { name: "Storage used" })).toBeVisible();
  expect(await addButton.boundingBox()).toEqual(early);
  await page.unroute("**/api/v1/library-assets/storage");
  await addButton.click();
  const add = page.getByRole("dialog", { name: "Add a research document" });
  await add.getByLabel("Document file").setInputFiles({
    name: "logbook.pdf",
    mimeType: "application/pdf",
    buffer: makePdf([
      ["Lighthouse logbook", "The keeper trimmed the wick at dusk."],
      [],
      [`The ${word} was lit for six hours in fog.`],
    ]),
  });
  const title = `Logbook ${tag}`;
  await add.getByLabel("Title").fill(title);
  await add.getByLabel("Author").fill("M. Keeper");
  await add.getByLabel("Year").fill("1888");
  await add.getByLabel("Web address").fill("https://example.org/logbook");
  await expect(add.getByLabel("Use as AI context")).toHaveValue("never");
  await expectAccessible(page);
  await add.getByRole("button", { name: "Add document" }).click();
  await expect(add).toBeHidden();
  const list = page.getByRole("list", { name: "Research documents" });
  const item = list.getByRole("button", { name: new RegExp(title) });
  await expect(item).toBeVisible();
  // The text is read in the background; the list checks again until it's done.
  await expect(item).toContainText("3 pages", { timeout: 30_000 });
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Search finds the passage on page 3; the result opens the reader there.
  await page.getByLabel("Words to find").fill(word);
  await page.getByLabel("Words to find").press("Enter");
  const results = page.getByRole("region", { name: "Search results" });
  await expect(results.getByRole("link", { name: title })).toBeVisible();
  await expect(results.locator("mark").first()).toHaveText(word);
  await expectAccessible(page);
  await results.getByRole("link", { name: "p. 3" }).click();
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(page.getByText("M. Keeper. Logbook")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Page 3" })).toBeVisible();
  await expect(page.getByText(`The ${word} was lit for six hours in fog.`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Page 2" })).toHaveCount(0);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // The file is only ever a download.
  const download = page.getByRole("link", { name: "Download the file" });
  const href = (await download.getAttribute("href")) ?? "";
  expect(href).toMatch(/\/api\/v1\/research-documents\/.+\/original$/);
  const file = await page.request.get(`${E2E_ORIGIN}${href}`);
  expect(file.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect(file.headers()["content-type"]).toBe("application/octet-stream");

  // As AI context (ADR-125): only once the document allows it, and only the passage chosen.
  const documentId = href.split("/").at(-2) ?? "";
  const doc = await api<{ version: number }>(page, "GET", `/research-documents/${documentId}`);
  await api(page, "PATCH", `/research-documents/${documentId}`, {
    expectedVersion: doc.version,
    aiUse: "when_chosen",
  });
  const connectionName = `Test ${tag} research`;
  const connection = await api(page, "POST", "/ai/connections", {
    name: connectionName,
    type: "mock",
  });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);
  await page.goto(`/novels/${novel.id}/workshop`);
  await page.getByRole("tab", { name: "Context preview" }).click();
  const form = page.getByRole("form", { name: "Context preview" });
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await expect(async () => {
    await form.getByRole("button", { name: /^Model/ }).click();
    await expect(picker).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await picker
    .getByRole("group", { name: `All models · ${connectionName}` })
    .getByRole("button", { name: /^Test echo/ })
    .click();
  await expect(picker).toBeHidden();
  await form.getByLabel("Beat", { exact: true }).fill("The lamp is lit.");
  await form.getByText(/^Choose Codex entries, musings and research/).click();
  const passages = form.getByRole("group", { name: "Research passages" });
  await passages.getByPlaceholder("Find research passages").fill(word);
  await passages.getByRole("button", { name: "Find", exact: true }).click();
  await passages.getByRole("checkbox", { name: new RegExp(`${title}, p\\. 3`) }).check();
  await expect(passages.getByRole("list", { name: "Chosen research passages" })).toContainText(
    `${title}, p. 3`,
  );
  await expectAccessible(page);
  await form.getByRole("button", { name: "Preview context" }).click();
  await expect(
    page.getByRole("table", { name: "Sources considered" }).getByRole("row", {
      name: new RegExp(`Research: ${title}, p\\. 3`),
    }),
  ).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // List it with a scene in Write.
  await page.goto(`/novels/${novel.id}/write`);
  let details = await sceneDetails(page);
  await details
    .getByRole("region", { name: /^Research documents for/ })
    .getByRole("button", { name: "Add a document" })
    .click();
  const chooser = page.getByRole("dialog", { name: /^Add a document to/ });
  await chooser.getByRole("button", { name: new RegExp(title) }).click();
  await expect(chooser).toBeHidden();
  details = await sceneDetails(page);
  await expect(
    details
      .getByRole("region", { name: /^Research documents for/ })
      .getByRole("link", { name: title }),
  ).toBeVisible();
  await expectAccessible(page);

  // Back in the library: it lists the scene; trash it, then delete it permanently.
  await page.goto("/");
  await page.getByRole("tab", { name: "Research" }).click();
  await list.getByRole("button", { name: new RegExp(title) }).click();
  const detail = page.getByRole("dialog", { name: title });
  await expect(detail.getByText("Scene: Harbour")).toBeVisible();
  await expectAccessible(page);
  await detail.getByRole("button", { name: "Move to trash" }).click();
  await expect(detail).toBeHidden();
  await page.getByLabel("Show", { exact: true }).selectOption("trash");
  await list.getByRole("button", { name: new RegExp(title) }).click();
  await detail.getByRole("button", { name: "Delete permanently…" }).click();
  const purge = page.getByRole("dialog", { name: "Delete this research document permanently?" });
  await expect(purge.getByRole("list", { name: "Links cleared elsewhere" })).toContainText(
    "Listed with scenes",
  );
  await purge.getByRole("checkbox").check();
  await purge.getByRole("button", { name: "Delete permanently" }).click();
  await expect(purge).toBeHidden();
  await expect(list.getByRole("button", { name: new RegExp(title) })).toHaveCount(0);
  expect(errors).toEqual([]);
});
