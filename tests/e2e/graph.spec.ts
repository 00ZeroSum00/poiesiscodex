import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 14 knowledge graph (EXN-005, ADR-130/131), P14-07: World → Graph draws the relations
// entered in the Codex; the list says the same; filters; keyboard focus moves along relations
// only; Enter or a click opens the entry; a change made in the entry panel shows at once.
// Synthetic names only.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.30.");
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

const graph = (page: Page) => page.getByRole("group", { name: "Relation graph" });
const node = (page: Page, name: string) =>
  graph(page).getByRole("button", { name: new RegExp(`^${name}, `) });
const summary = (page: Page) =>
  page.getByText(/^\d+ (entry|entries), \d+ relations? and \d+ appear-together links? shown\./);
const frame = (page: Page) => page.getByTestId("graph-frame");
const settled = (page: Page) => expect(frame(page)).toHaveAttribute("data-settled", "true");
const centre = async (el: Locator) => {
  const b = await el.boundingBox();
  if (!b) throw new Error("not drawn");
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** Each entry's relations as the graph speaks them: "Ada" → ["Parent of Ben", …]. */
async function graphRelations(page: Page): Promise<Record<string, string[]>> {
  const labels = await graph(page)
    .locator("[data-node]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
  const out: Record<string, string[]> = {};
  for (const label of labels) {
    const name = label.split(",")[0] ?? "";
    const colon = label.indexOf(": ");
    out[name] =
      colon < 0
        ? []
        : label
            .slice(colon + 2, -1)
            .split("; ")
            .sort();
  }
  return out;
}

/** The same, read from the list view. */
async function listRelations(page: Page): Promise<Record<string, string[]>> {
  const list = page.getByRole("list", { name: "Relations by entry" });
  await expect(list).toBeVisible();
  const out: Record<string, string[]> = {};
  for (const item of await list.locator(":scope > li").all()) {
    const name = (await item.getByRole("heading").innerText()).trim();
    const rows = await item
      .locator("ul > li")
      .evaluateAll((els) => els.map((el) => el.textContent.replace(/\s+/g, " ").trim()));
    out[name] = rows.sort();
  }
  return out;
}

async function setView(page: Page, view: "Graph" | "List") {
  await page.getByRole("group", { name: "View" }).getByText(view, { exact: true }).click();
}

/** Which arrow key points from one node towards another in the drawing. */
async function arrowToward(from: Locator, to: Locator): Promise<string> {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error("node not drawn");
  const dx = b.x + b.width / 2 - (a.x + a.width / 2);
  const dy = b.y + b.height / 2 - (a.y + a.height / 2);
  return Math.abs(dx) >= Math.abs(dy)
    ? dx > 0
      ? "ArrowRight"
      : "ArrowLeft"
    : dy > 0
      ? "ArrowDown"
      : "ArrowUp";
}

const focusedName = (page: Page) =>
  page.evaluate(() => (document.activeElement?.getAttribute("aria-label") ?? "").split(",")[0]);

test("graph: relations as a graph and a list that agree, filters, keyboard and live changes", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Graph ${tag}` });
  const make = (name: string, type = "character") =>
    api(page, "POST", `/novels/${novel.id}/codex`, { type, name });
  const ada = await make("Ada");
  const ben = await make("Ben");
  const harbour = await make("Harbour", "location");
  await make("Lonely", "item");
  const relate = (from: string, body: Record<string, unknown>) =>
    api(page, "POST", `/codex/entries/${from}/relations`, body);
  await relate(ada.id, { targetId: ben.id, family: "parent_biological" });
  await relate(ben.id, { targetId: harbour.id, kind: "lives in" });
  await relate(ada.id, { targetId: harbour.id, kind: "owns", directional: false });

  await page.goto(`/novels/${novel.id}/world/graph`);
  await expect(page.getByRole("heading", { name: "Graph", level: 1 })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "World tools" }).getByRole("link", { name: "Graph" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(summary(page)).toHaveText(
    "3 entries, 3 relations and 0 appear-together links shown.",
  );
  await expect(frame(page)).toHaveAttribute("data-relations", "3");
  await settled(page);
  await expect(node(page, "Lonely")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("graph.png"), fullPage: true });
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // The graph and the list say the same thing.
  const drawn = await graphRelations(page);
  expect(drawn).toEqual({
    Ada: ["Parent of Ben", "owns Harbour"],
    Ben: ["Child of Ada", "lives in Harbour"],
    Harbour: ["lives in (from) Ben", "owns Ada"],
  });
  await setView(page, "List");
  expect(await listRelations(page)).toEqual(drawn);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Filters apply to both views alike.
  await page.getByLabel("Family", { exact: true }).selectOption({ label: "Family links only" });
  await expect(summary(page)).toHaveText(
    "2 entries, 1 relation and 0 appear-together links shown.",
  );
  expect(await listRelations(page)).toEqual({
    Ada: ["Parent of Ben"],
    Ben: ["Child of Ada"],
  });
  await setView(page, "Graph");
  expect(await graphRelations(page)).toEqual({
    Ada: ["Parent of Ben"],
    Ben: ["Child of Ada"],
  });
  await page.getByLabel("Family", { exact: true }).selectOption({ label: "All relations" });
  await page.getByLabel("Relation kind").selectOption({ label: "lives in" });
  await expect(summary(page)).toHaveText(
    "2 entries, 1 relation and 0 appear-together links shown.",
  );
  await page.getByLabel("Relation kind").selectOption({ label: "All kinds" });
  await page.getByLabel("Entry type").selectOption({ label: "Characters" });
  await expect(summary(page)).toHaveText(
    "2 entries, 1 relation and 0 appear-together links shown.",
  );
  await page.getByLabel("Entry type").selectOption({ label: "All types" });
  await page.getByLabel("Include entries without links").check();
  await expect(summary(page)).toHaveText(
    "4 entries, 3 relations and 0 appear-together links shown.",
  );
  await expect(node(page, "Lonely")).toBeVisible();

  // Keyboard: arrows follow relations only (Lonely has none, so it is never reached).
  await settled(page);
  await node(page, "Ada").focus();
  const key = await arrowToward(node(page, "Ada"), node(page, "Ben"));
  await page.keyboard.press(key);
  expect(["Ben", "Harbour"]).toContain(await focusedName(page));
  for (const arrow of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
    await node(page, "Ada").focus();
    await page.keyboard.press(arrow);
    expect(await focusedName(page)).not.toBe("Lonely");
  }
  // Page Down goes through every entry in name order, Lonely included.
  await node(page, "Harbour").focus();
  await page.keyboard.press("PageDown");
  expect(await focusedName(page)).toBe("Lonely");
  await expect(node(page, "Lonely")).toHaveAttribute("tabindex", "0");

  // Enter opens the entry; removing a relation there shows in the graph at once.
  await node(page, "Ada").focus();
  await page.keyboard.press("Enter");
  const panel = entryPanel(page);
  await expect(panel.getByRole("heading", { name: "Ada" })).toBeVisible();
  // From the graph an entry opens on its mentions (P17-06).
  await expect(panel.getByRole("tab", { name: "Mentions" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await panel.getByRole("tab", { name: "Relations" }).click();
  await panel.getByRole("button", { name: "Remove relation with Harbour" }).click();
  await expect(summary(page)).toHaveText(
    "4 entries, 2 relations and 0 appear-together links shown.",
  );
  await panel.getByRole("button", { name: "Close panel" }).click();
  expect((await graphRelations(page))["Harbour"]).toEqual(["lives in (from) Ben"]);
  await setView(page, "List");
  expect((await listRelations(page))["Harbour"]).toEqual(["lives in (from) Ben"]);

  // A click opens the entry too; its Relations tab links back to the graph.
  await setView(page, "Graph");
  await settled(page);
  await node(page, "Ben").click();
  await expect(panel.getByRole("heading", { name: "Ben" })).toBeVisible();
  await panel.getByRole("tab", { name: "Relations" }).click();
  await panel.getByRole("link", { name: "Show in graph" }).click();
  await expect(page).toHaveURL(new RegExp(`/world/graph\\?entry=${ben.id}`));
  await expect(node(page, "Ben")).toHaveAttribute("tabindex", "0");
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test("graph: appear-together links, shared scenes, dragging, zoom and emphasis (P17-06)", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", {
    title: `Living graph ${testInfo.project.name}`,
  });
  const make = (name: string, type = "character") =>
    api(page, "POST", `/novels/${novel.id}/codex`, { type, name });
  const mira = await make("Mira");
  const tam = await make("Tam");
  await make("Oro");
  await make("Saltgate", "location");
  await api(page, "POST", `/codex/entries/${mira.id}/relations`, {
    targetId: tam.id,
    kind: "trusts",
  });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Rising" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "The Quay" });
  let last: string | undefined;
  const write = async (title: string, text: string) => {
    const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, {
      title,
      ...(last ? { afterId: last } : {}),
    });
    last = scene.id;
    await api(page, "PUT", `/scenes/${scene.id}/content`, {
      expectedVersion: 0,
      clientId: "graph-e2e-1",
      schemaVersion: 1,
      doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
    });
  };
  await write("Dawn", "Mira waited at Saltgate for the tide.");
  await write("Dusk", "Mira met Oro at Saltgate, and nobody spoke.");

  // Opened right after writing: the links appear by themselves once the scenes are checked.
  await page.goto(`/novels/${novel.id}/world/graph`);
  await expect(summary(page)).toHaveText(
    "4 entries, 1 relation and 3 appear-together links shown.",
    { timeout: 30_000 },
  );
  await settled(page);
  await expect(node(page, "Mira")).toHaveAccessibleName(
    "Mira, Character, 1 relation shown: trusts Tam. Appears with Saltgate in 2 scenes, Oro in 1 scene.",
  );
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Links: one kind, the other, both; the minimum hides weaker links.
  const links = page.getByRole("group", { name: "Links" });
  await links.getByText("Relations", { exact: true }).click();
  await expect(summary(page)).toHaveText(
    "2 entries, 1 relation and 0 appear-together links shown.",
  );
  await links.getByText("Appear together", { exact: true }).click();
  await expect(summary(page)).toHaveText(
    "3 entries, 0 relations and 3 appear-together links shown.",
  );
  await expect(page.getByLabel("Relation kind")).toBeDisabled();
  await page.getByRole("slider", { name: "Minimum shared scenes" }).press("ArrowRight");
  await expect(summary(page)).toHaveText(
    "2 entries, 0 relations and 1 appear-together link shown.",
  );
  await settled(page);

  // A click on the line between them lists the shared scenes with their excerpts.
  await frame(page).scrollIntoViewIfNeeded();
  const a = await centre(node(page, "Mira"));
  const b = await centre(node(page, "Saltgate"));
  await page.mouse.click((a.x + b.x) / 2, (a.y + b.y) / 2);
  const dialog = page.getByRole("dialog", { name: /Mira/ });
  await expect(dialog).toContainText("They appear together in 2 scenes.");
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText([
    "Rising · The Quay · Dawn",
    "Rising · The Quay · Dusk",
  ]);
  await expect(dialog).toContainText("waited at Saltgate for the tide");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Close dialog" }).click();

  // The list says the same, without the drawing.
  await links.getByText("Both", { exact: true }).click();
  await page.getByRole("slider", { name: "Minimum shared scenes" }).press("ArrowLeft");
  await setView(page, "List");
  const beside = page.getByRole("list", { name: "Entries that appear with Mira" });
  await expect(beside.getByRole("button")).toHaveText(["Saltgate · 2 scenes", "Oro · 1 scene"]);
  await beside.getByRole("button", { name: /^Oro/ }).click();
  const second = page.getByRole("dialog", { name: "Mira and Oro" });
  await expect(second.getByRole("heading", { level: 3 })).toHaveText("Rising · The Quay · Dusk");
  await second.getByRole("button", { name: "Close dialog" }).click();
  await expectNoHorizontalOverflow(page);

  // Dragging places an entry: it stays there, without opening; double-click lets it go.
  await setView(page, "Graph");
  await settled(page);
  await frame(page).scrollIntoViewIfNeeded();
  const from = await centre(node(page, "Tam"));
  const box = await frame(page).boundingBox();
  if (!box) throw new Error("no frame");
  const to = { x: box.x + 45, y: box.y + 45 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  await settled(page);
  const placed = await centre(node(page, "Tam"));
  expect(Math.hypot(placed.x - to.x, placed.y - to.y)).toBeLessThan(3);
  await expect(entryPanel(page)).toHaveCount(0);
  await page.mouse.move(placed.x, placed.y);
  await page.screenshot({ path: testInfo.outputPath("living-graph.png"), fullPage: true });
  await page.mouse.dblclick(placed.x, placed.y);
  await settled(page);
  await expect
    .poll(async () => {
      const p = await centre(node(page, "Tam"));
      return Math.hypot(p.x - placed.x, p.y - placed.y);
    })
    .toBeGreaterThan(5);
  await expect(entryPanel(page)).toHaveCount(0);

  // Zoom by button, wheel and key; "Show everything" and Reset bring it all back.
  await page.getByRole("button", { name: "Reset layout" }).click();
  await settled(page);
  const percent = async () =>
    Number(/(\d+)%/.exec(await page.getByText(/^\d+%$/).innerText())?.[1] ?? "0");
  const whole = await percent();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(percent).toBeGreaterThan(whole);
  await page.getByRole("button", { name: "Show everything" }).click();
  await expect.poll(percent).toBe(whole);
  await settled(page);
  if (!testInfo.project.name.startsWith("webkit") || !testInfo.project.use.isMobile) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -300);
    await expect.poll(percent).toBeGreaterThan(whole);
  }
  await node(page, "Mira").focus();
  await page.keyboard.press("0");
  await expect.poll(percent).toBe(whole);

  // Emphasis is a switch per type, and changes nothing else.
  const emphasise = page.getByRole("group", { name: "Emphasise" });
  await emphasise.getByText("Locations").click();
  await expect(emphasise.getByRole("checkbox", { name: "Locations" })).toBeChecked();
  await expect(summary(page)).toHaveText(
    "4 entries, 1 relation and 3 appear-together links shown.",
  );
  await settled(page);
  await page.screenshot({ path: testInfo.outputPath("emphasised.png"), fullPage: true });

  // A click opens the entry on its mentions, at the scene where it is named.
  await node(page, "Oro").click();
  const panel = entryPanel(page);
  await expect(panel.getByRole("heading", { name: "Oro" })).toBeVisible();
  await expect(panel.getByRole("tab", { name: "Mentions" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(panel.getByRole("heading", { name: "Dusk" })).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test("graph: reduced motion shows the settled picture at once (P17-06)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: "Still graph" });
  const ids: string[] = [];
  for (const name of ["Una", "Vik", "Wen"])
    ids.push(
      (await api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name })).id,
    );
  for (const [i, j] of [
    [0, 1],
    [1, 2],
  ] as const)
    await api(page, "POST", `/codex/entries/${ids[i] ?? ""}/relations`, { targetId: ids[j] });
  await page.goto(`/novels/${novel.id}/world/graph`);
  await settled(page);
  // Nothing moves from the first drawn frame on.
  const inFrame = async () => {
    const p = await centre(node(page, "Vik"));
    const f = await centre(frame(page));
    return { x: p.x - f.x, y: p.y - f.y };
  };
  const first = await inFrame();
  await page.getByRole("button", { name: "Reset layout" }).click();
  const places = await page.evaluate(async () => {
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      seen.push(
        [...document.querySelectorAll<HTMLElement>("[data-node]")]
          .map((el) => el.style.transform)
          .join("|"),
      );
    }
    return new Set(seen.slice(2)).size;
  });
  expect(places).toBe(1);
  const after = await inFrame();
  expect(Math.hypot(after.x - first.x, after.y - first.y)).toBeLessThan(2);
});

test("graph: places are kept between visits, and the graph is saved as an image (P18-03)", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Kept ${testInfo.project.name}` });
  const ids: Record<string, string> = {};
  for (const name of ["Una", "Vik", "Wen", "Xan"])
    ids[name] = (
      await api(page, "POST", `/novels/${novel.id}/codex`, { type: "character", name })
    ).id;
  for (const [from, to] of [
    ["Una", "Vik"],
    ["Vik", "Wen"],
    ["Wen", "Xan"],
  ] as const)
    await api(page, "POST", `/codex/entries/${ids[from] ?? ""}/relations`, { targetId: ids[to] });
  interface Place {
    entryId: string;
    x: number;
    y: number;
  }
  const kept = async () =>
    (await api<{ places: Place[] }>(page, "GET", `/novels/${novel.id}/graph`)).places;

  await page.goto(`/novels/${novel.id}/world/graph`);
  await settled(page);
  const drag = async (name: string, dx: number, dy: number) => {
    await frame(page).scrollIntoViewIfNeeded();
    const from = await centre(node(page, name));
    const box = await frame(page).boundingBox();
    if (!box) throw new Error("no frame");
    const to = { x: box.x + dx, y: box.y + dy };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    await settled(page);
  };
  await drag("Una", 50, 50);
  await expect.poll(async () => (await kept()).length).toBe(1);
  // Wen, not one that may have drifted under the toolbar on a small screen.
  await drag("Wen", 260, 60);
  await expect.poll(async () => (await kept()).length).toBe(2);
  const before = await kept();

  // After a reload both are where they were put: their distance matches what was kept.
  await page.reload();
  await settled(page);
  expect(await kept()).toEqual(before);
  await frame(page).scrollIntoViewIfNeeded();
  const una = await centre(node(page, "Una"));
  const wen = await centre(node(page, "Wen"));
  const at = (name: string) => before.find((p) => p.entryId === ids[name]) ?? { x: 0, y: 0 };
  const ratio = (wen.x - una.x) / (at("Wen").x - at("Una").x);
  expect(ratio).toBeGreaterThan(0);
  expect(Math.abs(wen.y - una.y - (at("Wen").y - at("Una").y) * ratio)).toBeLessThan(4);

  // Save as image: PNG of the whole graph, then SVG.
  const save = async (format: "PNG" | "SVG") => {
    await page.getByRole("button", { name: "Save as image" }).click();
    const dialog = page.getByRole("dialog", { name: "Save the graph as an image" });
    await dialog.getByRole("radio", { name: new RegExp(`^${format}`) }).check();
    if (format === "PNG") {
      await expectAccessible(page);
      await page.screenshot({ path: testInfo.outputPath("save-image.png") });
    }
    const downloading = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Save image" }).click();
    const download = await downloading;
    await expect(dialog).toHaveCount(0);
    const path = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(path);
    return { name: download.suggestedFilename(), bytes: await readFile(path) };
  };
  const png = await save("PNG");
  expect(png.name).toMatch(/^Kept-.*-graph\.png$/);
  expect(png.bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  // Twice the drawing's size, which is at least 480 wide.
  expect(png.bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(960);
  const svg = (await save("SVG")).bytes.toString("utf8");
  for (const name of ["Una", "Vik", "Wen", "Xan", "Characters"])
    expect(svg).toContain(`>${name}</text>`);
  expect(svg).toContain("@font-face");
  expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);

  // Reset layout asks first, then lets both go.
  await page.getByRole("button", { name: "Reset layout" }).click();
  const ask = page.getByRole("dialog", { name: "Reset the layout?" });
  await expect(ask).toContainText("The 2 entries you placed");
  expect(await kept()).toHaveLength(2);
  await ask.getByRole("button", { name: "Reset layout" }).click();
  await expect(ask).toHaveCount(0);
  await expect.poll(async () => (await kept()).length).toBe(0);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});
