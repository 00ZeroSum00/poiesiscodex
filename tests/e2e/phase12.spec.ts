import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 12 (P12-06): the new screens in a real browser at every size, with axe and no
// sideways scrolling — scene details history and undo (PLN-015), permanent deletion and the
// trash (RVN-007), whole chapters and Codex filters in the chat composer (WSH-003/004),
// a new novel from a saved template (LIB-008) and the Help page (UI-014).

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.26.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

interface Node {
  id: string;
  version: number;
}

async function api<T = Node>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
  const response = await page.request.fetch(`${E2E_ORIGIN}/api/v1${url}`, {
    method,
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  expect(response.ok(), `${method} ${url}: ${await response.text()}`).toBe(true);
  return response.status() === 204 ? (undefined as T) : ((await response.json()) as T);
}

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

interface Structure {
  acts: { title: string; chapters: { title: string; scenes: { id: string; title: string }[] }[] }[];
  labels: { name: string }[];
}

async function sceneTitle(page: Page, novelId: string, sceneId: string) {
  const structure = await api<Structure>(page, "GET", `/novels/${novelId}/structure`);
  return structure.acts
    .flatMap((a) => a.chapters.flatMap((c) => c.scenes))
    .find((s) => s.id === sceneId)?.title;
}

/** The scene details: the side panel when there is room, otherwise its dialog. */
async function sceneDetails(page: Page): Promise<Locator> {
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

test("Phase 12: details history, permanent deletion, chat groups, templates and Help", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  const novel = await api(page, "POST", "/novels", { title: `Phase 12 ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const shore = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  const dunes = await api(page, "POST", `/chapters/${shore.id}/scenes`, { title: "Dunes" });
  await api(page, "POST", `/chapters/${shore.id}/scenes`, { title: "Tideline" });
  const cut = await api(page, "POST", `/chapters/${shore.id}/scenes`, { title: "Cut scene" });
  await api(page, "PUT", `/scenes/${dunes.id}/content`, {
    expectedVersion: 0,
    clientId: "e2e-p12-seed",
    schemaVersion: 1,
    doc: doc("Wind over the dunes."),
  });
  await api(page, "PUT", `/scenes/${cut.id}/content`, {
    expectedVersion: 0,
    clientId: "e2e-p12-seed",
    schemaVersion: 1,
    doc: doc("A scene the author no longer wants."),
  });
  await api(page, "POST", `/novels/${novel.id}/labels`, { name: "Clue", color: "ochre" });
  const mira = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: "Mira Vale",
  });
  await api(page, "POST", `/novels/${novel.id}/codex`, { type: "location", name: "Salt Quay" });
  const stray = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "item",
    name: "Brass key",
  });

  // ---- Scene details history: a title change is listed and can be undone.
  await page.goto(`/novels/${novel.id}/write`);
  let details = await sceneDetails(page);
  await details.getByLabel("Title", { exact: true }).fill("Dunes at dusk");
  await details.getByLabel("Title", { exact: true }).blur();
  await expect
    .poll(async () => (await sceneTitle(page, novel.id, dunes.id)) ?? "")
    .toBe("Dunes at dusk");
  details = await sceneDetails(page);
  await details.getByRole("button", { name: "Details history" }).click();
  const history = page.getByRole("dialog", { name: "Details history" });
  await expect(history).toBeVisible();
  const changes = history.getByRole("list", { name: "Changes, newest first" });
  await expect(changes).toContainText("Dunes");
  await expect(changes).toContainText("Dunes at dusk");
  await expect(history).toContainText("Scene created");
  await expectAccessible(page);
  await history.getByRole("button", { name: "Undo this change" }).first().click();
  await expect(page.getByText("Change undone").first()).toBeVisible();
  await history.getByRole("button", { name: "Close dialog" }).click();
  await expect(history).toBeHidden();
  expect(await sceneTitle(page, novel.id, dunes.id)).toBe("Dunes");

  // ---- Permanent deletion: an archived scene and a trashed entry.
  await api(page, "POST", `/scenes/${cut.id}/lifecycle`, {
    action: "archive",
    expectedVersion: cut.version,
  });
  await api(page, "POST", `/codex/entries/${stray.id}/lifecycle`, {
    action: "trash",
    expectedVersion: stray.version,
  });
  await page.goto(`/novels/${novel.id}/settings`);
  await page.getByRole("tab", { name: "History and storage" }).click();
  const archivedList = page.getByRole("list", { name: "Archived items" });
  await expect(archivedList).toContainText("Cut scene");
  await page.getByRole("button", { name: "Delete Cut scene permanently" }).click();
  const purge = page.getByRole("dialog", { name: "Delete this scene permanently?" });
  await expect(purge).toBeVisible();
  await expect(purge.getByRole("list", { name: "Deleted with it" })).toContainText(/revision/i);
  await expect(purge.getByRole("button", { name: "Delete permanently" })).toBeDisabled();
  await expectAccessible(page);
  await purge.getByRole("checkbox").check();
  await purge.getByRole("button", { name: "Delete permanently" }).click();
  await expect(purge).toBeHidden();
  await expect(page.getByText("Nothing in this novel is archived.")).toBeVisible();
  const trashList = page.getByRole("list", { name: "Items in the trash" });
  await expect(trashList).toContainText("Brass key");
  await trashList.getByRole("button", { name: "Restore Brass key" }).click();
  await expect(page.getByText("The trash is empty.")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // ---- Chat: a whole chapter, and Codex entries found by a filter.
  const connection = await api(page, "POST", "/ai/connections", {
    name: `Test ${tag} p12`,
    type: "mock",
  });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);
  await page.goto(`/novels/${novel.id}/workshop`);
  await expect(page.getByRole("tab", { name: "Chat", exact: true, selected: true })).toBeVisible();
  const composer = page.getByRole("form", { name: "New message" });
  await composer.getByText("Context and model").click();
  await composer
    .getByLabel("Add a whole chapter or act")
    .selectOption({ label: "Chapter: Shore (2 scenes)" });
  await expect(composer.getByRole("group", { name: "Scenes to include (2)" })).toBeVisible();
  await composer.getByLabel("Name or alias").fill("mira");
  await composer.getByRole("button", { name: "Choose all 1 shown" }).click();
  await expect(composer.getByRole("group", { name: "Codex entries to include (1)" })).toBeVisible();
  await expect(composer.getByRole("checkbox", { name: "Mira Vale" })).toBeChecked();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  expect(mira.id).toBeTruthy();

  // ---- A new novel from a template saved with this novel's labels and defaults.
  const template = await api<{ id: string; name: string }>(page, "POST", "/templates", {
    name: `Coast ${tag}`,
    fromNovelId: novel.id,
    includeSetup: true,
  });
  await page.goto("/");
  await page.getByRole("button", { name: "New novel" }).first().click();
  const create = page.getByRole("dialog", { name: "New novel" });
  await create.getByLabel("Title", { exact: true }).fill(`From template ${tag}`);
  await create.getByLabel("Start from").selectOption({ label: template.name });
  await expect(create).toContainText("No manuscript text or Codex entries.");
  await expectAccessible(page);
  await create.getByRole("button", { name: "Create novel" }).click();
  await expect(create).toBeHidden();
  const page1 = await api<{ items: { id: string; title: string }[] }>(
    page,
    "GET",
    "/novels?limit=200",
  );
  const made = page1.items.find((item) => item.title === `From template ${tag}`);
  expect(made).toBeDefined();
  const structure = await api<Structure>(page, "GET", `/novels/${made?.id ?? ""}/structure`);
  expect(structure.acts.map((a) => a.title)).toEqual(["Act One"]);
  expect(structure.acts[0]?.chapters.map((c) => c.title)).toEqual(["Shore"]);
  expect(structure.labels.map((l) => l.name)).toContain("Clue");

  // ---- The library's Prompts tab is the prompt library (it showed a Phase 2 placeholder).
  await page.goto("/");
  await page.getByRole("tab", { name: "Prompts" }).click();
  const promptNav = page.getByRole("navigation", { name: "Prompts" });
  await expect(promptNav.getByRole("button", { name: /^Write the beat Built in/ })).toBeVisible();
  await expect(page.getByText(/arrive in Phase/i)).toHaveCount(0);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await page.getByRole("tab", { name: "Novels" }).click();

  // ---- Help: searchable, readable at every size.
  // In the main navigation on wider screens; in the Account menu on a phone.
  const helpLink = page.getByRole("navigation", { name: "Main" }).getByRole("link", {
    name: "Help",
  });
  if (await helpLink.isVisible()) await helpLink.click();
  else {
    await page.getByRole("button", { name: "Account" }).click();
    await page.getByRole("menuitem", { name: "Help" }).click();
  }
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.getByRole("heading", { name: "Help", level: 1 })).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await page.getByLabel("Search help").fill("permanently");
  const contents = page.getByRole("navigation", { name: "Help contents" });
  await expect(contents.getByRole("link")).not.toHaveCount(0);
  await expect(page.getByRole("main")).toContainText(/permanently/i);
  await page.getByLabel("Search help").fill("zzzz-nothing-matches");
  await expect(page.getByRole("main")).toContainText("Nothing in the guide matches");

  expect(errors).toEqual([]);
});
