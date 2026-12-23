import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 9 in the editor (AIW-001…009): write a beat with AI and insert it (checkpoint first,
// Undo works), rephrase a selection and replace it, a failed or stopped run leaves the scene
// unchanged, and an undecided draft is offered again after a reload. The test provider
// (AI_MOCK=on) answers; nothing real is contacted.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.22.");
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

async function setup(page: Page, tag: string) {
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `AI writing ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Light" });
  const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Stairs" });
  await api(page, "PUT", `/scenes/${scene.id}/content`, {
    expectedVersion: 0,
    clientId: "e2e-writeai-seed",
    schemaVersion: 1,
    doc: {
      type: "doc",
      content: [
        paragraph("Nell climbed the lighthouse stairs."),
        {
          type: "sceneBeat",
          attrs: { id: "beat-e2e", instruction: "She finds the keeper's log." },
        },
        paragraph("The lamp turned above her."),
      ],
    },
  });
  const connectionName = `Test ${tag} writing`;
  const connection = await api(page, "POST", "/ai/connections", {
    name: connectionName,
    type: "mock",
  });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);
  await page.goto(`/novels/${novel.id}/write?scene=${scene.id}`);
  const editor = page.getByRole("textbox", { name: /^Text of/ });
  await expect(editor).toContainText("Nell climbed the lighthouse stairs.");
  return { novel, scene, editor, connectionName };
}

async function chooseModel(page: Page, connectionName: string, model: string) {
  const dialog = page.getByRole("dialog", { name: /with AI|AI draft waiting/ });
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  // The dialog may start a preview with a remembered model; a re-render can swallow the
  // first click under load (seen once on webkit-390), so open the picker until it shows.
  await expect(async () => {
    await dialog.getByRole("button", { name: /^Model/ }).click();
    await expect(picker).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await picker
    .getByRole("group", { name: `All models · ${connectionName}` })
    .getByRole("button", { name: new RegExp(`^Test ${model}`) })
    .click();
  await expect(picker).toBeHidden();
  await dialog.getByRole("button", { name: /^Preview/ }).click();
  await expect(dialog.getByText(/sources · about/)).toBeVisible();
  return dialog;
}

async function savedText(page: Page, sceneId: string): Promise<string> {
  const content = await api<{ doc: unknown }>(page, "GET", `/scenes/${sceneId}/content`);
  return JSON.stringify(content.doc);
}

test("a beat drafted with AI is previewed, inserted after a checkpoint, and undoable", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const { scene, editor, connectionName } = await setup(page, `${testInfo.project.name} beat`);

  await page.getByRole("button", { name: "Write this beat with AI" }).click();
  const dialog = await chooseModel(page, connectionName, "echo");
  await dialog.getByText("Show exactly what will be sent").click();
  await expect(dialog.getByTestId("message-user")).toContainText("She finds the keeper's log.");
  await expect(dialog.getByTestId("message-user")).not.toContainText("The lamp turned");
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await dialog.getByRole("button", { name: "Generate" }).click();
  await expect(dialog.getByTestId("ai-draft-output")).toContainText("Echo:");
  await expect(dialog.getByRole("button", { name: "Insert after beat" })).toBeEnabled();
  await expectAccessible(page);
  // New names in the draft are offered for the Codex, reviewed first (AIW-007).
  await expect(dialog.getByText(/^Names not in the Codex: .*Nell/)).toBeVisible();
  await dialog.getByRole("button", { name: "Add to Codex…" }).click();
  const proposals = page.getByRole("dialog", { name: "Extract from text" });
  const nell = proposals.getByLabel("Add “Nell”");
  await expect(nell).not.toBeChecked();
  await nell.check();
  await proposals
    .getByRole("listitem", { name: "Nell" })
    .getByLabel("Type")
    .selectOption("character");
  await proposals.getByRole("button", { name: "Add 1 entry" }).click();
  await expect(proposals).toBeHidden();
  await expect(dialog.getByText(/^Names not in the Codex: .*Nell/)).toBeHidden();
  // Nothing has changed yet.
  expect(await savedText(page, scene.id)).not.toContain("Echo:");
  await dialog.getByRole("button", { name: "Insert after beat" }).click();
  await expect(dialog).toBeHidden();
  await expect(editor).toContainText("Echo:");
  await expect.poll(() => savedText(page, scene.id), { timeout: 15_000 }).toContain("Echo:");
  const revisions = await api<{ reason: string }[]>(page, "GET", `/scenes/${scene.id}/revisions`);
  expect(revisions.map((r) => r.reason)).toContain("before_ai");

  // Undo removes it like any edit.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).not.toContainText("Echo:");
  await expect(editor).toContainText("Nell climbed the lighthouse stairs.");

  // A summary draft replaces the summary only when chosen (details panel: wide screens).
  if ((page.viewportSize()?.width ?? 0) >= 1280) {
    await page.getByRole("button", { name: "Draft summary with AI" }).click();
    const summary = await chooseModel(page, connectionName, "echo");
    await summary.getByRole("button", { name: "Generate" }).click();
    await expect(summary.getByTestId("ai-draft-output")).toContainText("Echo:");
    await summary.getByRole("button", { name: "Replace summary" }).click();
    await expect(summary).toBeHidden();
    await expect(page.getByLabel("Summary", { exact: true })).toHaveValue(/^Echo:/);
  }
  expect(errors).toEqual([]);
});

test("rephrase a selection; failures and stops change nothing; undecided drafts come back", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const { scene, editor, connectionName } = await setup(page, `${testInfo.project.name} edit`);
  const before = await savedText(page, scene.id);

  // A failing model: the scene is unchanged.
  await page.getByRole("button", { name: "Write this beat with AI" }).click();
  let dialog = await chooseModel(page, connectionName, "fail");
  await dialog.getByRole("button", { name: "Generate" }).click();
  await expect(dialog.getByText(/Your scene is unchanged\./)).toBeVisible();
  await dialog.getByRole("button", { name: "Dismiss" }).click();
  await expect(dialog).toBeHidden();
  expect(await savedText(page, scene.id)).toBe(before);

  // Stopping part-way: unchanged; closing keeps the draft, offered again after a reload.
  await page.getByRole("button", { name: "Write this beat with AI" }).click();
  dialog = await chooseModel(page, connectionName, "slow");
  await dialog.getByRole("button", { name: "Generate" }).click();
  await expect(dialog.getByTestId("ai-draft-output")).not.toHaveText("Waiting for the model…");
  await dialog.getByRole("button", { name: "Stop" }).click();
  await expect(dialog.getByRole("heading", { name: /canceled/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await savedText(page, scene.id)).toBe(before);
  await page.reload();
  await expect(page.getByText("An AI draft for this scene is waiting.")).toBeVisible();
  await page.getByRole("button", { name: "Review draft" }).click();
  const waiting = page.getByRole("dialog", { name: "AI draft waiting" });
  await expect(waiting.getByRole("button", { name: "Insert after beat" })).toBeVisible();
  await waiting.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("An AI draft for this scene is waiting.")).toBeHidden();

  // Rephrase the first paragraph and replace it.
  await editor.getByText("Nell climbed the lighthouse stairs.").click({ clickCount: 3 });
  await page.getByRole("button", { name: "Rewrite with AI" }).click();
  await page
    .getByRole("group", { name: "Rewrite with AI" })
    .getByRole("button", { name: "Rephrase" })
    .click();
  dialog = await chooseModel(page, connectionName, "echo");
  await expect(dialog.getByText(/Rephrase/).first()).toBeVisible();
  await dialog.getByRole("button", { name: "Generate" }).click();
  await expect(dialog.getByTestId("ai-draft-output")).toContainText("Echo:");
  await dialog.getByRole("button", { name: "Replace selection" }).click();
  await expect(dialog).toBeHidden();
  // The echo model repeats its prompt; the first paragraph now starts with its answer.
  await expect(editor.locator("p").first()).toHaveText(/^Echo:/);
  await expect(editor).toContainText("The lamp turned above her.");
  await expect.poll(() => savedText(page, scene.id), { timeout: 15_000 }).toContain("Echo:");
  expect(errors).toEqual([]);
});
