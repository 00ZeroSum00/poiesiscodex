import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 14 chronology (EXN-003, ADR-128). P14-01: Novel settings → Calendars: the built-in
// Gregorian calendar is listed; make a calendar with renamed months and a backward era,
// see problems listed before saving, edit it, archive and restore it, delete it.
// P14-03: World → Chronology: add events in Gregorian (BCE range included) and a custom
// calendar; timeline and table agree; moving a scene changes nothing; filters; edit,
// archive, trash, delete; Story time in Write and Events on a Codex entry.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.27.");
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

test("calendars: made, checked, edited, archived and deleted in Novel settings", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Chronology ${tag}` });

  await page.goto(`/novels/${novel.id}/settings`);
  await page.getByRole("tab", { name: "Calendars" }).click();
  const section = page.getByRole("region", { name: "Calendars" });
  const list = section.getByRole("list", { name: "Calendars" });
  await expect(list.getByText("Gregorian", { exact: true })).toBeVisible();

  // A new calendar starts as 12 months of 30 days; make it 3 months and a backward first era.
  await section.getByRole("button", { name: "New calendar" }).click();
  const editor = section.getByRole("form", { name: "New calendar" });
  await editor.getByLabel("Name", { exact: true }).fill("Reckoning of the Vale");
  for (let i = 12; i > 3; i--)
    await editor.getByRole("button", { name: `Remove Month ${String(i)}` }).click();
  await editor.getByLabel("Month 1 name", { exact: true }).fill("Thawmoon");
  await editor.getByLabel("Month 2 name", { exact: true }).fill("Highsun");
  await editor.getByLabel("Days in Highsun", { exact: true }).fill("40");
  await editor.getByLabel("Month 3 name", { exact: true }).fill("Frostfall");
  await editor.getByLabel("Era 1 name", { exact: true }).fill("Before the Founding");
  await editor.getByLabel("Label of Before the Founding", { exact: true }).fill("BF");
  await editor.getByRole("checkbox", { name: "Counts backwards" }).check();

  // Problems are listed and saving waits until they are fixed.
  await expect(
    editor.getByText("“Before the Founding” counts backwards, so another era must follow it."),
  ).toBeVisible();
  await expect(editor.getByRole("button", { name: "Add calendar" })).toBeDisabled();
  await editor.getByRole("button", { name: "Add era" }).click();
  await editor.getByLabel("Era 2 name", { exact: true }).fill("First Age");
  await editor.getByLabel("Label of First Age", { exact: true }).fill("FA");
  await editor.getByLabel("First Age starts in year", { exact: true }).fill("1");
  await editor.getByLabel("Month 3 name", { exact: true }).fill("thawmoon");
  await expect(editor.getByText("Two months are called “thawmoon”.")).toBeVisible();
  await editor.getByLabel("Month 3 name", { exact: true }).fill("Frostfall");
  await expect(
    editor.getByText("100 days a year. Dates look like “1 Thawmoon 1 FA”."),
  ).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await editor.getByRole("button", { name: "Add calendar" }).click();
  await expect(editor).toBeHidden();
  const row = list.getByRole("listitem").filter({ hasText: "Reckoning of the Vale" });
  await expect(row).toContainText(
    "This novel · 3 months, 100 days a year; eras: Before the Founding, First Age",
  );

  // Edit: move a month and rename the calendar.
  await row.getByRole("button", { name: "Edit Reckoning of the Vale" }).click();
  const edit = section.getByRole("form", { name: "Edit “Reckoning of the Vale”" });
  await edit.getByRole("button", { name: "Move Frostfall up" }).click();
  await expect(edit.getByLabel("Month 2 name", { exact: true })).toHaveValue("Frostfall");
  await edit.getByLabel("Name", { exact: true }).fill("Vale reckoning");
  await edit.getByRole("button", { name: "Save calendar" }).click();
  await expect(edit).toBeHidden();
  const renamed = list.getByRole("listitem").filter({ hasText: "Vale reckoning" });
  await expect(renamed).toBeVisible();

  // Stored as shown.
  const stored = await api<{ name: string; months: { name: string }[] }[]>(
    page,
    "GET",
    `/novels/${novel.id}/calendars`,
  );
  expect(stored.map((c) => [c.name, c.months.map((m) => m.name)])).toEqual([
    ["Vale reckoning", ["Thawmoon", "Frostfall", "Highsun"]],
  ]);

  // Archive, restore, delete.
  await renamed.getByRole("button", { name: "Archive Vale reckoning" }).click();
  await expect(renamed.getByText("Archived", { exact: true })).toBeVisible();
  await renamed.getByRole("button", { name: "Restore Vale reckoning" }).click();
  await expect(renamed.getByText("Archived", { exact: true })).toBeHidden();
  await renamed.getByRole("button", { name: "Delete Vale reckoning" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete “Vale reckoning”?" });
  await confirm.getByRole("button", { name: "Delete calendar" }).click();
  // The list is hidden from assistive technology while the dialog is open: wait for it to close.
  await expect(confirm).toBeHidden();
  await expect(list.getByText("Vale reckoning")).toBeHidden();
  await expect(list.getByText("Gregorian", { exact: true })).toBeVisible();
  expect(await api<unknown[]>(page, "GET", `/novels/${novel.id}/calendars`)).toEqual([]);
  expect(errors).toEqual([]);
});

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

/** The labelled fields of one date in the event dialog. */
async function fillDate(
  dialog: ReturnType<Page["getByRole"]>,
  legend: string,
  date: { era?: string; year: string; month?: string; day?: string },
) {
  if (date.era)
    await dialog.getByLabel(`${legend}: era`, { exact: true }).selectOption({ label: date.era });
  await dialog.getByLabel(`${legend}: year`, { exact: true }).fill(date.year);
  if (date.month)
    await dialog
      .getByLabel(`${legend}: month`, { exact: true })
      .selectOption({ label: date.month });
  if (date.day) await dialog.getByLabel(`${legend}: day`, { exact: true }).fill(date.day);
}

test("chronology: events in story-time order, apart from the manuscript; story time on scenes and entries", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Timeline ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const first = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  const second = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Sea" });
  await api(page, "POST", `/chapters/${first.id}/scenes`, { title: "Harbour" });
  const storm = await api<{ id: string; version: number }>(
    page,
    "POST",
    `/chapters/${second.id}/scenes`,
    { title: "Storm" },
  );
  const mira = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: `Mira ${tag}`,
  });
  await api(page, "POST", `/novels/${novel.id}/calendars`, {
    name: "Vale reckoning",
    months: [
      { name: "Thawmoon", days: 30 },
      { name: "Highsun", days: 40 },
    ],
    eras: [{ name: "First Age", label: "FA", startYear: 1, backward: false }],
  });

  // World is in the top bar (a menu on narrow screens) and opens on the Chronology.
  await page.goto(`/novels/${novel.id}/world`);
  await expect(page.getByRole("heading", { name: "Chronology", level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "World tools" })).toBeVisible();
  await expect(page.getByText("No events yet.", { exact: false })).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // A birth, in the Gregorian calendar, approximately, linked to Mira and the Storm scene.
  await page.getByRole("button", { name: "Add event" }).click();
  let dialog = page.getByRole("dialog", { name: "Add an event" });
  await dialog.getByLabel("Title", { exact: true }).fill("Mira is born");
  await dialog.getByLabel("Kind", { exact: true }).selectOption({ label: "Birth" });
  await fillDate(dialog, "Date", { year: "1861", month: "March", day: "12" });
  await dialog
    .getByLabel("How certain", { exact: true })
    .selectOption({ label: "Approximate (c.)" });
  await dialog.getByLabel("Link an entry", { exact: true }).selectOption({ label: `Mira ${tag}` });
  await dialog.getByLabel("Link a scene", { exact: true }).selectOption({ label: "Sea: Storm" });
  await expect(dialog.getByText("Shown as “c. 12 March 1861”.")).toBeVisible();
  // A day the month doesn't have is caught before saving.
  await dialog.getByLabel("Date: day", { exact: true }).fill("32");
  await expect(dialog.getByText("March has 31 days.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add event" })).toBeDisabled();
  await dialog.getByLabel("Date: day", { exact: true }).fill("12");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Add event" }).click();
  await expect(dialog).toBeHidden();

  // An older war, as a range in BCE.
  await page.getByRole("button", { name: "Add event" }).click();
  dialog = page.getByRole("dialog", { name: "Add an event" });
  await dialog.getByLabel("Title", { exact: true }).fill("The long war");
  await fillDate(dialog, "Date", { era: "Before Common Era (BCE)", year: "44" });
  await dialog.getByRole("checkbox", { name: "It lasts a while (a range)" }).check();
  await fillDate(dialog, "Ends", { era: "Before Common Era (BCE)", year: "41" });
  await expect(dialog.getByText("Shown as “44 BCE – 41 BCE”.")).toBeVisible();
  await dialog.getByRole("button", { name: "Add event" }).click();
  await expect(dialog).toBeHidden();

  // An event in the author's own calendar.
  await page.getByRole("button", { name: "Add event" }).click();
  dialog = page.getByRole("dialog", { name: "Add an event" });
  await dialog.getByLabel("Title", { exact: true }).fill("The founding");
  await dialog.getByLabel("Calendar", { exact: true }).selectOption({ label: "Vale reckoning" });
  await fillDate(dialog, "Date", { year: "3", month: "Highsun", day: "40" });
  await expect(dialog.getByText("Shown as “40 Highsun 3 FA”.")).toBeVisible();
  await dialog.getByRole("button", { name: "Add event" }).click();
  await expect(dialog).toBeHidden();

  // Timeline: calendar, then date order; each year a heading.
  const gregorian = page.getByRole("region", { name: "Calendar: Gregorian" });
  await expect(gregorian.getByRole("heading", { name: "44 BCE" })).toBeVisible();
  await expect(gregorian.getByRole("heading", { name: "1861" })).toBeVisible();
  const order = async () => page.locator("main li li span.font-medium").allTextContents();
  await expect.poll(order).toEqual(["The long war", "Mira is born", "The founding"]);
  await expect(
    gregorian.getByRole("list", { name: "Linked to Mira is born" }).getByRole("link", {
      name: "Scene: Storm",
    }),
  ).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Moving the Storm scene to the first chapter changes nothing here (MP§11 P14 gate).
  const moved = await page.request.fetch(`${E2E_ORIGIN}/api/v1/scenes/${storm.id}/move`, {
    method: "POST",
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    data: JSON.stringify({ expectedVersion: storm.version, parentId: first.id, afterId: null }),
  });
  expect(moved.ok()).toBe(true);
  await page.reload();
  await expect.poll(order).toEqual(["The long war", "Mira is born", "The founding"]);

  // Table view: the same events in the same order.
  await page.getByText("Table", { exact: true }).click();
  const table = page.getByRole("table", { name: "Story events in story-time order" });
  await expect(table.getByRole("rowheader")).toHaveText([
    "The long war",
    "Mira is born",
    "The founding",
  ]);
  await expect(table.getByRole("row", { name: /Mira is born/ })).toContainText("c. 12 March 1861");
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await page.getByText("Timeline", { exact: true }).click();

  // Filters.
  await page.getByLabel("Kind", { exact: true }).selectOption({ label: "Birth" });
  await expect.poll(order).toEqual(["Mira is born"]);
  await page.getByLabel("Kind", { exact: true }).selectOption({ label: "All kinds" });
  await page.getByLabel("Calendar", { exact: true }).selectOption({ label: "Vale reckoning" });
  await expect.poll(order).toEqual(["The founding"]);
  await page.getByLabel("Calendar", { exact: true }).selectOption({ label: "All calendars" });
  await expect.poll(order).toHaveLength(3);
  // The Storm scene now sits in the first chapter (moved above).
  await page.getByLabel("Scene", { exact: true }).selectOption({ label: "Shore: Storm" });
  await expect.poll(order).toEqual(["Mira is born"]);
  await page.getByLabel("Scene", { exact: true }).selectOption({ label: "Any scene" });
  await expect.poll(order).toHaveLength(3);

  // Edit, archive, then trash and delete permanently.
  await page.getByRole("button", { name: "Edit The long war" }).click();
  dialog = page.getByRole("dialog", { name: "Edit “The long war”" });
  await dialog.getByLabel("Title", { exact: true }).fill("The Long War");
  await dialog.getByRole("button", { name: "Save event" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "More actions for The Long War" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect.poll(order).toEqual(["Mira is born", "The founding"]);
  await page.getByLabel("Show", { exact: true }).selectOption({ label: "Archived" });
  await expect.poll(order).toEqual(["The Long War"]);
  await page.getByRole("button", { name: "More actions for The Long War" }).click();
  await page.getByRole("menuitem", { name: "Move to the trash" }).click();
  await page.getByLabel("Show", { exact: true }).selectOption({ label: "Trash" });
  await expect.poll(order).toEqual(["The Long War"]);
  await page.getByRole("button", { name: "More actions for The Long War" }).click();
  await page.getByRole("menuitem", { name: "Delete permanently…" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete “The Long War” permanently?" });
  await confirm.getByRole("button", { name: "Delete permanently" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("The trash is empty.")).toBeVisible();

  // Story time in Write: the Storm scene lists its event; add one from the scene.
  await page.goto(`/novels/${novel.id}/write?scene=${storm.id}`);
  let details = await sceneDetails(page);
  const storyTime = details.getByRole("region", { name: "Story time for Storm" });
  await expect(storyTime.getByText("Mira is born")).toBeVisible();
  await storyTime.getByRole("button", { name: "Add an event" }).click();
  dialog = page.getByRole("dialog", { name: "Add an event" });
  await expect(dialog.getByRole("list", { name: "Linked scenes" })).toContainText("Storm");
  await dialog.getByLabel("Title", { exact: true }).fill("The storm breaks");
  await fillDate(dialog, "Date", { year: "1888", month: "October" });
  await dialog.getByRole("button", { name: "Add event" }).click();
  await expect(dialog).toBeHidden();
  details = await sceneDetails(page);
  await expect(
    details.getByRole("region", { name: "Story time for Storm" }).getByText("The storm breaks"),
  ).toBeVisible();
  await expectAccessible(page);

  // Events on the Codex entry.
  await page.goto(`/novels/${novel.id}/world/chronology?openEntry=${mira.id}`);
  const entry = page
    .getByRole("complementary", { name: /Codex entry/ })
    .or(page.getByRole("dialog", { name: /Codex entry/ }));
  await entry.getByRole("tab", { name: "Events" }).click();
  await expect(
    entry.getByRole("region", { name: `Events for Mira ${tag}` }).getByText("Mira is born"),
  ).toBeVisible();
  await expectAccessible(page);
  expect(errors).toEqual([]);
});
