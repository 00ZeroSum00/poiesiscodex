import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 14 family trees (EXN-006, ADR-130), P14-08: World → Family trees shows a person's
// ancestors and descendants with partners and life years; adoptive links are drawn
// differently; the indented list holds the same people; problems are listed; a role changed
// in the entry panel shows at once. Synthetic names only.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.31.");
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

const tree = (page: Page) => page.getByRole("group", { name: /^Family tree of / });
const card = (page: Page, name: string) =>
  tree(page).getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

/** The chosen person's heading (the entry panel has a heading of its own). */
const chosen = (page: Page, name: string) =>
  page.getByRole("main").getByRole("heading", { name, level: 2, exact: true });

/** Names on the cards of the drawing, sorted. */
async function treeNames(page: Page): Promise<string[]> {
  const labels = await tree(page)
    .locator("[data-person]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
  return labels.map((l) => l.split(",")[0] ?? "").sort();
}

/** Names in the indented lists plus the chosen person, sorted. */
async function listNames(page: Page, chosen: string): Promise<string[]> {
  const names = await page
    .locator(
      "section[aria-labelledby=family-ancestors], section[aria-labelledby=family-descendants]",
    )
    .getByRole("button")
    .allInnerTexts();
  return [chosen, ...names].sort();
}

async function setView(page: Page, view: "Tree" | "List") {
  await page.getByRole("group", { name: "View" }).getByText(view, { exact: true }).click();
}

test("family trees: ancestors and descendants, list, problems and live changes", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", `/novels`, { title: `Family trees ${tag}` });
  const make = (name: string) =>
    api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name });
  const relate = (from: string, to: string, family: string) =>
    api(page, "POST", `/codex/entries/${from}/relations`, { targetId: to, family });
  const [gran, mum, dad, kid, baby, ward, xan, yra, zed] = [
    await make("Gran"),
    await make("Mum"),
    await make("Dad"),
    await make("Kid"),
    await make("Baby"),
    await make("Ward"),
    await make("Xan"),
    await make("Yra"),
    await make("Zed"),
  ];
  await relate(gran.id, mum.id, "parent_biological");
  await relate(mum.id, kid.id, "parent_biological");
  await relate(dad.id, kid.id, "parent_biological");
  await relate(mum.id, dad.id, "partner");
  await relate(kid.id, baby.id, "parent_biological");
  const adoption = await api<{ id: string; version: number }>(
    page,
    "POST",
    `/codex/entries/${mum.id}/relations`,
    { targetId: ward.id, family: "parent_other" },
  );
  // A loop through an adoptive link: allowed, but listed.
  await relate(xan.id, yra.id, "parent_biological");
  await relate(yra.id, zed.id, "parent_biological");
  await relate(zed.id, xan.id, "parent_other");
  for (const [kind, year] of [
    ["birth", 1850],
    ["death", 1910],
  ] as const)
    await api(page, "POST", `/novels/${novel.id}/events`, {
      title: `Mum ${kind}`,
      kind,
      start: { year },
      entryIds: [mum.id],
    });

  await page.goto(`/novels/${novel.id}/world/family?person=${kid.id}`);
  await expect(page.getByRole("heading", { name: "Family trees", level: 1 })).toBeVisible();
  await expect(chosen(page, "Kid")).toBeVisible();
  await expect(treeNames(page)).resolves.toEqual(["Baby", "Dad", "Gran", "Kid", "Mum"]);
  await expect(card(page, "Mum")).toHaveAttribute(
    "aria-label",
    "Mum, 1850 – 1910, partner of Dad, biological parent of Kid, show their tree",
  );
  // Problems in the data are listed.
  const problems = page.getByRole("region", { name: "Problems in the family links" });
  await expect(problems).toContainText(
    "Ancestry loop through adoptive or other parents: Xan → Yra → Zed → Xan.",
  );
  await page.screenshot({ path: testInfo.outputPath("family.png"), fullPage: true });
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Choosing Mum: her mother above, her children below, the adoptive link dashed.
  await card(page, "Mum").click();
  await expect(chosen(page, "Mum")).toBeVisible();
  await expect(treeNames(page)).resolves.toEqual(["Baby", "Gran", "Kid", "Mum", "Ward"]);
  await expect(card(page, "Ward")).toHaveAttribute(
    "aria-label",
    /^Ward, adoptive or other child of Mum,/,
  );
  await expect(tree(page).locator('[data-link="parent_other"]')).toHaveCount(1);

  // The list holds the same people.
  const drawn = await treeNames(page);
  await setView(page, "List");
  await expect(page.getByRole("list", { name: "Children of Mum" })).toBeVisible();
  expect(await listNames(page, "Mum")).toEqual(drawn);
  await expect(page.getByRole("list", { name: "Children of Kid" })).toContainText(
    "Baby — child (biological)",
  );
  await expect(page.getByRole("list", { name: "Children of Mum" })).toContainText(
    "Ward — child (adoptive or other)",
  );
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // One generation: Kid's children are not shown, and the list says so.
  await page.getByLabel("Generations each way").selectOption("1");
  await expect(page.getByRole("list", { name: "Children of Mum" })).toContainText(
    "Kid — child (biological) (more generations not shown)",
  );
  await expect(page.getByRole("list", { name: "Children of Mum" })).toContainText(
    "(more generations not shown)",
  );
  await page.getByLabel("Generations each way").selectOption("3");
  await setView(page, "Tree");

  // A problem's button shows that person's tree.
  await problems.getByRole("button", { name: "Show the tree of Xan" }).click();
  await expect(chosen(page, "Xan")).toBeVisible();
  await expect(card(page, "Xan").first()).toBeVisible();

  // Changing Ward's role in the entry panel redraws the tree at once.
  await page.getByLabel("Person").selectOption({ label: "Mum" });
  await page.getByRole("button", { name: "Open Mum in the Codex" }).click();
  const panel = entryPanel(page);
  await expect(panel.getByRole("heading", { name: "Mum" })).toBeVisible();
  await panel.getByRole("tab", { name: "Relations" }).click();
  await panel.getByRole("button", { name: "Family role with Ward" }).click();
  const dialog = page.getByRole("dialog", { name: "Family role with Ward" });
  await dialog.getByLabel("Family role", { exact: true }).selectOption({ label: "Parent of" });
  await dialog.getByRole("button", { name: "Save role" }).click();
  await expect(dialog).toBeHidden();
  const frame = page.getByTestId("family-frame");
  await expect(frame.locator("[data-link]")).toHaveCount(4);
  await expect(frame.locator('[data-link="parent_other"]')).toHaveCount(0);
  // (By id: on a narrow screen the panel is a dialog that hides the page from role queries.)
  await expect(frame.locator(`[data-person="${ward.id}"]`)).toHaveAttribute(
    "aria-label",
    /^Ward, biological child of Mum,/,
  );
  expect(adoption.version).toBe(1);

  // The Relations tab links to the tree.
  await panel.getByRole("link", { name: "Show family tree" }).click();
  await expect(page).toHaveURL(new RegExp(`/world/family\\?person=${mum.id}`));
  await expect(chosen(page, "Mum")).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test("family trees: siblings beside the person, partner status, step-parents and other relatives (P17-04)", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", `/novels`, { title: `Kin ${tag}` });
  const make = (name: string) =>
    api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name });
  const relate = (
    from: string,
    to: string,
    family: string,
    word = "neutral",
    otherWord = "neutral",
  ) =>
    api(page, "POST", `/codex/entries/${from}/relations`, {
      targetId: to,
      family,
      word,
      otherWord,
    });
  const names = ["Ada", "Mum", "Gus", "Cal", "Dee", "Ben", "Eli", "Fen", "Hal", "Ivy"];
  const people: Record<string, { id: string }> = {};
  for (const name of names) people[name] = await make(name);
  const id = (name: string) => people[name]?.id ?? "";
  await relate(id("Ada"), id("Mum"), "child_biological", "feminine", "feminine");
  await relate(id("Ada"), id("Gus"), "child_step", "feminine", "masculine");
  await relate(id("Ada"), id("Cal"), "sibling", "feminine", "masculine");
  await relate(id("Ada"), id("Dee"), "half_sibling", "feminine", "feminine");
  await relate(id("Ada"), id("Ben"), "step_sibling", "feminine", "masculine");
  await relate(id("Ada"), id("Eli"), "married", "feminine", "masculine");
  await relate(id("Ada"), id("Fen"), "divorced", "feminine", "masculine");
  await relate(id("Ada"), id("Hal"), "grandchild", "feminine", "masculine");
  await relate(id("Ada"), id("Ivy"), "cousin");

  await page.goto(`/novels/${novel.id}/world/family?person=${id("Ada")}`);
  await expect(chosen(page, "Ada")).toBeVisible();
  // Siblings beside Ada, each saying how they are related; step-parent above, dashed.
  await expect(card(page, "Cal")).toHaveAccessibleName(/brother of Ada/);
  await expect(card(page, "Dee")).toHaveAccessibleName(/half-sister of Ada/);
  await expect(card(page, "Ben")).toHaveAccessibleName(/stepbrother of Ada/);
  await expect(card(page, "Gus")).toHaveAccessibleName(/step parent of Ada/);
  // A sibling's card shows their tree (only the chosen person's card opens the Codex).
  await expect(card(page, "Cal")).toHaveAccessibleName(/show their tree$/);
  await expect(tree(page).locator('[data-link="parent_step"]')).toHaveCount(1);
  await expect(tree(page).locator('[data-link="half_sibling"]')).toHaveCount(1);
  // Partners with their status, on the card and beside the name.
  await expect(card(page, "Ada")).toHaveAccessibleName(/wife of Eli, ex-wife of Fen/);
  const person = page.getByRole("region", { name: "Ada" });
  await expect(person).toContainText("Partners: wife of Eli, ex-wife of Fen");
  await expect(person).toContainText(
    "Siblings: sister of Cal, half-sister of Dee, stepsister of Ben",
  );
  // Relatives entered directly are listed, not placed.
  const others = page.getByRole("list", { name: "Other relatives of Ada" });
  await expect(others.getByRole("listitem")).toHaveText([
    "Ada is cousin of Ivy",
    "Ada is granddaughter of Hal",
  ]);
  await expect(card(page, "Hal")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Legend" })).toContainText(
    "Step-parent and stepchild",
  );
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await others.getByRole("button", { name: "Hal" }).click();
  await expect(chosen(page, "Hal")).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Other relatives of Hal" }).getByRole("listitem"),
  ).toHaveText(["Hal is grandfather of Ada"]);
  expect(errors).toEqual([]);
});
