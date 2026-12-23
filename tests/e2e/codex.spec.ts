import { expect, test, type Locator, type Page, type Request } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 5 gate (MP§11), through the browser: a series entry is available in every book and a
// novel-only entry stays in its book; aliases are detected and highlighted in the manuscript
// and a mention opens its entry and jumps back to the text; scene links stay valid; snippets
// persist; trashed entries are hidden; editing an entry beside the manuscript keeps the
// manuscript's text; an entry's earlier version can be restored. The Mira story-state rules
// and the server-side gate are covered by tests/integration/codex.test.ts. Synthetic text only.

// These tests sign in often: their own addresses keep them clear of the per-address limit.
test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.35.");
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

/** A novel in the series with one scene holding `text`. */
async function book(page: Page, title: string, seriesId: string, text: string) {
  const novel = await api(page, "POST", "/novels", { title, seriesId });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Chapter 1" });
  const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Harbour" });
  await api(page, "PUT", `/scenes/${scene.id}/content`, {
    expectedVersion: 0,
    clientId: "e2e-codex-seed",
    schemaVersion: 1,
    doc: { type: "doc", content: text.split("\n").map(paragraph) },
  });
  return { novelId: novel.id, sceneId: scene.id };
}

interface Structure {
  acts: { chapters: { scenes: { id: string; version: number; povEntryId: string | null }[] }[] }[];
}

async function sceneOf(page: Page, novelId: string, sceneId: string) {
  const structure = await api<Structure>(page, "GET", `/novels/${novelId}/structure`);
  const scene = structure.acts
    .flatMap((act) => act.chapters.flatMap((chapter) => chapter.scenes))
    .find((item) => item.id === sceneId);
  if (!scene) throw new Error("scene missing");
  return scene;
}

const sceneVersion = async (page: Page, novelId: string, sceneId: string) =>
  (await sceneOf(page, novelId, sceneId)).version;

/** The Codex or Musings list: the sidebar when wide, the Resources drawer when narrow. */
async function resources(page: Page, tab: "Codex" | "Musings", wide: boolean): Promise<Locator> {
  let root: Locator;
  if (wide) {
    root = page.getByTestId("resource-sidebar");
  } else {
    await page.getByRole("button", { name: "Open Codex, Musings and Chats" }).click();
    root = page.getByRole("dialog", { name: "Resources" });
  }
  await root.getByRole("tab", { name: tab }).click();
  return root;
}

/** The open entry or musing: a side panel when wide, a drawer when narrow. */
function panel(page: Page, wide: boolean): Locator {
  return wide
    ? page.getByRole("complementary", { name: /Codex entry|Musing/ })
    : page.getByRole("dialog", { name: /Codex entry|Musing/ });
}

test("codex and musings gate", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const errors = collectConsoleErrors(page);
  const outside: string[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    if (
      !["localhost", "127.0.0.1"].includes(url.hostname) &&
      !url.protocol.startsWith("data") &&
      !url.protocol.startsWith("blob")
    )
      outside.push(request.url());
  });
  const tag = testInfo.project.name;
  const wide = (page.viewportSize()?.width ?? 0) >= 1024;

  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const series = await api(page, "POST", "/series", { title: `Harbour series ${tag}` });
  const a = await book(
    page,
    `Book A ${tag}`,
    series.id,
    "Mira watched the tide.\nCaptain Vale said nothing while Mira counted ships.",
  );
  const b = await book(
    page,
    `Book B ${tag}`,
    series.id,
    "Years later the Lantern House stood empty.",
  );

  // ---- A series entry, created through the UI in book A, with an alias.
  await page.goto(`/novels/${a.novelId}/write`);
  let side = await resources(page, "Codex", wide);
  await side.getByRole("button", { name: "New entry" }).click();
  const create = page.getByRole("dialog", { name: "New Codex entry" });
  await create.getByLabel("Name").fill("Mira Vale");
  await create.getByLabel("Aliases").fill("Mira");
  await create.getByLabel("Belongs to").selectOption({ label: "The whole series" });
  await create.getByRole("button", { name: "Create entry" }).click();
  const entryPanel = panel(page, wide);
  await expect(entryPanel.getByLabel("Name")).toHaveValue("Mira Vale");
  await expect(entryPanel.getByText("Series", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await entryPanel.getByRole("button", { name: "Close panel" }).click();

  // A novel-only entry in book A, and a place in book B (through the API).
  await api(page, "POST", `/novels/${a.novelId}/codex`, {
    name: "Captain Vale",
    type: "character",
    scope: "novel",
  });
  await api(page, "POST", `/novels/${b.novelId}/codex`, {
    name: "Lantern House",
    type: "location",
    scope: "novel",
  });

  // ---- Aliases are detected and highlighted in the manuscript.
  const editor = page.getByRole("textbox", { name: "Text of Harbour", exact: true });
  await page.reload();
  const miraMarks = editor.locator(".codex-mention", { hasText: /^Mira$/ });
  await expect(miraMarks).toHaveCount(2);
  await expect(miraMarks.first()).toHaveCSS("text-decoration-style", "solid");
  await expect(editor.locator(".codex-mention", { hasText: "Captain Vale" })).toHaveCount(1);

  // A Ctrl/⌘+click on a mention opens its entry.
  await miraMarks.first().click({ modifiers: ["ControlOrMeta"] });
  await expect(entryPanel.getByLabel("Name")).toHaveValue("Mira Vale");

  // ---- Mentions: counted by the background index; a mention jumps back to the text.
  await entryPanel.getByRole("tab", { name: "Mentions" }).click();
  const mentionList = entryPanel.getByRole("region", { name: "Mentions" });
  await expect(mentionList.getByRole("button")).toHaveCount(2, { timeout: 20_000 });
  await mentionList.getByRole("button").nth(1).click();
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString() ?? ""))
    .toBe("Mira");

  // ---- Editing an entry beside the manuscript keeps the manuscript's text.
  if (!wide) {
    await miraMarks.first().click({ modifiers: ["ControlOrMeta"] });
  }
  await entryPanel.getByRole("tab", { name: "Details" }).click();
  await expect(entryPanel.getByLabel("Name")).toBeVisible();
  if (wide) {
    // Typing in the manuscript while the entry stays pinned beside it.
    // Near the start: the formatting bar over the jumped-to selection may cover the middle.
    await editor.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(` Pinned draft ${tag}.`);
  }
  await entryPanel.getByLabel("Category").fill("Lead");
  await entryPanel.getByLabel("Category").press("Tab");
  await expect
    .poll(async () =>
      (await api<{ category: string }[]>(page, "GET", `/novels/${a.novelId}/codex`))
        .map((entry) => entry.category)
        .includes("Lead"),
    )
    .toBe(true);
  if (wide) {
    await page.keyboard.press("ControlOrMeta+s");
    await expect
      .poll(async () =>
        JSON.stringify(
          (await api<{ doc: unknown }>(page, "GET", `/scenes/${a.sceneId}/content`)).doc,
        ),
      )
      .toContain(`Pinned draft ${tag}.`);
    await expect(editor).toContainText(`Pinned draft ${tag}.`);
    // The panel can float or split, and the choice is kept.
    await entryPanel.getByRole("button", { name: "Split the page" }).click();
    await expect(entryPanel.getByRole("button", { name: "Split the page" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await entryPanel.getByRole("button", { name: "Pin beside the page" }).click();
  }

  const entries = await api<{ id: string; name: string }[]>(
    page,
    "GET",
    `/novels/${a.novelId}/codex`,
  );
  const mira = entries.find((entry) => entry.name === "Mira Vale");
  const vale = entries.find((entry) => entry.name === "Captain Vale");
  if (!mira || !vale) throw new Error("entries missing");

  // ---- Revisions: save a checkpoint, rename, restore the checkpoint.
  await entryPanel.getByRole("button", { name: "Entry actions" }).click();
  await page.getByRole("menuitem", { name: "History…" }).click();
  const history = page.getByRole("dialog", { name: /History of/ });
  await history.getByLabel("Checkpoint name").fill("Before rename");
  await history.getByRole("button", { name: "Save checkpoint" }).click();
  await expect(
    history.getByRole("list", { name: "Versions" }).getByText("Before rename"),
  ).toBeVisible();
  await history.press("Escape");
  await entryPanel.getByLabel("Name").fill("Mira Tidewell");
  await entryPanel.getByLabel("Name").press("Tab");
  await expect
    .poll(async () => (await api<{ name: string }>(page, "GET", `/codex/entries/${mira.id}`)).name)
    .toBe("Mira Tidewell");
  await entryPanel.getByRole("button", { name: "Entry actions" }).click();
  await page.getByRole("menuitem", { name: "History…" }).click();
  await history.getByRole("list", { name: "Versions" }).getByText("Before rename").click();
  await history.getByRole("button", { name: "Restore this version" }).click();
  await expect(entryPanel.getByLabel("Name")).toHaveValue("Mira Vale");
  await expectAccessible(page);

  // ---- In book B: the series entry is there; book A's novel-only entry is not.
  await page.goto(`/novels/${b.novelId}/write`);
  side = await resources(page, "Codex", wide);
  await expect(side.getByRole("button", { name: /Mira Vale/ })).toBeVisible();
  await expect(side.getByRole("button", { name: /Lantern House/ })).toBeVisible();
  await expect(side.getByRole("button", { name: /Captain Vale/ })).toHaveCount(0);
  const editorB = page.getByRole("textbox", { name: "Text of Harbour", exact: true });
  if (!wide) await page.keyboard.press("Escape");
  await expect(editorB.locator(".codex-mention", { hasText: "Lantern House" })).toHaveCount(1);

  // A scene in book B cannot reference book A's novel-only entry.
  const refused = await page.request.fetch(`${E2E_ORIGIN}/api/v1/scenes/${b.sceneId}`, {
    method: "PATCH",
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    data: JSON.stringify({
      expectedVersion: await sceneVersion(page, b.novelId, b.sceneId),
      referenceIds: [vale.id],
    }),
  });
  expect(refused.status()).toBe(400);

  // ---- A scene's links in book A: point of view and a reference, through the API (the
  // Plan and Write forms send the same request); trashing the entry later keeps them valid.
  await api(page, "PATCH", `/scenes/${a.sceneId}`, {
    expectedVersion: await sceneVersion(page, a.novelId, a.sceneId),
    povEntryId: mira.id,
    referenceIds: [vale.id],
  });

  // ---- Hidden content: a trashed entry leaves the list and the highlights.
  await api(page, "POST", `/codex/entries/${mira.id}/lifecycle`, {
    action: "trash",
    expectedVersion: (await api<{ version: number }>(page, "GET", `/codex/entries/${mira.id}`))
      .version,
  });
  await page.goto(`/novels/${a.novelId}/write`);
  await expect(editor.locator(".codex-mention", { hasText: "Captain Vale" })).toHaveCount(1);
  await expect(editor.locator(".codex-mention", { hasText: /^Mira$/ })).toHaveCount(0);
  side = await resources(page, "Codex", wide);
  await expect(side.getByRole("button", { name: /Mira Vale/ })).toHaveCount(0);
  // The scene still points at it (restoring the entry brings the link back into view).
  expect((await sceneOf(page, a.novelId, a.sceneId)).povEntryId).toBe(mira.id);

  // ---- Musings persist.
  await side.getByRole("tab", { name: "Musings" }).click();
  await side.getByRole("button", { name: "New musing" }).click();
  const newSnippet = page.getByRole("dialog", { name: "New musing" });
  await newSnippet.getByLabel("Title").fill(`Harbour notes ${tag}`);
  await newSnippet.getByRole("button", { name: "Create musing" }).click();
  const snippetPanel = panel(page, wide);
  const body = snippetPanel.getByRole("textbox", { name: `Text of Harbour notes ${tag}` });
  await body.click();
  await page.keyboard.insertText("The lighthouse keeper owes Mira a favour.");
  await expect
    .poll(
      async () => {
        const list = await api<{ id: string; title: string }[]>(
          page,
          "GET",
          `/novels/${a.novelId}/snippets`,
        );
        const found = list.find((item) => item.title === `Harbour notes ${tag}`);
        return found
          ? JSON.stringify((await api<{ doc: unknown }>(page, "GET", `/snippets/${found.id}`)).doc)
          : "";
      },
      { timeout: 15_000 },
    )
    .toContain("owes Mira a favour");
  await page.reload();
  side = await resources(page, "Musings", wide);
  await side.getByRole("button", { name: new RegExp(`Harbour notes ${tag}`) }).click();
  await expect(
    panel(page, wide).getByRole("textbox", { name: `Text of Harbour notes ${tag}` }),
  ).toContainText("owes Mira a favour");
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test("opening an entry saves nothing", async ({ page }, testInfo) => {
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", {
    title: `Quiet ${testInfo.project.name}`,
  });
  const entry = await api(page, "POST", `/novels/${novel.id}/codex`, {
    name: "Quiet keeper",
    type: "character",
    scope: "novel",
  });
  const writes: string[] = [];
  page.on("request", (request: Request) => {
    if (request.method() !== "GET" && request.url().includes("/codex/entries/"))
      writes.push(`${request.method()} ${request.url()}`);
  });
  await page.goto(`/novels/${novel.id}/plan?openEntry=${entry.id}`);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Quiet keeper");
  // Longer than the pause before an edit is saved.
  await page.waitForTimeout(2500);
  expect(writes).toEqual([]);
});
