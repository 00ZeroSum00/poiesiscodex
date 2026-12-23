import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import { collectConsoleErrors, expectAccessible, signInThroughForm } from "./helpers.ts";

// Full accessibility sweep (P16-07, UI-017, MP§12): every screen of the app, and every tab on
// it, through axe (WCAG 2.x A/AA, no serious or critical violations). Light and dark themes
// at 1440 px in Chromium and WebKit; the default theme at the other sizes. Screens are
// filled with a little synthetic content so they aren't only empty states.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.27.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

interface Node {
  id: string;
  version: number;
}

async function api<T = Node>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
  const response = await page.request.fetch(`${E2E_ORIGIN}/api/v1${url}`, {
    method,
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  expect(response.ok(), `${method} ${url}: ${await response.text()}`).toBe(true);
  return response.status() === 204 ? (undefined as T) : ((await response.json()) as T);
}

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** The page has settled: its data requests are done (or 5 s passed). */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);
}

/** axe on the page, then on each tab it shows (at most 12), each selected in turn. */
async function sweep(page: Page, path: string, checked: string[]): Promise<void> {
  await page.goto(path);
  await settle(page);
  await expectAccessible(page);
  checked.push(path);
  const tabs = page.getByRole("tab");
  const names: string[] = [];
  for (const tab of await tabs.all()) {
    if (names.length >= 12) break;
    if (!(await tab.isVisible()) || (await tab.getAttribute("aria-selected")) === "true") continue;
    if ((await tab.isDisabled()) || (await tab.getAttribute("aria-disabled")) === "true") continue;
    names.push((await tab.textContent())?.trim() ?? "");
  }
  for (const name of names) {
    const tab = page.getByRole("tab", { name, exact: true }).first();
    if (!(await tab.isVisible())) continue;
    await tab.click();
    await settle(page);
    await expectAccessible(page);
    checked.push(`${path} › ${name}`);
  }
}

/** The Phase 18 dialogs (P18-07): the graph as an image, export as PDF, and the reset page. */
async function sweepPhase18(
  page: Page,
  novelId: string,
  sceneId: string,
  checked: string[],
): Promise<void> {
  await page.goto(`/novels/${novelId}/world/graph`);
  await expect(page.getByTestId("graph-frame")).toHaveAttribute("data-settled", "true");
  await page.getByRole("button", { name: "Save as image" }).click();
  await expect(page.getByRole("dialog", { name: "Save the graph as an image" })).toBeVisible();
  await expectAccessible(page);
  checked.push("Graph › Save as image");

  await page.goto(`/novels/${novelId}/write?scene=${sceneId}`);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Format")).toBeEnabled();
  await dialog.getByLabel("Format").selectOption("pdf");
  await expect(dialog.getByLabel("Page size")).toBeVisible();
  await expectAccessible(page);
  checked.push("Write › Export › PDF");

  await page.goto("/reset-password");
  await settle(page);
  await expectAccessible(page);
  checked.push("/reset-password");
}

/** The Phase 19 screens (P19-07): working tabs in both places, and search by meaning. */
async function sweepPhase19(
  page: Page,
  novelId: string,
  sceneId: string,
  entryId: string,
  checked: string[],
): Promise<void> {
  await page.goto(`/novels/${novelId}/write?scene=${sceneId}`);
  await page.evaluate(
    ([key, value]) => {
      window.localStorage.setItem(key ?? "", value ?? "");
    },
    [
      `poiesis.tabs:${(await api<{ user: Node }>(page, "GET", "/me")).user.id}:${novelId}`,
      JSON.stringify([
        { kind: "scene", id: sceneId },
        { kind: "entry", id: entryId },
      ]),
    ],
  );
  await page.reload();
  const row = page.getByRole("navigation", { name: "Working tabs" });
  await expect(row).toBeVisible();
  await settle(page);
  await expectAccessible(page);
  checked.push("Write › Working tabs");
  const narrow = (page.viewportSize()?.width ?? 0) < 768;
  await row.getByRole("button", { name: narrow ? /^\d+ tabs?/ : "List of tabs" }).click();
  const list = page.getByRole("dialog", { name: "Working tabs" });
  await expect(list).toBeVisible();
  await expectAccessible(page);
  checked.push("Working tabs › List");
  await list.getByRole("button", { name: "Codex entry: Ada" }).click();
  await expect(page.getByRole("article", { name: "Codex entry: Ada" })).toBeVisible();
  await settle(page);
  await expectAccessible(page);
  checked.push("Working tabs › Codex entry");

  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("radio", { name: "By meaning" }).click();
  await expectAccessible(page);
  checked.push("Search › By meaning");
  await page.keyboard.press("Escape");
}

/**
 * The Phase 17 screens that open from a click (P17-07): the graph's shared scenes, its list, an
 * entry's Mentions by place, and the family role picker with its words.
 */
async function sweepWorld(
  page: Page,
  novelId: string,
  names: { from: string; to: string; toId: string },
  checked: string[],
  picture: string,
): Promise<void> {
  const path = `/novels/${novelId}/world/graph`;
  await page.goto(path);
  await expect(page.getByTestId("graph-frame")).toHaveAttribute("data-settled", "true");
  await page.screenshot({ path: picture, fullPage: true });
  await page.getByRole("group", { name: "View" }).getByText("List", { exact: true }).click();
  const beside = page.getByRole("list", { name: `Entries that appear with ${names.from}` });
  // Background jobs find the names a moment after the scene was saved.
  await expect(beside).toBeVisible({ timeout: 30_000 });
  await expectAccessible(page);
  checked.push(`${path} › List`);

  await beside.getByRole("button", { name: new RegExp(`^${names.to}`) }).click();
  const shared = page.getByRole("dialog", { name: new RegExp(names.from) });
  await expect(shared.getByRole("list", { name: "Shared scenes" })).toBeVisible();
  await expectAccessible(page);
  checked.push(`${path} › Shared scenes`);
  await shared.getByRole("button", { name: "Close dialog" }).click();
  await expect(shared).toBeHidden();

  await page.goto(`/novels/${novelId}/world/family?person=${names.toId}`);
  await page.getByRole("button", { name: `Open ${names.to} in the Codex` }).click();
  const panel = page
    .getByRole("complementary", { name: /Codex entry/ })
    .or(page.getByRole("dialog", { name: /Codex entry/ }));
  await panel.getByRole("tab", { name: "Mentions" }).click();
  await expect(panel.getByRole("heading", { name: "Harbour" })).toBeVisible();
  await expectAccessible(page);
  checked.push("Codex entry › Mentions by place");
  await panel.getByRole("tab", { name: "Relations" }).click();
  await panel.getByRole("button", { name: `Family role with ${names.from}` }).click();
  const role = page.getByRole("dialog", { name: `Family role with ${names.from}` });
  await expect(role.getByLabel("Family role", { exact: true })).toBeVisible();
  await expectAccessible(page);
  checked.push("Codex entry › Family role");
  await role.getByRole("button", { name: "Close dialog" }).click();
}

test("every screen and tab passes axe (P16-07)", async ({ page, browser }, testInfo) => {
  test.setTimeout(600_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  const wide = tag.endsWith("-1440");

  // Signed out: sign-in (and setup, which says the owner exists).
  const anonymous = await browser.newContext({ viewport: page.viewportSize() });
  const outside = await anonymous.newPage();
  for (const path of ["/sign-in", "/setup", "/reset-password"]) {
    await outside.goto(path);
    await settle(outside);
    await expectAccessible(outside);
  }
  await anonymous.close();

  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();

  const series = await api(page, "POST", "/series", { title: `Sweep series ${tag}` });
  const novel = await api(page, "POST", "/novels", {
    title: `Sweep ${tag}`,
    seriesId: series.id,
  });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Harbour" });
  await api(page, "PUT", `/scenes/${scene.id}/content`, {
    expectedVersion: 0,
    clientId: "a11y-sweep-1",
    schemaVersion: 1,
    doc: doc("Ada lit the lamp while Ben watched the harbour."),
  });
  const ada = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: "Ada",
  });
  const ben = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "character",
    name: "Ben",
  });
  await api(page, "POST", `/novels/${novel.id}/codex`, { type: "location", name: "Harbour" });
  await api(page, "POST", `/codex/entries/${ada.id}/relations`, {
    targetId: ben.id,
    family: "parent_biological",
  });
  await api(page, "POST", `/novels/${novel.id}/events`, {
    title: "The lamp is lit",
    kind: "event",
    start: { year: 1888 },
    entryIds: [ada.id],
  });
  await api(page, "POST", `/novels/${novel.id}/snippets`, {
    title: "Weather notes",
    doc: doc("Fog in the mornings."),
  });
  const upload = await page.request.post(`${E2E_ORIGIN}/api/v1/research-documents`, {
    headers: { origin: E2E_ORIGIN },
    multipart: {
      file: {
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(`Harbour lights were kept lit through the winter fog (${tag}).`),
      },
      title: `Sweep notes ${tag}`,
    },
  });
  expect(upload.status(), await upload.text()).toBe(201);
  const research = (await upload.json()) as Node;

  const paths = [
    "/",
    `/series/${series.id}`,
    `/novels/${novel.id}`,
    `/novels/${novel.id}/plan`,
    `/novels/${novel.id}/write?scene=${scene.id}`,
    `/novels/${novel.id}/review`,
    `/novels/${novel.id}/workshop`,
    `/novels/${novel.id}/world`,
    `/novels/${novel.id}/world/atlas`,
    `/novels/${novel.id}/world/chronology`,
    `/novels/${novel.id}/world/family?person=${ben.id}`,
    `/novels/${novel.id}/world/graph`,
    `/novels/${novel.id}/settings`,
    "/prompts",
    `/research/${research.id}`,
    "/settings",
    "/help",
  ];

  const before = await api<{ theme: string; version: number }>(page, "GET", "/me/preferences");
  const setTheme = async (theme: string) => {
    const current = await api<{ version: number }>(page, "GET", "/me/preferences");
    await api(page, "PATCH", "/me/preferences", { expectedVersion: current.version, theme });
  };
  const themes = wide ? ["light", "dark"] : [before.theme];
  const checked: string[] = [];
  try {
    for (const theme of themes) {
      if (wide) await setTheme(theme);
      for (const path of paths) await sweep(page, path, checked);
      await sweepWorld(
        page,
        novel.id,
        { from: "Ada", to: "Ben", toId: ben.id },
        checked,
        testInfo.outputPath(`graph-${theme}.png`),
      );
      await sweepPhase18(page, novel.id, scene.id, checked);
      await sweepPhase19(page, novel.id, scene.id, ada.id, checked);
    }
  } finally {
    await setTheme(before.theme);
  }
  testInfo.annotations.push({
    type: "axe",
    description: `${String(checked.length)} views (${themes.join(", ")}): ${checked.join("; ")}`,
  });
  expect(checked.length).toBeGreaterThanOrEqual((paths.length + 11) * themes.length);
  expect(errors).toEqual([]);
});
