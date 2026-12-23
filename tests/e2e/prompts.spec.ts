import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 8 gate (MP§11 P8) in the browser: the Prompts page (copy a built-in, save a new
// version, restore an old one, set a default) and Workshop → Context preview (the manifest
// says why each source is there, the hidden entry is not sent, a run streams a draft).
// The test provider (AI_MOCK=on) answers; nothing real is contacted.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.21.");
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

test("Prompts: copy a built-in, version it, restore, set a default", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectConsoleErrors(page);
  const name = `Harbor beat ${testInfo.project.name}`;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await page.goto("/prompts");
  await expect(page.getByRole("heading", { name: "Prompts", level: 1 })).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // A built-in is read-only; a copy can be changed.
  const nav = page.getByRole("navigation", { name: "Prompts" });
  await nav.getByRole("button", { name: /^Write the beat Built in/ }).click();
  await expect(
    page.getByText("Built-in prompts can’t be changed. Make a copy to edit it."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Make a copy" }).click();
  await expect(
    page.getByRole("heading", { name: "Write the beat (copy)", level: 2 }).first(),
  ).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill(name);
  const request = page.getByLabel("Request (user message)");
  await request.fill(`${await request.inputValue()}\nKeep the harbor quiet.`);
  await page.getByRole("button", { name: "Save new version" }).click();
  await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
  await expect(page.getByText(/version 2$/)).toBeVisible();

  // A broken template is refused with where the problem is.
  await page.getByLabel("Request (user message)").fill("{{#if beat}}open");
  await page.getByRole("button", { name: "Save new version" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "is never closed" })).toContainText(
    "line 1",
  );

  // History: restore version 1 as version 3.
  await page.getByRole("button", { name: "History" }).click();
  const history = page.getByRole("dialog", { name: `History of “${name}”` });
  await expectAccessible(page);
  await history.getByRole("button", { name: "Restore version 1" }).click();
  await expect(page.getByText(/version 3$/)).toBeVisible();
  await expect(page.getByLabel("Request (user message)")).not.toHaveValue(/Keep the harbor quiet/);

  // Defaults.
  await page.getByRole("tab", { name: "Defaults" }).click();
  const beat = page.getByLabel("Scene beat");
  await beat.selectOption({ label: name });
  await expect(page.getByText("Default saved.").first()).toBeVisible();
  await beat.selectOption({ label: "Built-in default" });
  await expect(beat).toHaveValue("");
  await expectAccessible(page);
  expect(errors).toEqual([]);
});

test("Workshop: context preview shows why, hides what is hidden, runs a draft", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  const novel = await api(page, "POST", "/novels", { title: `Workshop ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Arrivals" });
  const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Quay" });
  await api(page, "PUT", `/scenes/${scene.id}/content`, {
    expectedVersion: 0,
    clientId: "e2e-workshop-seed",
    schemaVersion: 1,
    doc: { type: "doc", content: [paragraph("Mira waited for Captain Vell on the quay.")] },
  });
  const mira = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: "Mira",
  });
  await api(page, "PATCH", `/codex/entries/${mira.id}`, {
    expectedVersion: mira.version,
    description: { type: "doc", content: [paragraph("A harbor pilot.")] },
  });
  const vell = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: "Captain Vell",
  });
  await api(page, "PATCH", `/codex/entries/${vell.id}`, {
    expectedVersion: vell.version,
    aiVisibility: "never",
    description: { type: "doc", content: [paragraph("Secretly a smuggler.")] },
  });
  const connectionName = `Test ${tag} workshop`;
  const connection = await api(page, "POST", "/ai/connections", {
    name: connectionName,
    type: "mock",
  });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);

  await page.goto(`/novels/${novel.id}/workshop`);
  // Workshop opens on Chat (Phase 9); the context preview is its second tab.
  await page.getByRole("tab", { name: "Context preview" }).click();
  await expect(page.getByRole("heading", { name: "Workshop", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: /^Model/ }).click();
  const dialog = page.getByRole("dialog", { name: "Choose a model" });
  await dialog
    .getByRole("group", { name: `All models · ${connectionName}` })
    .getByRole("button", { name: /^Test echo/ })
    .click();
  await expect(dialog).toBeHidden();
  await page.getByLabel("Beat", { exact: true }).fill("Mira lights the lamp.");
  await page.getByRole("button", { name: "Preview context" }).click();

  const table = page.getByRole("table", { name: "Sources considered" });
  await expect(
    table.getByRole("row", { name: /Codex: Mira Named in the text Sent/ }),
  ).toBeVisible();
  await expect(table.getByRole("row", { name: /Codex: Captain Vell .* Not sent/ })).toContainText(
    "Hidden from AI.",
  );
  const userMessage = page.getByTestId("message-user");
  await expect(userMessage).toContainText("A harbor pilot.");
  await expect(userMessage).not.toContainText("smuggler");
  await expect(page.getByRole("meter", { name: "Context used" })).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Changing the input clears the preview: a run always follows a fresh one.
  await page.getByLabel("Beat", { exact: true }).fill("Mira lights the lamp at dusk.");
  await expect(page.getByRole("button", { name: "Run" })).toBeHidden();
  await page.getByRole("button", { name: "Preview context" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByRole("heading", { name: "Draft (completed)" })).toBeVisible();
  await expect(page.getByTestId("draft-output")).toContainText("Echo:");
  await expect(
    page.getByText("A draft only: it has not been added to your manuscript or Codex."),
  ).toBeVisible();
  await expectAccessible(page);
  expect(errors).toEqual([]);
});
