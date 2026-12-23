import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 13 Personas (PRM-015/016, ADR-121): Settings → AI models → Personas (make one, give
// a built-in a preferred model, archive); the Persona dropdown in Write's AI dialog (model
// switched to the preferred one, or a notice and the model kept), the Workshop chat composer
// and the context preview (manifest row). The test provider (AI_MOCK=on) answers.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.23.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

interface Created {
  id: string;
  version: number;
}
interface Persona {
  id: string;
  name: string;
  preferenceVersion: number;
  model: { id: string } | null;
}
interface Model {
  id: string;
  modelId: string;
  connectionId: string;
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

const COP = "builtin:continuity-cop";

/** Every browser project shares the workspace: clear the Continuity Cop's model if set. */
async function clearCop(page: Page) {
  const cop = (await api<Persona[]>(page, "GET", "/ai/personas")).find((p) => p.id === COP);
  if (cop?.model)
    await api(page, "PUT", "/ai/personas/model", {
      personaId: COP,
      modelId: null,
      expectedVersion: cop.preferenceVersion,
    });
}

async function pickModel(page: Page, scope: Page | ReturnType<Page["getByRole"]>, name: string) {
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await expect(async () => {
    await scope.getByRole("button", { name: /^Model/ }).click();
    await expect(picker).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await picker
    .getByRole("group", { name: `All models · ${name}` })
    .getByRole("button", { name: /^Test slow/ })
    .click();
  await expect(picker).toBeHidden();
}

test("personas: made in Settings, chosen in Write, chat and the context preview", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await clearCop(page);
  const novel = await api(page, "POST", "/novels", { title: `Personas ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Quay" });
  const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Lamps" });
  await api(page, "PUT", `/scenes/${scene.id}/content`, {
    expectedVersion: 0,
    clientId: "e2e-persona-seed",
    schemaVersion: 1,
    doc: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Nell counted the lamps." }] },
        { type: "sceneBeat", attrs: { id: "beat-persona", instruction: "The tide turns." } },
      ],
    },
  });
  const connectionName = `Test ${tag} personas`;
  const connection = await api(page, "POST", "/ai/connections", {
    name: connectionName,
    type: "mock",
  });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);
  const models = await api<Model[]>(page, "GET", "/ai/models");
  const echo = models.find((m) => m.connectionId === connection.id && m.modelId === "echo");
  expect(echo).toBeDefined();

  // Settings → AI models → Personas: make one; give Continuity Cop a preferred model.
  await page.goto("/settings");
  await page.getByRole("tab", { name: "AI models" }).click();
  const section = page.getByRole("region", { name: "Personas" });
  await expect(section.getByRole("heading", { name: "Continuity Cop" })).toBeVisible();
  const ownName = `Harbour voice ${tag}`;
  await section.getByRole("button", { name: "New persona" }).click();
  const editor = page.getByRole("dialog", { name: "New persona" });
  await editor.getByLabel("Name").fill(ownName);
  await editor.getByLabel("Instructions").fill(`You speak as the harbourmaster. HARBOUR-${tag}.`);
  await expectAccessible(page);
  await editor.getByRole("button", { name: "Save persona" }).click();
  await expect(editor).toBeHidden();
  await expect(section.getByRole("heading", { name: ownName })).toBeVisible();
  await section
    .getByLabel("Preferred model for Continuity Cop")
    .selectOption({ label: `Test echo · ${connectionName}` });
  await expect
    .poll(
      async () =>
        (await api<Persona[]>(page, "GET", "/ai/personas")).find((p) => p.id === COP)?.model?.id,
    )
    .toBe(echo?.id);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Write: choosing the persona switches to its model and the persona is what is sent.
  await page.goto(`/novels/${novel.id}/write?scene=${scene.id}`);
  await expect(page.getByRole("textbox", { name: /^Text of/ })).toContainText("Nell counted");
  await page.getByRole("button", { name: "Write this beat with AI" }).click();
  const dialog = page.getByRole("dialog", { name: /with AI/ });
  await pickModel(page, dialog, connectionName);
  await dialog.getByLabel("Persona", { exact: true }).selectOption(COP);
  await expect(dialog.getByRole("status").filter({ hasText: "Model switched" })).toHaveText(
    "Model switched to Test echo for Continuity Cop.",
  );
  await dialog.getByRole("button", { name: /^Preview/ }).click();
  await expect(dialog.getByText(/sources · about .*Continuity Cop/)).toBeVisible();
  await dialog.getByText("Show exactly what will be sent").click();
  await expect(dialog.getByTestId("message-system")).toContainText("strict continuity checker");
  await expect(
    dialog.getByRole("table", { name: "Sources considered" }).getByRole("row", {
      name: /Persona: Continuity Cop/,
    }),
  ).toBeVisible();
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Generate" }).click();
  await expect(dialog.getByTestId("ai-draft-output")).toContainText("Echo:");
  await dialog.getByRole("button", { name: "Dismiss" }).click();
  await expect(dialog).toBeHidden();

  // The preferred model turned off: a notice says why, and the current model is kept.
  const current = (await api<Model[]>(page, "GET", "/ai/models")).find((m) => m.id === echo?.id);
  await api(page, "PATCH", `/ai/models/${echo?.id ?? ""}`, {
    expectedVersion: current?.version,
    enabled: false,
  });
  await page.getByRole("button", { name: "Write this beat with AI" }).click();
  await pickModel(page, dialog, connectionName);
  // Remembered for this action; choose it again to see the notice.
  await expect(dialog.getByLabel("Persona", { exact: true })).toHaveValue(COP);
  await dialog.getByLabel("Persona", { exact: true }).selectOption("");
  await dialog.getByLabel("Persona", { exact: true }).selectOption(COP);
  await expect(dialog.getByRole("status").filter({ hasText: "can't be used" })).toHaveText(
    "Continuity Cop is set to use Test echo, which can't be used now: The model is turned off in AI models. Keeping Test slow.",
  );
  await expect(dialog.getByRole("button", { name: /^Model Test slow/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Workshop chat: the composer's Persona dropdown.
  await page.goto(`/novels/${novel.id}/workshop`);
  const composer = page.getByRole("form", { name: "New message" });
  await composer
    .getByLabel("Persona", { exact: true })
    .selectOption({ label: `${ownName} (All novels)` });
  await composer.getByText("Context and model").click();
  await pickModel(page, composer, connectionName);
  await composer.getByLabel("Message").fill("Who keeps the lamps?");
  await composer.getByRole("button", { name: "Preview and send" }).click();
  await expect(composer.getByText("Ready to send")).toBeVisible();
  await expect(composer.getByText(new RegExp(`Test slow \\(local\\) · ${ownName}`))).toBeVisible();
  await composer.getByText("Show exactly what will be sent").click();
  await expect(composer.getByTestId("message-system")).toContainText(`HARBOUR-${tag}`);
  await expectAccessible(page);

  // Context preview: the persona is a row of the manifest.
  await page.getByRole("tab", { name: "Context preview" }).click();
  await page.getByLabel("Persona", { exact: true }).selectOption(COP);
  await page.getByLabel("Beat", { exact: true }).fill("The tide turns.");
  await page.getByRole("button", { name: "Preview context" }).click();
  await expect(
    page.getByRole("table", { name: "Sources considered" }).getByRole("row", {
      name: /Persona: Continuity Cop/,
    }),
  ).toBeVisible();
  await expect(
    page.getByText(/Persona: Continuity Cop \(in place of Writing partner\)/),
  ).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Archive the persona made here; it is no longer offered.
  await page.goto("/settings");
  await page.getByRole("tab", { name: "AI models" }).click();
  await section.getByRole("button", { name: `Archive ${ownName}` }).click();
  await page
    .getByRole("dialog", { name: `Archive ${ownName}?` })
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(section.getByRole("heading", { name: ownName })).toBeHidden();
  await clearCop(page);
  expect(errors).toEqual([]);
});
