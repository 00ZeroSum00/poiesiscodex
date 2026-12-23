import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Working tabs (UI-016, ADR-151): open, switch, reorder and close scenes, Codex entries,
// musings and chats; back to the same place in the text; unsaved text while switching, closing
// and without a server; a deleted item closes its tab and says so. A row from 768 px, a list
// below. Synthetic text only.

test.use({
  actionTimeout: 10_000,
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.33.");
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
const LINE = "The tide turned slowly while Mira counted ships along the grey harbour wall. ";

async function seed(page: Page, title: string) {
  const novel = await api(page, "POST", "/novels", { title });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Harbour" });
  const scenes: string[] = [];
  for (const name of ["Dawn", "Noon", "Dusk"]) {
    const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: name });
    await api(page, "PUT", `/scenes/${scene.id}/content`, {
      expectedVersion: 0,
      clientId: "e2e-tabs-seed",
      schemaVersion: 1,
      doc: {
        type: "doc",
        content: Array.from({ length: 40 }, (_, i) =>
          paragraph(`${name} ${String(i + 1)}. ${LINE.repeat(3)}`),
        ),
      },
    });
    scenes.push(scene.id);
  }
  const entry = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: "Mira",
  });
  const musing = await api(page, "POST", `/novels/${novel.id}/snippets`, { title: "Knots" });
  const chat = await api(page, "POST", `/novels/${novel.id}/chat/threads`, { title: "Pilot" });
  return { novelId: novel.id, scenes, entryId: entry.id, musingId: musing.id, chatId: chat.id };
}

const row = (page: Page) => page.getByRole("navigation", { name: "Working tabs" });
const phone = (page: Page) => (page.viewportSize()?.width ?? 0) < 768;
const editorOf = (page: Page, name: string) =>
  page.getByRole("textbox", { name: `Text of ${name}`, exact: true });
const list = (page: Page) => page.getByRole("dialog", { name: "Working tabs" });

async function openList(page: Page) {
  if (phone(page))
    await row(page)
      .getByRole("button", { name: /^\d+ tabs?/ })
      .click();
  else await row(page).getByRole("button", { name: "List of tabs" }).click();
  await expect(list(page)).toBeVisible();
}

/** Opens a tab by its name ("Scene: Dawn"), from the row or the list. */
async function openTab(page: Page, name: string) {
  if (phone(page)) {
    await openList(page);
    await list(page).getByRole("button", { name }).click();
  } else {
    await row(page).getByRole("button", { name, exact: true }).click();
  }
}

/** The names of the tabs, in order. */
async function names(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-tab]")].map((e) => e.textContent.trim()),
  );
}

/** Opens an entry or musing from the resource list and gives it a tab. */
async function keepFromSidebar(page: Page, section: "Codex" | "Musings", name: string) {
  const wide = (page.viewportSize()?.width ?? 0) >= 1024;
  if (!wide) await page.getByRole("button", { name: "Open Codex, Musings and Chats" }).click();
  const area = wide
    ? page.getByTestId("resource-sidebar")
    : page.getByRole("dialog", { name: "Resources" });
  await area.getByRole("tab", { name: section }).click();
  await area.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  // Beside the page it moves to a tab; in the main area it only gets one.
  await page
    .getByRole("button", { name: "Open in a tab" })
    .or(page.locator("[data-panel-main]").getByRole("button", { name: /^Keep this .* in a tab$/ }))
    .click();
}

const column = (page: Page) =>
  page.evaluate(() => {
    let element = document.querySelector("[data-write-column]")?.parentElement ?? null;
    while (element && element.scrollHeight <= element.clientHeight) element = element.parentElement;
    return element?.scrollTop ?? 0;
  });

/** The number of the paragraph at the top of the text column. */
const topLine = (page: Page) =>
  page.evaluate(() => {
    let box = document.querySelector("[data-write-column]")?.parentElement ?? null;
    while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
    const edge = box?.getBoundingClientRect().top ?? 0;
    const line = [...document.querySelectorAll("[data-write-column] p")].find(
      (p) => /^Dawn \d+\./.test(p.textContent) && p.getBoundingClientRect().bottom > edge + 2,
    );
    return Number(/\d+/.exec(line?.textContent ?? "")?.[0] ?? 0);
  });

test("Working tabs: keep, switch, return to the place, reorder, close, delete", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const { novelId, scenes, entryId, chatId } = await seed(page, `Tabs ${testInfo.project.name}`);

  await page.goto(`/novels/${novelId}/write?scene=${scenes[0] ?? ""}`);
  await expect(editorOf(page, "Dawn")).toBeVisible();
  // Nothing changes on screen for an author who uses no tabs.
  await expect(row(page)).toHaveCount(0);

  // Keep the scene, with the cursor far down in it.
  const target = editorOf(page, "Dawn").getByText("Dawn 30.");
  await target.scrollIntoViewIfNeeded();
  await target.click();
  await page.getByRole("button", { name: "Keep this scene in a tab" }).first().click();
  await expect(row(page)).toBeVisible();
  await page.waitForTimeout(700); // places are remembered shortly after a move
  const before = await column(page);
  expect(before).toBeGreaterThan(500);

  await keepFromSidebar(page, "Codex", "Mira");
  await expect(page.getByRole("article", { name: "Codex entry: Mira" })).toBeVisible();
  await expect(editorOf(page, "Dawn")).toBeHidden();
  await page.getByRole("tab", { name: "Research" }).click();
  await keepFromSidebar(page, "Musings", "Knots");
  await expect(page.getByRole("article", { name: "Musing: Knots" })).toBeVisible();

  // The chat, in another workspace.
  await page.goto(`/novels/${novelId}/workshop?chat=${chatId}`);
  await page
    .getByRole("group", { name: "Conversation actions" })
    .getByRole("button", { name: "Keep this chat in a tab" })
    .click();
  await page.getByLabel("Message", { exact: true }).fill("Half a question");

  // Each comes back where it was left.
  await openTab(page, "Codex entry: Mira");
  await expect(page.getByRole("tab", { name: "Research", selected: true })).toBeVisible();
  await openTab(page, "Scene: Dawn");
  await expect(editorOf(page, "Dawn")).toBeVisible();
  await expect.poll(() => column(page), { timeout: 10_000 }).toBeGreaterThan(before - 60);
  expect(Math.abs((await column(page)) - before)).toBeLessThan(60);
  await page.waitForTimeout(1300);
  expect(Math.abs((await column(page)) - before)).toBeLessThan(60);
  await page.keyboard.insertText("RETURNED ");
  await expect(editorOf(page, "Dawn").locator("p", { hasText: "Dawn 30." })).toContainText(
    "RETURNED",
  );
  await page.waitForTimeout(700);
  const line = await topLine(page);
  expect(line).toBeGreaterThan(15);
  await openTab(page, "Chat: Pilot");
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Half a question");

  // In a narrower window the text is longer: the place is still the same words.
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.setViewportSize({ ...size, width: size.width - 60 });
  await openTab(page, "Scene: Dawn");
  await expect(editorOf(page, "Dawn")).toBeVisible();
  await expect.poll(() => topLine(page), { timeout: 10_000 }).toBe(line);
  await openTab(page, "Chat: Pilot");
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await page.setViewportSize(size);

  // The order, a reload, and what the browser stores: ids and places, no text.
  await openList(page);
  await list(page).getByRole("button", { name: "Move Pilot up" }).click();
  await expectAccessible(page);
  await page.screenshot({ path: testInfo.outputPath("tab-list.png") });
  await page.keyboard.press("Escape");
  await expect.poll(() => names(page)).toHaveLength(4);
  const order = await names(page);
  await page.reload();
  await expect.poll(() => names(page)).toEqual(order);
  const stored = await page.evaluate(() =>
    Object.entries(window.localStorage)
      .filter(([key]) => key.startsWith("poiesis.tabs:"))
      .map(([, value]) => String(value))
      .join(),
  );
  expect(stored).toContain(entryId);
  expect(stored).not.toMatch(/Mira|Dawn|Knots|Pilot|tide/);

  if (!phone(page)) {
    // Keyboard and mouse reordering.
    const first = row(page).locator("[data-tab]").first();
    const name = (await names(page))[0] ?? "";
    await first.focus();
    await page.keyboard.press("Control+Shift+ArrowRight");
    await expect.poll(async () => (await names(page))[1]).toBe(name);
    await row(page)
      .locator("li")
      .nth(1)
      .dragTo(row(page).locator("li").nth(0), { targetPosition: { x: 4, y: 16 } });
    await expect.poll(async () => (await names(page))[0]).toBe(name);
  }
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);
  await page.screenshot({ path: testInfo.outputPath("tabs.png") });

  // Closing takes nothing away.
  await openList(page);
  await list(page).getByRole("button", { name: "Close Knots" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => names(page)).toHaveLength(3);
  expect(await api<unknown[]>(page, "GET", `/novels/${novelId}/snippets`)).toHaveLength(1);

  // Deleted elsewhere: the tab closes with a message.
  const entry = await api(page, "GET", `/codex/entries/${entryId}`);
  await api(page, "POST", `/codex/entries/${entryId}/lifecycle`, {
    action: "trash",
    expectedVersion: entry.version,
  });
  // Coming back to this window is when it is noticed.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    page.getByText("“Mira” is in the trash, so its tab is closed").first(),
  ).toBeVisible();
  await expect.poll(() => names(page)).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("Working tabs: unsaved text while switching, closing and without a server", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const { novelId, scenes, entryId, musingId } = await seed(
    page,
    `Unsaved ${testInfo.project.name}`,
  );
  const holds = async (url: string, text: string) => {
    await expect
      .poll(async () => JSON.stringify(await api<unknown>(page, "GET", url)), { timeout: 45_000 })
      .toContain(text);
  };

  await page.goto(`/novels/${novelId}/write?scene=${scenes[0] ?? ""}`);
  await expect(editorOf(page, "Dawn")).toBeVisible();
  await page.getByRole("button", { name: "Keep this scene in a tab" }).first().click();
  await keepFromSidebar(page, "Musings", "Knots");
  await expect(editorOf(page, "Knots")).toBeVisible();
  await keepFromSidebar(page, "Codex", "Mira");
  const description = page.getByRole("textbox", { name: "Description of Mira" });
  await expect(description).toBeVisible();

  // Switching right after typing, before the pause that saves.
  await description.click();
  await page.keyboard.insertText("Counts ships.");
  await openTab(page, "Musing: Knots");
  await editorOf(page, "Knots").click();
  await page.keyboard.insertText("A bowline.");
  await openTab(page, "Scene: Dawn");
  await holds(`/codex/entries/${entryId}`, "Counts ships.");
  await holds(`/snippets/${musingId}`, "A bowline.");

  // The server stops answering: what is typed stays, in every tab.
  await page.route("**/api/v1/**", (route) => route.abort("connectionrefused"));
  const dawn = editorOf(page, "Dawn");
  await dawn.getByText("Dawn 1.").click();
  await page.keyboard.insertText("OFFLINE SCENE ");
  await expect(
    page.getByText("Offline — kept on this device", { exact: true }).first(),
  ).toBeVisible({ timeout: 10_000 });
  // A tab that needs the server says so and leaves the author where they are.
  await openTab(page, "Codex entry: Mira");
  await expect(page.getByText(/this tab can’t open yet/).first()).toBeVisible();
  await expect(dawn).toContainText("OFFLINE SCENE");
  await page.unroute("**/api/v1/**");
  await holds(`/scenes/${scenes[0] ?? ""}/content`, "OFFLINE SCENE");

  // An entry changed without a server: left, reached again, closed, and saved in the end.
  await openTab(page, "Codex entry: Mira");
  await expect(description).toContainText("Counts ships.");
  await page.route("**/api/v1/**", (route) => route.abort("connectionrefused"));
  await description.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" OFFLINE ENTRY");
  await expect(page.getByText(/kept on this device and will be sent again/).first()).toBeVisible({
    timeout: 10_000,
  });
  await openTab(page, "Scene: Dawn");
  await expect(dawn).toBeVisible();
  await openTab(page, "Codex entry: Mira");
  await expect(description).toContainText("OFFLINE ENTRY");
  await page.screenshot({ path: testInfo.outputPath("offline-entry.png") });
  await openTab(page, "Scene: Dawn");
  await openList(page);
  await list(page).getByRole("button", { name: "Close Mira" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => names(page)).toHaveLength(2);
  await page.unroute("**/api/v1/**");
  await holds(`/codex/entries/${entryId}`, "OFFLINE ENTRY");
});
