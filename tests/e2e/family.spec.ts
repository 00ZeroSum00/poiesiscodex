import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 14 family links (EXN-006, ADR-130), P14-06: on a Codex entry's Relations tab, add a
// relation with a family role; the other entry shows the reverse role; a biological cycle is
// refused with the chain named; more than two biological parents shows a warning; the role
// of an existing relation can be changed. Synthetic names only.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.29.");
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

const entryPanel = (page: Page) =>
  page
    .getByRole("complementary", { name: /Codex entry/ })
    .or(page.getByRole("dialog", { name: /Codex entry/ }));

async function openRelations(page: Page, novelId: string, entryId: string) {
  await page.goto(`/novels/${novelId}/write?openEntry=${entryId}`);
  const panel = entryPanel(page);
  await panel.getByRole("tab", { name: "Relations" }).click();
  return panel;
}

/** The relation row naming `role` and the other entry `name`. */
const row = (page: Page, role: string, name: string) =>
  entryPanel(page)
    .getByRole("listitem")
    .filter({ hasText: role })
    .filter({ has: page.getByRole("button", { name: new RegExp(`^${name}\\b`) }) });

async function addFamily(page: Page, entryName: string, role: string) {
  const panel = entryPanel(page);
  await panel.getByLabel("Entry", { exact: true }).selectOption({ label: entryName });
  await panel.getByLabel("Family role", { exact: true }).selectOption({ label: role });
  const add = panel.getByRole("button", { name: "Add relation" });
  await add.click();
  // Done when the form has cleared (added) or an error is shown (refused).
  await expect(add.and(page.locator(":disabled")).or(panel.getByRole("alert"))).toBeVisible();
}

test("family: roles on relations, the reverse view, a refused cycle and a warning", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Family ${tag}` });
  const make = (name: string) =>
    api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name });
  const ada = await make("Ada");
  const ben = await make("Ben");
  const cal = await make("Cal");
  await make("Dee");

  // On Ben: Ada is his biological parent ("Child of" from Ben's side).
  let panel = await openRelations(page, novel.id, ben.id);
  await addFamily(page, "Ada", "Child of");
  await expect(row(page, "Child of", "Ada")).toBeVisible();
  await expect(panel.getByText("One way (from this entry to the other)")).toBeVisible();
  // Ben is the parent of Cal.
  await addFamily(page, "Cal", "Parent of");
  await expect(row(page, "Parent of", "Cal")).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // On Ada, the same link reads the other way round.
  panel = await openRelations(page, novel.id, ada.id);
  await expect(row(page, "Parent of", "Ben")).toBeVisible();

  // Ada as Cal's child would make Ada her own ancestor: refused, with the chain named.
  await addFamily(page, "Cal", "Child of");
  await expect(panel.getByRole("alert")).toContainText("Cal → Ada → Ben → Cal");
  // Adoptive is allowed.
  await addFamily(page, "Cal", "Child of (adoptive or other)");
  await expect(row(page, "Child of (adoptive or other)", "Cal")).toBeVisible();
  // Changing it to biological is refused in the dialog.
  await panel.getByRole("button", { name: "Family role with Cal" }).click();
  const dialog = page.getByRole("dialog", { name: "Family role with Cal" });
  await dialog.getByLabel("Family role", { exact: true }).selectOption({
    label: "Child of",
  });
  await dialog.getByRole("button", { name: "Save role" }).click();
  await expect(dialog.getByRole("alert")).toContainText("their own biological ancestor");
  await expectAccessible(page);
  // Partner instead.
  await dialog.getByLabel("Family role", { exact: true }).selectOption({ label: "Partner of" });
  await dialog.getByRole("button", { name: "Save role" }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, "Partner of", "Cal")).toBeVisible();

  // Cal with three biological parents: allowed, with a warning.
  await openRelations(page, novel.id, ben.id);
  await row(page, "Parent of", "Cal")
    .getByRole("button", { name: /^Cal\b/ })
    .click();
  panel = entryPanel(page);
  await panel.getByRole("tab", { name: "Relations" }).click();
  await addFamily(page, "Dee", "Child of");
  await addFamily(page, "Ada", "Child of");
  await expect(panel.getByRole("alert")).toContainText("already have a family link");
  await make("Eve");
  panel = await openRelations(page, novel.id, cal.id);
  await addFamily(page, "Eve", "Child of");
  await expect(panel.getByText("The child has 3 biological parents.").first()).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test("family: grouped roles with the words each side reads (P17-04)", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Family words ${tag}` });
  const make = (name: string) =>
    api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name });
  const ada = await make("Ada");
  const ben = await make("Ben");
  await make("Cal");

  // On Ben: the picker is grouped; Ben is Ada's son and Ada his mother.
  const panel = await openRelations(page, novel.id, ben.id);
  const roles = panel.getByLabel("Family role", { exact: true });
  for (const group of ["Parents and children", "Siblings", "Partners", "Extended family"])
    await expect(roles.locator(`optgroup[label="${group}"]`)).toHaveCount(1);
  await panel.getByLabel("Entry", { exact: true }).selectOption({ label: "Ada" });
  await roles.selectOption({ label: "Child of" });
  await panel.getByLabel("Ben is", { exact: true }).selectOption({ label: "Son of Ada" });
  await panel.getByLabel("Ada is", { exact: true }).selectOption({ label: "Mother of Ben" });
  await expectAccessible(page);
  await panel.getByRole("button", { name: "Add relation" }).click();
  await expect(row(page, "Son of", "Ada")).toBeVisible();

  // A sibling: both sides choose their word; a cousin has no word choice.
  await panel.getByLabel("Entry", { exact: true }).selectOption({ label: "Cal" });
  await roles.selectOption({ label: "Cousin of" });
  await expect(panel.getByLabel("Ben is", { exact: true })).toHaveCount(0);
  await roles.selectOption({ label: "Half-sibling of" });
  await panel.getByLabel("Ben is", { exact: true }).selectOption({ label: "Half-brother of Cal" });
  await panel.getByLabel("Cal is", { exact: true }).selectOption({ label: "Half-sister of Ben" });
  await panel.getByRole("button", { name: "Add relation" }).click();
  await expect(row(page, "Half-brother of", "Cal")).toBeVisible();

  // On Ada: her side reads “Mother of”; changing the role keeps the words: a stepmother.
  await openRelations(page, novel.id, ada.id);
  await expect(row(page, "Mother of", "Ben")).toBeVisible();
  await entryPanel(page).getByRole("button", { name: "Family role with Ben" }).click();
  const dialog = page.getByRole("dialog", { name: "Family role with Ben" });
  await expect(dialog.getByLabel("Ada is", { exact: true })).toHaveValue("feminine");
  await dialog.getByLabel("Family role", { exact: true }).selectOption({ label: "Step-parent of" });
  await expect(dialog.getByLabel("Ada is", { exact: true }).locator("option:checked")).toHaveText(
    "Stepmother of Ben",
  );
  await dialog.getByRole("button", { name: "Save role" }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, "Stepmother of", "Ben")).toBeVisible();
  await openRelations(page, novel.id, ben.id);
  await expect(row(page, "Stepson of", "Ada")).toBeVisible();
  await expect(row(page, "Half-brother of", "Cal")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});
