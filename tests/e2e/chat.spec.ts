import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 9 Workshop chat (WSH-001…007): preview then send, safe Markdown, another answer and
// switching between answers, earlier turns in the next message, the conversation survives a
// reload, archive and delete; the same chat beside the manuscript in Write. The test provider
// (AI_MOCK=on) answers; nothing real is contacted.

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

test("Workshop chat: preview, send, safe answers, alternates, reload, archive, delete", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Chat ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Dunes" });
  await api(page, "PUT", `/scenes/${scene.id}/content`, {
    expectedVersion: 0,
    clientId: "e2e-chat-seed",
    schemaVersion: 1,
    doc: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Wind over the dunes." }] }],
    },
  });
  const connectionName = `Test ${tag} chat`;
  const connection = await api(page, "POST", "/ai/connections", {
    name: connectionName,
    type: "mock",
  });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);

  await page.goto(`/novels/${novel.id}/workshop`);
  await expect(page.getByRole("tab", { name: "Chat", exact: true, selected: true })).toBeVisible();
  const composer = page.getByRole("form", { name: "New message" });
  await composer.getByText("Context and model").click();
  await composer.getByRole("button", { name: /^Model/ }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker
    .getByRole("group", { name: `All models · ${connectionName}` })
    .getByRole("button", { name: /^Test echo/ })
    .click();
  await expect(picker).toBeHidden();

  // Markdown structure is kept; HTML is shown as text and never runs.
  await composer
    .getByLabel("Message")
    .fill("Who keeps **the light**? <img src=x onerror=alert(1)>");
  await composer.getByRole("button", { name: "Preview and send" }).click();
  await expect(composer.getByText("Ready to send")).toBeVisible();
  await expectAccessible(page);
  await composer.getByRole("button", { name: "Send" }).click();
  const answers = page.getByTestId("chat-answer");
  await expect(answers.first()).toContainText("Echo:");
  await expect(answers.first().locator("strong")).toHaveText("the light");
  await expect(answers.first()).toContainText("<img src=x onerror=alert(1)>");
  await expect(answers.first().locator("img")).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Conversations" });
  await expect(nav.getByRole("button", { name: /Who keeps/ })).toBeVisible();

  // Another answer to the same message; switch between them.
  await page.getByRole("button", { name: "Another answer" }).click();
  await expect(composer.getByText("Answer the last message again?")).toBeVisible();
  await composer.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Answer 2 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Previous answer" }).click();
  await expect(page.getByText("Answer 1 of 2")).toBeVisible();

  // The conversation is saved: it is all there after a reload.
  await page.reload();
  await expect(page.getByText("Answer 1 of 2")).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Messages" }).getByText("Who keeps **the light**?"),
  ).toBeVisible();

  // The next message carries the earlier turns.
  await composer.getByText("Context and model").click();
  await composer.getByRole("button", { name: /^Model/ }).click();
  await picker
    .getByRole("group", { name: `All models · ${connectionName}` })
    .getByRole("button", { name: /^Test echo/ })
    .click();
  await composer.getByLabel("Message").fill("And who visits?");
  await composer.getByRole("button", { name: "Preview and send" }).click();
  await composer.getByText("Show exactly what will be sent").click();
  await expect(composer.getByTestId("message-assistant").first()).toContainText("Echo:");
  await expectNoHorizontalOverflow(page);
  await composer.getByRole("button", { name: "Send" }).click();
  await expect(answers).toHaveCount(2);
  await expect(answers.nth(1)).toContainText("Echo:");

  // Extract Codex entries from an answer: staged, corrected, added together (EXT-001…004).
  // (The previous answer has finished: its "Another answer" action is offered.)
  await expect(page.getByRole("button", { name: "Another answer" })).toBeVisible();
  await composer
    .getByLabel("Message")
    .fill(
      "- Nell Ward (character): Keeps the light.\n- Tom Pike (sorceress): The ferryman.\n- Nell Ward (character): Again.",
    );
  await composer.getByRole("button", { name: "Preview and send" }).click();
  await composer.getByRole("button", { name: "Send" }).click();
  await expect(answers).toHaveCount(3);
  await expect(answers.nth(2)).toContainText("Tom Pike");
  // Offered once the answer has finished.
  await page
    .getByRole("list", { name: "Messages" })
    .getByRole("listitem")
    .nth(2)
    .getByRole("button", { name: "Extract…" })
    .click();
  const extract = page.getByRole("dialog", { name: "Extract from text" });
  const nell = extract.getByLabel("Add “Nell Ward”");
  await expect(nell.first()).toBeChecked();
  await expect(nell.nth(1)).not.toBeChecked();
  await expect(extract.getByText("Same name as item")).toBeVisible();
  const tom = extract.getByLabel("Add “Tom Pike”");
  await expect(tom).not.toBeChecked();
  await tom.check();
  const tomItem = extract.getByRole("listitem", { name: "Tom Pike" });
  await expect(tomItem.getByText(/“sorceress” is not one of/)).toBeVisible();
  await expect(extract.getByRole("button", { name: "Add 2 entries" })).toBeDisabled();
  await tomItem.getByLabel("Type").selectOption("lore");
  await expectAccessible(page);
  await extract.getByRole("button", { name: "Add 2 entries" }).click();
  await expect(extract).toBeHidden();
  await expect(page.getByText("2 entries added to the Codex").first()).toBeVisible();
  const codex = await api<{ name: string; type: string }[]>(
    page,
    "GET",
    `/novels/${novel.id}/codex`,
  );
  expect(codex.map((e) => `${e.name}:${e.type}`).sort()).toEqual([
    "Nell Ward:character",
    "Tom Pike:lore",
  ]);

  const exportLink = page.getByRole("link", { name: "Export" });
  await expect(exportLink).toHaveAttribute("href", /\/api\/v1\/chat\/threads\/.+\/export$/);

  // Archive, restore, delete.
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByText("No conversations yet.")).toBeVisible();
  await page.getByLabel("Show archived").check();
  await nav.getByRole("button", { name: /Who keeps/ }).click();
  await expect(
    page.getByText("This conversation is archived. Restore it to continue."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(composer).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete conversation" }).click();
  await expect(page.getByText("Conversation deleted").first()).toBeVisible();
  await expect(nav.getByRole("button", { name: /Who keeps/ })).toBeHidden();
  await expectAccessible(page);

  // The same chat sits beside the manuscript in Write (wide screens show the sidebar).
  if ((page.viewportSize()?.width ?? 0) >= 1280) {
    await page.goto(`/novels/${novel.id}/write?scene=${scene.id}`);
    await page.getByRole("tab", { name: "Chats", exact: true }).click();
    await expect(page.getByLabel("Conversation", { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: /^Text of/ })).toBeVisible();
    await expectAccessible(page);
  }
  expect(errors).toEqual([]);
});

test("Workshop chat: an answer cut at its length limit says so and continues (ADR-140)", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Cut ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Dunes" });
  const name = `Test ${tag} cut`;
  const connection = await api(page, "POST", "/ai/connections", { name, type: "mock" });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);
  const models = await api<(Created & { modelId: string; connectionId: string })[]>(
    page,
    "GET",
    "/ai/models",
  );
  const limit = async (modelId: string, maxOutput: number) => {
    const model = models.find((m) => m.connectionId === connection.id && m.modelId === modelId);
    await api(page, "PATCH", `/ai/models/${model?.id ?? ""}`, {
      expectedVersion: model?.version,
      defaults: { maxOutput },
    });
  };
  await limit("echo", 6);
  await limit("reasoning", 3);

  // Wide screens: the chat in the sidebar. Narrower ones: the Workshop's own chat.
  const wide = (page.viewportSize()?.width ?? 0) >= 1280;
  await page.goto(`/novels/${novel.id}/${wide ? "write" : "workshop"}`);
  if (wide) {
    await page.getByRole("tab", { name: "Chats", exact: true }).click();
  }
  const composer = page.getByRole("form", { name: "New message" });
  const choose = async (model: string) => {
    const picker = page.getByRole("dialog", { name: "Choose a model" });
    const button = composer.getByRole("button", { name: /^Model/ });
    if (!(await button.isVisible())) await composer.getByText("Context and model").click();
    await button.click();
    await picker
      .getByRole("group", { name: `All models · ${name}` })
      .getByRole("button", { name: new RegExp(`^Test ${model}`) })
      .click();
    await expect(picker).toBeHidden();
  };
  await choose("echo");
  await composer.getByLabel("Message").fill("one two three four five six seven eight");
  await composer.getByRole("button", { name: "Preview and send" }).click();
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const messages = page.getByRole("list", { name: "Messages" }).getByRole("listitem");
  const notice = messages.first().getByRole("status");
  await expect(notice).toHaveText(
    "The model reached its length limit (6 tokens) and stopped mid-answer. Press Continue for the rest.",
  );
  await expect(page.getByTestId("chat-answer").first()).toHaveText("Echo: one two three four five");
  // The new answer is on screen, not scrolled out of sight above the composer.
  await expect(page.getByTestId("chat-answer").first()).toBeInViewport({ ratio: 1 });
  await expect(notice).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("cut-short.png") });
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Continue is previewed like any message, sends the cut answer, and keeps what was typed.
  await composer.getByLabel("Message").fill("My next question");
  await messages.first().getByRole("button", { name: "Continue" }).click();
  await expect(composer.getByText("Continue the last answer?")).toBeVisible();
  await composer.getByText("Show exactly what will be sent").click();
  await expect(composer.getByTestId("message-assistant").first()).toContainText(
    "Echo: one two three four five",
  );
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await expect(messages).toHaveCount(2);
  await expect(messages.nth(1)).toContainText("Continue your last answer from exactly where");
  await expect(page.getByTestId("chat-answer").nth(1)).toContainText("Echo:");
  await expect(composer.getByLabel("Message")).toHaveValue("My next question");
  // Only the latest answer can be continued.
  await expect(messages.nth(1).getByRole("button", { name: "Continue" })).toBeVisible();
  await expect(messages.first().getByRole("button", { name: "Continue" })).toHaveCount(0);
  await expect(notice).not.toContainText("Press Continue");

  // A model that spent the whole limit thinking: the blank answer is explained.
  await choose("reasoning");
  await composer.getByRole("button", { name: "Preview and send" }).click();
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await expect(messages.nth(2).getByRole("status")).toContainText(
    "used its whole length limit (3 tokens) thinking and wrote no answer",
  );
  await expect(messages.nth(2).getByRole("button", { name: "Continue" })).toHaveCount(0);
  await expect(messages.nth(2).getByRole("button", { name: "Another answer" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Workshop chat: answer length, and names in chats on an entry's Mentions tab (P18-04)", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Names ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Dunes" });
  await api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name: "Isolde" });
  const name = `Test ${tag} names`;
  const connection = await api(page, "POST", "/ai/connections", { name, type: "mock" });
  await api(page, "POST", `/ai/connections/${connection.id}/models`);

  await page.goto(`/novels/${novel.id}/workshop`);
  const composer = page.getByRole("form", { name: "New message" });
  await composer.getByText("Context and model").click();
  await composer.getByRole("button", { name: /^Model/ }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker
    .getByRole("group", { name: `All models · ${name}` })
    .getByRole("button", { name: /^Test echo/ })
    .click();
  await expect(picker).toBeHidden();
  // The starters for names and titles are among the chat prompts.
  const prompt = composer.getByLabel("Prompt", { exact: true });
  for (const starter of ["Character names", "Place names", "Titles"])
    await expect(prompt.locator("option", { hasText: starter })).toHaveCount(1);
  await prompt.selectOption({ label: "Character names (built in)" });

  // A number of words outside the limits is explained; a good one shows in the preview.
  await composer.getByLabel("Message").fill("A sister for Isolde?");
  await composer.getByLabel("Answer length").selectOption({ label: "A number of words…" });
  await composer.getByLabel("Words", { exact: true }).fill("5");
  await composer.getByRole("button", { name: "Preview and send" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Answer length" })).toContainText(
    "from 20 to 10,000",
  );
  await composer.getByLabel("Words", { exact: true }).fill("200");
  await composer.getByRole("button", { name: "Preview and send" }).click();
  await expect(composer.getByText(/asked for about 200 words/)).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "Answer length" })).toHaveCount(0);
  await composer.getByText("Show exactly what will be sent").click();
  await expect(composer.getByText(/Answer in about 200 words\./).first()).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("answer-length.png"), fullPage: true });
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("chat-answer").first()).toContainText("Echo:");
  await expect(page.getByRole("button", { name: "Another answer" })).toBeVisible();

  // Off at first: the entry says where to switch it on.
  const entries = await api<{ id: string }[]>(page, "GET", `/novels/${novel.id}/codex`);
  const entryUrl = `/novels/${novel.id}/plan?openEntry=${entries[0]?.id ?? ""}`;
  const chats = page.getByRole("region", { name: "Chats" });
  const openMentions = async () => {
    await page.goto(entryUrl);
    await page.getByRole("tab", { name: "Mentions" }).click();
  };
  await openMentions();
  await expect(chats).toContainText("Your Workshop chats are not looked through.");
  await chats.getByRole("link", { name: "Novel settings" }).click();
  await page.getByRole("tab", { name: "Writing defaults" }).click();
  const box = page.getByRole("checkbox", { name: /^List my Workshop chats/ });
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
  await expect(box).toBeEnabled();
  await expectAccessible(page);

  // On: the message is listed, apart from the text's counts, and leads back to the chat.
  await openMentions();
  await expect(chats.getByRole("link").first()).toContainText("Isolde");
  await expect(page.getByRole("region", { name: "Mentions", exact: true })).toContainText(
    "No mentions found.",
  );
  await expectAccessible(page);
  await page.screenshot({ path: testInfo.outputPath("chat-mentions.png") });
  await chats.getByRole("link").filter({ hasText: "you" }).first().click();
  await expect(page).toHaveURL(/\/workshop\?chat=/);
  await expect(
    page.getByRole("list", { name: "Messages" }).getByText("You: A sister for Isolde?"),
  ).toBeInViewport();
  // On a small screen the entry covered the page: following the link put it away.
  if ((page.viewportSize()?.width ?? 0) < 1024) await expect(chats).toHaveCount(0);
  expect(errors).toEqual([]);
});
