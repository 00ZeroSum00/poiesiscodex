import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Review → Checks (REV-008, ADR-149) with the pretend check models: choosing scenes and a model,
// what would be sent, a result with links to both passages, the author's decisions, a check that
// is stopped and goes on, and models that don't answer as asked.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.31.");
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
    clientId: "e2e-checks-seed",
    schemaVersion: 1,
    doc: { type: "doc", content: [paragraph(text)] },
  });
}

/** Two chapters in which the eyes of Ines change colour; one scene is never sent to AI. */
async function story(page: Page, tag: string) {
  const novel = await api(page, "POST", "/novels", { title: `Checks ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const arrival = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Arrival" });
  const later = await api(page, "POST", `/acts/${act.id}/chapters`, {
    title: "Later",
    afterId: arrival.id,
  });
  const scene = async (chapter: Created, title: string, afterId?: string) =>
    api(page, "POST", `/chapters/${chapter.id}/scenes`, { title, ...(afterId ? { afterId } : {}) });
  const lamps = await scene(arrival, "Lamps");
  const rain = await scene(arrival, "Rain", lamps.id);
  const secret = await scene(later, "Secret");
  const night = await scene(later, "Night", secret.id);
  await scene(later, "Unwritten", night.id);
  await write(page, lamps.id, "The lamps were lit. Ines had grey eyes and no patience.");
  await write(page, rain.id, "In the rain Ines had green eyes. Nobody else came.");
  await write(page, secret.id, "SECRET Ines had red eyes.");
  await write(page, night.id, "Ines had brown eyes that night.");
  await api(page, "PATCH", `/scenes/${secret.id}`, {
    expectedVersion: secret.version,
    aiExcluded: true,
  });
  const ines = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: "Ines",
  });
  await api(page, "PATCH", `/codex/entries/${ines.id}`, {
    expectedVersion: ines.version,
    description: { type: "doc", content: [paragraph("Ines has grey eyes. She keeps the light.")] },
  });
  const name = `Checker ${tag}`;
  const connection = await api(page, "POST", "/ai/connections", { name, type: "mock" });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);
  return { novel, rain, connection, name };
}

async function choose(page: Page, connection: string, model: string) {
  await page.getByRole("button", { name: /^Model/ }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker
    .getByRole("group", { name: `All models · ${connection}`, exact: true })
    .getByRole("button", { name: new RegExp(`^Test ${model}`) })
    .click();
  await expect(picker).toBeHidden();
}

const signedIn = async (page: Page) => {
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
};

test("Checks: choose, preview, find, follow both passages, decide", async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const wide = (page.viewportSize()?.width ?? 0) >= 1280;
  const picture = (name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
  await signedIn(page);
  const { novel, rain, name } = await story(page, testInfo.project.name);

  await page.goto(`/novels/${novel.id}/review`);
  await page.getByRole("tab", { name: "Checks" }).click();
  await expect(
    page.getByRole("heading", { name: "Check the story for contradictions" }),
  ).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await picture("checks-first");

  // Nothing is chosen for the author, and nothing starts without a preview.
  await page.getByRole("button", { name: "Preview the check" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Choose a model.");
  await choose(page, name, "check-good");
  await expect(page.getByLabel("Gentle")).toBeChecked();
  await page.getByText("Full speed", { exact: true }).click();
  await page.getByText("Choose scenes", { exact: true }).click();
  const scenes = page.getByRole("group", { name: "Chapters and scenes" });
  await expect(scenes.getByLabel(/^Secret/)).toBeDisabled();
  await expect(scenes.getByLabel(/^Unwritten/)).toBeDisabled();
  await scenes.getByLabel(/^Arrival/).check();
  await expect(scenes.getByRole("status")).toHaveText("2 scenes chosen");
  await scenes.getByLabel("Lamps").uncheck();
  await expect(scenes.getByLabel(/^Arrival/)).toBeChecked({ indeterminate: true });
  await scenes.getByLabel(/^Later/).check();
  await expect(scenes.getByRole("status")).toHaveText("2 scenes chosen");

  await page.getByRole("button", { name: "Preview the check" }).click();
  await expect(page.getByRole("heading", { name: "What will be sent" })).toBeFocused();
  await expect(page.getByText("2 scenes in 2 requests to Test check-good.")).toBeVisible();
  const sent = page.getByRole("list", { name: "Scenes in this check" });
  await sent.getByText("Rain", { exact: false }).first().click();
  await expect(sent.getByText("Codex: Ines").first()).toBeVisible();
  await sent.getByRole("button", { name: /^Show the exact text: .*Rain/ }).click();
  const text = sent.getByLabel("Text sent");
  await expect(text).toContainText("Ines had green eyes");
  await expect(text).toContainText("Ines has grey eyes. She keeps the light.");
  // A later scene, and one that is never sent, are in nothing that is sent.
  await expect(text).not.toContainText("brown");
  await expect(text).not.toContainText("SECRET");
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await picture("checks-preview");

  await page.getByRole("button", { name: "Start the check" }).click();
  await expect(page.getByRole("heading", { name: "Last check" })).toBeVisible({ timeout: 20_000 });
  const findings = page.getByRole("region", { name: "Possible contradictions" });
  const cards = findings.getByRole("listitem");
  await expect(cards.first()).toContainText("Ines had green eyes");
  await expect(cards.first()).toContainText("The model was fairly sure");
  const total = await cards.count();
  expect(total).toBeGreaterThan(2);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await findings.screenshot({ path: testInfo.outputPath("checks-findings.png") });
  if (wide) {
    const { version } = await api(page, "GET", "/me/preferences");
    await api(page, "PATCH", "/me/preferences", { expectedVersion: version, theme: "light" });
    await page.reload();
    await expect(cards).toHaveCount(total);
    await expectAccessible(page);
    await findings.screenshot({ path: testInfo.outputPath("checks-findings-light.png") });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await picture("checks-light");
    const now = await api(page, "GET", "/me/preferences");
    await api(page, "PATCH", "/me/preferences", { expectedVersion: now.version, theme: "dark" });
    await page.reload();
    await expect(cards).toHaveCount(total);
  }

  // The passage is selected in the scene, and Back returns to this tab.
  await cards.first().getByRole("link", { name: "Show in the scene" }).click();
  await expect(page).toHaveURL(/\/write/);
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()), { timeout: 15_000 })
    .toBe("Ines had green eyes");
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Checks" })).toHaveAttribute("aria-selected", "true");
  await expect(cards).toHaveCount(total);

  // The entry a finding quotes opens beside it.
  await cards.filter({ hasText: "In the Codex: Ines" }).first().getByText("Open Ines").click();
  const panel = page.getByRole("complementary").or(page.getByRole("dialog"));
  await expect(panel.filter({ hasText: "She keeps the light." }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto(`/novels/${novel.id}/review?view=checks`);

  // Deciding with the keyboard: the finding leaves the list and the next one has the focus.
  await cards
    .first()
    .getByRole("button", { name: /^Dismiss/ })
    .press("Enter");
  await expect(cards).toHaveCount(total - 1);
  await expect(cards.first()).toBeFocused();
  await expect(findings.getByRole("status").first()).toContainText("Dismissed: “Ines had green");
  await findings.getByRole("button", { name: "Undo" }).click();
  await expect(cards).toHaveCount(total);
  await cards
    .first()
    .getByRole("button", { name: /^Mark resolved/ })
    .click();
  await expect(cards).toHaveCount(total - 1);
  await cards
    .first()
    .getByRole("button", { name: /^To fix/ })
    .click();
  await expect(cards.first().getByText("To fix", { exact: true })).toBeVisible();
  await findings.getByLabel("Show").selectOption("resolved");
  await expect(cards).toHaveCount(1);
  await findings.getByLabel("Show").selectOption("all");
  await findings.getByLabel("Chapter").selectOption({ label: "Later" });
  await expect(cards.first()).toContainText("Ines had brown eyes");
  await findings.getByLabel("The model was").selectOption("certain");
  await expect(findings.getByText("Nothing in your list matches this.")).toBeVisible();

  // Changing the scene is noticed on Refresh; the decisions are still there.
  const { version } = await api(page, "GET", `/scenes/${rain.id}/content`);
  await write(page, rain.id, "In the rain Ines had grey eyes. Nobody else came.", version);
  await findings.getByLabel("The model was").selectOption("");
  await findings.getByLabel("Chapter").selectOption("");
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(findings.getByText(/This may already be solved/).first()).toBeVisible();
  await findings.getByLabel("Show").selectOption("resolved");
  await expect(cards).toHaveCount(1);

  // Removing the check's record leaves the list alone.
  await page.getByRole("button", { name: /^Remove the check of/ }).click();
  await page.getByRole("button", { name: "Remove check" }).click();
  await expect(
    page.getByRole("heading", { name: "Check the story for contradictions" }),
  ).toBeVisible();
  await findings.getByLabel("Show").selectOption("all");
  await expect(cards).toHaveCount(total);
  expect(errors).toEqual([]);
});

test("Checks: stop and go on, and models that don't answer as asked", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  await signedIn(page);
  const { novel, name } = await story(page, `${testInfo.project.name} odd`);
  await page.goto(`/novels/${novel.id}/review?view=checks`);

  const start = async (model: string, gentle = false) => {
    const again = page.getByRole("button", { name: "New check" });
    const picker = page.getByRole("button", { name: /^Model/ });
    await expect(again.or(picker)).toBeVisible();
    if (await again.isVisible()) await again.click();
    await choose(page, name, model);
    if (!gentle) await page.getByText("Full speed", { exact: true }).click();
    await page.getByRole("button", { name: "Preview the check" }).click();
    await page.getByRole("button", { name: "Start the check" }).click();
  };
  const last = (heading: string) => page.getByRole("region", { name: heading, exact: true });

  // Slow and gentle: progress, then stopped by the author, then on to the end.
  await start("check-slow", true);
  await expect(last("Checking").getByRole("progressbar")).toBeVisible();
  await expect(last("Checking").getByText(/^Resting so the graphics card can cool/)).toBeVisible({
    timeout: 15_000,
  });
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("checks-running.png"), fullPage: true });
  await page.getByRole("button", { name: "Stop the check" }).click();
  await expect(last("Stopped")).toContainText("You stopped it.");
  await page.getByRole("button", { name: "Go on", exact: true }).click();
  await expect(last("Last check")).toContainText("added to your list", { timeout: 30_000 });
  const findings = page.getByRole("region", { name: "Possible contradictions" });
  await expect(findings).toBeVisible();

  // Finding them again adds nothing, and says why.
  await start("check-good");
  await expect(last("Last check")).toContainText("already in your list", { timeout: 20_000 });

  // Quotes that aren't in the text are counted, not shown.
  await start("check-misquote");
  await expect(last("Last check")).toContainText("quoted words that are not in your text", {
    timeout: 20_000,
  });
  await expect(findings).not.toContainText("wooden leg");

  // No readable answer: never described as a scene without contradictions.
  await start("check-prose");
  await expect(last("Stopped").or(last("Last check"))).toContainText(
    /this says nothing about your story/,
    { timeout: 20_000 },
  );
  await page.getByText("Result of each scene").first().click();
  const results = page.getByRole("list", { name: "Result of each scene" });
  await expect(results).toContainText("Not checked: the model’s answer could not be read");
  await expect(results).toContainText("Skipped: set to never be sent to AI");
  await expect(results).toContainText("Skipped: not written yet");
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("checks-unreadable.png"), fullPage: true });

  // Every check so far is listed.
  await expect(
    page.getByRole("region", { name: "Checks so far" }).getByRole("button", { name: /^Remove/ }),
  ).toHaveCount(4);
  expect(errors).toEqual([]);
});
