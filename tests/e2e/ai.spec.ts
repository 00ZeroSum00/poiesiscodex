import { MOCK_CHECK_MODELS } from "../../src/server/ai/providers/mock-checks.ts";
import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 7 gate (MP§11 P7): Settings → AI models with the deterministic test provider —
// add a connection, discover models, stream an answer, stop a long one; a provider that is
// down reports why and the writing side carries on; a saved API key never comes back.
// The server runs with AI_MOCK=on and AI_LOCAL_ENDPOINTS=http://127.0.0.1:9 (a closed port).
// Projects share one owner and workspace, so every name carries the project's name.

const FAKE_KEY = "e2e-key-not-real-7f3a9c";

// Its own client address (198.20.x.y) for the per-client sign-in budget.
test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.20.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

async function api(page: Page, method: string, url: string, body?: unknown): Promise<string> {
  const response = await page.request.fetch(`${E2E_ORIGIN}/api/v1${url}`, {
    method,
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  const text = await response.text();
  expect(response.ok(), `${method} ${url}: ${text}`).toBe(true);
  return text;
}

async function openAiTab(page: Page) {
  await page.goto("/settings");
  await page.getByRole("tab", { name: "AI models" }).click();
  await expect(page.getByRole("heading", { name: "AI is optional" })).toBeVisible();
}

async function pick(page: Page, connection: string, model: string) {
  await page.getByRole("button", { name: /^Model/ }).click();
  const dialog = page.getByRole("dialog", { name: "Choose a model" });
  await dialog
    .getByRole("group", { name: `All models · ${connection}` })
    .getByRole("button", { name: new RegExp(`^${model}`) })
    .click();
  await expect(dialog).toBeHidden();
}

test("AI models: discover, stream, stop; a down provider is reported; keys stay hidden", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  const testName = `Test ${tag}`;
  const responses: string[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/api/v1/ai/") && !response.url().endsWith("/stream")) {
      void response
        .text()
        .then((text) => responses.push(text))
        .catch(() => undefined);
    }
  });

  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await openAiTab(page);

  // Add the test provider through the form and discover its models.
  await page.getByRole("button", { name: "Add connection" }).click();
  const add = page.getByRole("dialog", { name: "Add an AI connection" });
  await add.getByLabel("Kind").selectOption("mock");
  await add.getByLabel("Name").fill(testName);
  await add.getByRole("button", { name: "Add connection" }).click();
  await expect(add).toBeHidden();
  const card = page.getByRole("listitem", { name: testName });
  // Four general models, one for each way of answering a story check, and five for search by meaning.
  const models = String(4 + MOCK_CHECK_MODELS.length + 5);
  await card.getByRole("button", { name: "Refresh models" }).click();
  await expect(card.getByRole("status")).toHaveText(`${models} models found (${models} new).`);

  // Stream a short answer.
  await pick(page, testName, "Test echo");
  await expect(page.getByTestId("try-destination")).toContainText("test provider on this server");
  await page.getByLabel("Request").fill("The lighthouse keeper counted gulls at dawn");
  await page.getByRole("button", { name: "Generate" }).click();
  await expect(page.getByTestId("try-status")).toHaveText("Finished");
  await expect(page.getByTestId("try-output")).toHaveText(
    "Echo: The lighthouse keeper counted gulls at dawn",
  );

  // Stop a long answer part-way; what was written stays.
  await pick(page, testName, "Test slow");
  await page.getByRole("button", { name: "Generate" }).click();
  await expect(page.getByTestId("try-output")).toContainText("word2");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByTestId("try-status")).toHaveText("Stopped");
  const partial = await page.getByTestId("try-output").textContent();
  expect(partial).toMatch(/^word1 word2/);
  await page.waitForTimeout(500);
  await expect(page.getByTestId("try-output")).toHaveText(partial ?? "");

  // A provider that is down: the check says why, and writing pages still work.
  const downName = `Down ${tag}`;
  await api(page, "POST", "/ai/connections", {
    name: downName,
    type: "openai_compatible",
    baseUrl: "http://127.0.0.1:9/v1",
    apiKey: FAKE_KEY,
  });
  await openAiTab(page);
  const down = page.getByRole("listitem", { name: downName });
  await expect(down).toContainText("key saved");
  await down.getByRole("button", { name: "Test connection" }).click();
  await expect(down.getByRole("status")).toContainText("The provider could not be reached.");
  await down.getByRole("button", { name: "Refresh models" }).click();
  await expect(down.getByRole("status")).toContainText("could not be reached");

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  // The key never comes back: not in API answers, not in the page.
  const listed = await api(page, "GET", "/ai/connections");
  expect(listed).not.toContain(FAKE_KEY);
  await openAiTab(page);
  await page
    .getByRole("listitem", { name: downName })
    .getByRole("button", { name: "Edit" })
    .click();
  const edit = page.getByRole("dialog", { name: `Edit ${downName}` });
  await expect(edit.getByLabel("API key (optional)")).toHaveValue("");
  expect(await page.content()).not.toContain(FAKE_KEY);
  await edit.getByRole("button", { name: "Cancel" }).click();
  expect(responses.join("\n")).not.toContain(FAKE_KEY);

  // The one 502 is "Refresh models" on the provider that is down (provider_failed), asserted above.
  expect(errors).toEqual([
    "Failed to load resource: the server responded with a status of 502 (Bad Gateway)",
  ]);
});

test("AI models settings are accessible at every width", async ({ page }) => {
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await openAiTab(page);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "Add connection" }).click();
  await expect(page.getByRole("dialog", { name: "Add an AI connection" })).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Model/ }).click();
  await expect(page.getByRole("dialog", { name: "Choose a model" })).toBeVisible();
  await expectAccessible(page);
});
