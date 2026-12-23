import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 2 gate (MP§11): create two series and a standalone novel; reorder books; update
// covers; archive and restore; switch projects; reload. Runs once per browser × viewport.
// Projects share one owner account, so every title carries the project's name.

async function openNewNovel(page: Page, title: string, series?: string) {
  await page.getByRole("button", { name: "New novel" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New novel" });
  await dialog.getByLabel("Title", { exact: true }).fill(title);
  if (series) await dialog.getByLabel("Series").selectOption({ label: series });
  await dialog.getByRole("button", { name: "Create novel" }).click();
  await expect(dialog).toBeHidden();
}

async function newSeries(page: Page, title: string) {
  await page.getByRole("button", { name: "New series" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New series" });
  await dialog.getByLabel("Series title").fill(title);
  await dialog.getByRole("button", { name: "Create series" }).click();
  await expect(dialog).toBeHidden();
}

/** Picks a menu item with the keyboard (also proves menus work without a mouse). */
async function choose(page: Page, name: string | RegExp) {
  const item = page.getByRole("menuitem", { name });
  await expect(item).toBeVisible();
  await item.press("Enter");
  await expect(item).toBeHidden();
}

async function cardAction(page: Page, title: string, action: string | RegExp) {
  await page.getByRole("button", { name: `Actions for ${title}` }).click();
  await choose(page, action);
}

function switcher(page: Page, title: string) {
  return page.getByRole("button", { name: new RegExp(`^Switch novel\\. Current novel: ${title}`) });
}

/** Resolves when a preferences write has been accepted (a 409 is retried by the app). */
function preferencesSaved(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/me/preferences") &&
      response.request().method() === "PATCH" &&
      response.status() === 200,
  );
}

/** Types a search and waits for its results, so later clicks hit the filtered list. */
async function search(page: Page, text: string) {
  const results = page.waitForResponse(
    (response) =>
      /\/api\/v1\/(novels|series)\?/.test(response.url()) &&
      new URL(response.url()).searchParams.get("q") === text,
  );
  await page.getByRole("searchbox").fill(text);
  await results;
}

test("library and series gate", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  const seriesA = `Ember Crowns ${tag}`;
  const seriesB = `Glasswing ${tag}`;
  const kindling = `Kindling ${tag}`;
  const wildfire = `Wildfire ${tag}`;
  const harbour = `Quiet Harbour ${tag}`;

  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  // View choices are per user and persist, so start from a known tab.
  await page.getByRole("tab", { name: "Novels" }).click();

  // Two series and three novels: two in a series, one standalone.
  await newSeries(page, seriesA);
  await newSeries(page, seriesB);
  await openNewNovel(page, kindling, seriesA);
  await openNewNovel(page, wildfire, seriesA);
  await openNewNovel(page, harbour);

  await search(page, tag);
  for (const title of [kindling, wildfire, harbour]) {
    await expect(page.getByRole("link", { name: title, exact: true })).toBeVisible();
  }
  await expect(page.getByText(`${seriesA} · Book 2 of 2`)).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);

  // View choices persist on the server: list view survives a reload.
  let saved = preferencesSaved(page);
  await page.getByRole("button", { name: "List view" }).click();
  await expect(page.getByRole("button", { name: "List view" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await saved;
  await page.reload();
  await expect(page.getByRole("button", { name: "List view" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Grid view" }).click();

  // Series page: reorder with the keyboard-accessible buttons; the order survives a reload.
  await page.getByRole("tab", { name: "Series" }).click();
  await search(page, seriesA);
  await page.getByRole("link", { name: seriesA, exact: true }).click();
  await expect(page.getByRole("heading", { name: seriesA })).toBeVisible();
  const order = page.getByRole("list", { name: "Books in reading order" });
  await expect(order.getByRole("link")).toHaveText([kindling, wildfire]);
  await page.getByRole("button", { name: `Move ${wildfire} earlier` }).click();
  await expect(order.getByRole("link")).toHaveText([wildfire, kindling]);
  await expect(
    page.getByRole("status").filter({ hasText: `${wildfire} is now book 1 of 2.` }),
  ).toBeAttached();
  await page.reload();
  await expect(order.getByRole("link")).toHaveText([wildfire, kindling]);

  // Book numbers (P17-02): a prequel number for the second book in reading order; the order
  // stays, a number another book has is refused with its name, and empty clears it.
  const kindlingNumber = page.getByRole("textbox", { name: `Book number of ${kindling}` });
  await expect(kindlingNumber).toHaveAttribute("placeholder", "2");
  await kindlingNumber.fill("0.5");
  await kindlingNumber.press("Enter");
  await expect(
    page.getByRole("status").filter({ hasText: `${kindling} is now book 0.5.` }),
  ).toBeAttached();
  await expect(order.locator(`li:has-text("${kindling}")`)).toContainText("Book 0.5 ·");
  await expect(order.getByRole("link")).toHaveText([wildfire, kindling]);
  const wildfireNumber = page.getByRole("textbox", { name: `Book number of ${wildfire}` });
  await wildfireNumber.fill("0.5");
  await wildfireNumber.press("Enter");
  await expect(
    page
      .getByRole("region", { name: /Notifications/ })
      .getByText(`“${kindling}” is already book 0.5 of this series.`),
  ).toBeVisible();
  await expect(wildfireNumber).toHaveValue("");
  await wildfireNumber.fill("1.2.3");
  await wildfireNumber.press("Enter");
  await expect(
    page
      .getByRole("region", { name: /Notifications/ })
      .getByText("A book number must be a number."),
  ).toBeVisible();
  await page.reload();
  await expect(kindlingNumber).toHaveValue("0.5");
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);

  // Open a novel from the series: the project shell.
  await order.getByRole("link", { name: kindling }).click();
  await expect(page).toHaveURL(/\/novels\/[0-9a-f-]+\/plan$/);
  await expect(page.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Start your outline" })).toBeVisible();
  await expect(switcher(page, kindling)).toBeVisible();
  // Its settings show the book number (P17-02), and saving other details keeps it.
  await page.getByRole("link", { name: "Novel settings" }).click();
  const bookNumber = page.getByRole("textbox", { name: "Book number" });
  await expect(bookNumber).toHaveValue("0.5");
  await expect(page.getByText("Book 0.5", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save metadata" }).click();
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(bookNumber).toHaveValue("0.5");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);

  // Workspace navigation: links on wide screens, a menu on narrow ones.
  const narrow = (page.viewportSize()?.width ?? 1440) < 768;
  if (narrow) {
    await page.getByRole("button", { name: /^Workspace: Plan/ }).click();
    await choose(page, "Write");
  } else {
    await page
      .getByRole("navigation", { name: "Workspaces" })
      .getByRole("link", { name: "Write" })
      .click();
  }
  // Write is real since Phase 4 (write.spec.ts); here only the navigation is checked.
  await expect(page).toHaveURL(/\/write(\?|$)/);
  await expect(page.getByRole("toolbar", { name: "Write tools" })).toBeVisible();

  // Resource sidebar: a resizable panel on wide screens, a drawer on narrow ones.
  const wide = (page.viewportSize()?.width ?? 1440) >= 1024;
  if (wide) {
    const separator = page.getByRole("separator", { name: "Resize sidebar" });
    const before = Number(await separator.getAttribute("aria-valuenow"));
    saved = preferencesSaved(page);
    await separator.focus();
    await page.keyboard.press("End");
    await expect(separator).toHaveAttribute("aria-valuenow", "450");
    await page.getByRole("tab", { name: "Musings" }).click();
    await saved;
    await page.reload();
    await expect(page.getByRole("separator", { name: "Resize sidebar" })).toHaveAttribute(
      "aria-valuenow",
      "450",
    );
    await expect(page.getByRole("tab", { name: "Musings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // Put things back for the next project.
    await page.getByRole("separator", { name: "Resize sidebar" }).focus();
    await page.keyboard.press("Home");
    for (let width = 220; width < before; width += 16) await page.keyboard.press("ArrowRight");
    await page.getByRole("tab", { name: "Codex" }).click();
    await page.getByRole("button", { name: "Hide Codex, Musings and Chats" }).click();
    await expect(page.getByTestId("resource-sidebar")).toBeHidden();
    await page.getByRole("button", { name: "Show Codex, Musings and Chats" }).click();
    await expect(page.getByTestId("resource-sidebar")).toBeVisible();
  } else {
    await page.getByRole("button", { name: "Open Codex, Musings and Chats" }).click();
    const drawer = page.getByRole("dialog", { name: "Resources" });
    await drawer.getByRole("tab", { name: "Codex" }).click();
    await expect(drawer.getByLabel("Search the Codex")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  }

  // Switch projects.
  await switcher(page, kindling).click();
  await choose(page, harbour);
  await expect(switcher(page, harbour)).toBeVisible();
  await expect(page).toHaveURL(/\/write$/);

  // Cover: upload a synthetic image, crop it with the sliders, and it survives a reload.
  await page.getByRole("link", { name: "Novel settings" }).click();
  await expect(page.getByRole("heading", { name: "Novel settings" })).toBeVisible();
  await page.getByRole("tab", { name: "Cover" }).click();
  const image = await sharp({
    create: { width: 900, height: 900, channels: 3, background: { r: 47, g: 111, b: 104 } },
  })
    .png()
    .toBuffer();
  await page
    .getByTestId("cover-file")
    .setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: image });
  const crop = page.getByRole("dialog", { name: "Crop the new cover" });
  await expect(crop.getByLabel("Zoom")).toBeVisible();
  await crop.getByLabel("Horizontal position").fill("0");
  await crop.getByLabel("Alt text").fill("A teal block");
  await crop.getByRole("button", { name: "Save cover" }).click();
  await expect(crop).toBeHidden();
  await expect(page.getByRole("img", { name: "A teal block" })).toBeVisible();
  await page.reload();
  await page.getByRole("tab", { name: "Cover" }).click();
  await expect(page.getByRole("img", { name: "A teal block" })).toBeVisible();
  await expectAccessible(page);

  // Metadata edit; the shell's identity follows.
  await page.getByRole("tab", { name: "Metadata" }).click();
  await page.getByLabel("Subtitle").fill("A synthetic subtitle");
  await page.getByRole("button", { name: "Save metadata" }).click();
  await expect(page.locator("footer").getByRole("status")).toHaveText("Saved");
  await expectNoHorizontalOverflow(page);

  // Archive and restore from the library.
  await page
    .getByRole("link", { name: /library/i })
    .first()
    .click();
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Novels" }).click();
  await search(page, tag);
  await cardAction(page, harbour, "Archive");
  await expect(page.getByRole("link", { name: harbour, exact: true })).toBeHidden();
  await page.getByLabel("Show").selectOption("archived");
  await expect(page.getByRole("link", { name: harbour, exact: true })).toBeVisible();
  await cardAction(page, harbour, "Restore from archive");
  await expect(page.getByRole("link", { name: harbour, exact: true })).toBeHidden();
  await page.getByLabel("Show").selectOption("active");
  await expect(page.getByRole("link", { name: harbour, exact: true })).toBeVisible();

  // An empty series goes to the trash and is deleted permanently by typing its title.
  await page.getByRole("tab", { name: "Series" }).click();
  await search(page, seriesB);
  await cardAction(page, seriesB, "Move to trash");
  await page.getByLabel("Show").selectOption("trash");
  await expect(page.locator("main li").getByText(seriesB, { exact: true })).toBeVisible();
  await cardAction(page, seriesB, "Delete permanently…");
  const purge = page.getByRole("dialog", { name: `Delete “${seriesB}” permanently?` });
  await expect(purge.getByRole("button", { name: "Delete permanently" })).toBeDisabled();
  await purge.getByLabel(/Type the title to confirm/).fill(seriesB);
  await purge.getByRole("button", { name: "Delete permanently" }).click();
  await expect(purge).toBeHidden();
  await expect(page.locator("main li").getByText(seriesB, { exact: true })).toBeHidden();
  await expectAccessible(page);

  // A novel that doesn't exist (or belongs to someone else) is a 404 page.
  const missing = await page.goto("/novels/0190a0a0-0000-7000-8000-00000000dead/plan");
  expect(missing?.status()).toBe(404);

  expect(errors).toEqual([]);
});
