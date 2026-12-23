import { createHash } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 14 atlas (EXN-004, ADR-129), P14-05: World → Atlas on a library map. Add a layer;
// place markers by clicking, by Enter at the crosshair and by entering a position; draw a
// region point by point; markers stay on their spot of the picture when zoomed and when the
// window is resized (MP§11 P14 gate); hide a layer; move a marker; delete a layer (its
// features stay) and a feature; "On maps" on a Codex entry and in a scene's details opens
// the Atlas at the feature. Synthetic picture only.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.28.");
    await use({ ...base, "x-forwarded-for": address });
  },
});

interface Point {
  x: number;
  y: number;
}
interface Feature {
  id: string;
  label: string;
  layerId: string | null;
  points: Point[];
}

async function api<T = { id: string }>(page: Page, method: string, url: string, body?: unknown) {
  const response = await page.request.fetch(`${E2E_ORIGIN}/api/v1${url}`, {
    method,
    headers: { origin: E2E_ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  expect(response.ok(), `${method} ${url}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

/** A colour block unique to this project, with a darker band so it isn't a plain colour. */
async function picture(tag: string): Promise<Buffer> {
  const [r = 0, g = 0, b = 0] = createHash("sha256").update(`atlas:${tag}`).digest();
  const band = await sharp({
    create: { width: 1200, height: 80, channels: 3, background: { r: 20, g: 40, b: 60 } },
  })
    .png()
    .toBuffer();
  return sharp({ create: { width: 1200, height: 800, channels: 3, background: { r, g, b } } })
    .composite([{ input: band, top: 360, left: 0 }])
    .png()
    .toBuffer();
}

async function features(page: Page, mapId: string): Promise<Feature[]> {
  return (await api<{ features: Feature[] }>(page, "GET", `/maps/${mapId}`)).features;
}

const pictureOf = (page: Page) => page.getByTestId("map-picture");

/** Clicks the map at a fraction of the picture as it is shown now. */
async function clickMap(page: Page, x: number, y: number) {
  // While placing, the instructions above the map are drawn first; wait for them.
  await expect(page.getByTestId("map-frame")).toBeFocused();
  // …and for the map to stay put (no scroll still under way) before measuring it.
  let box = await pictureOf(page).boundingBox();
  await expect
    .poll(async () => {
      const now = await pictureOf(page).boundingBox();
      const same = JSON.stringify(now) === JSON.stringify(box);
      box = now;
      return same;
    })
    .toBe(true);
  if (!box) throw new Error("no picture");
  await page.mouse.click(box.x + x * box.width, box.y + y * box.height);
}

/** Where the marker labelled `label` is drawn, as a fraction of the picture shown now. */
async function drawnAt(page: Page, label: string): Promise<Point> {
  return pictureOf(page).evaluate((node, text) => {
    const box = node.getBoundingClientRect();
    const labels = [...node.querySelectorAll("svg text")];
    const found = labels.find((el) => el.textContent === text);
    const circle = found?.parentElement?.querySelector("circle");
    if (!circle) throw new Error(`no marker ${text}`);
    const dot = circle.getBoundingClientRect();
    return {
      x: (dot.left + dot.width / 2 - box.left) / box.width,
      y: (dot.top + dot.height / 2 - box.top) / box.height,
    };
  }, label);
}

async function expectDrawnAt(page: Page, label: string, point: Point) {
  const at = await drawnAt(page, label);
  expect(Math.abs(at.x - point.x), `${label} across`).toBeLessThan(0.004);
  expect(Math.abs(at.y - point.y), `${label} down`).toBeLessThan(0.004);
}

async function sceneDetails(page: Page): Promise<Locator> {
  const aside = page.getByRole("complementary", { name: "Scene details" });
  const dialog = page.getByRole("dialog", { name: "Scene details" });
  const show = page.getByRole("button", { name: "Show scene details" });
  await expect(aside.or(dialog).or(show).first()).toBeVisible();
  if (await aside.isVisible()) return aside;
  if (await dialog.isVisible()) return dialog;
  await show.click();
  await expect(dialog).toBeVisible();
  return dialog;
}

test("atlas: layers, markers and regions on a library map; On maps", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Atlas ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  const scene = await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Harbour" });
  const tower = await api(page, "POST", `/novels/${novel.id}/codex`, {
    type: "location",
    name: `Tower ${tag}`,
  });

  // No maps yet: the Atlas says how to get one.
  await page.goto(`/novels/${novel.id}/world/atlas`);
  await expect(page.getByRole("heading", { name: "Atlas", level: 1 })).toBeVisible();
  await expect(page.getByText("No maps yet.")).toBeVisible();
  await expectAccessible(page);

  // A library image marked Map, for this novel.
  const upload = await page.request.post(`${E2E_ORIGIN}/api/v1/library-assets`, {
    headers: { origin: E2E_ORIGIN },
    multipart: {
      file: { name: "coast.png", mimeType: "image/png", buffer: await picture(tag) },
      title: `Coast ${tag}`,
      altText: "A coastline with a dark band across the middle.",
      isMap: "true",
      scope: JSON.stringify({ level: "novel", novelId: novel.id }),
    },
  });
  expect(upload.status(), await upload.text()).toBe(201);
  const map = (await upload.json()) as { id: string };
  await page.reload();
  await expect(page.getByLabel("Map", { exact: true })).toHaveValue(map.id);
  await expect(pictureOf(page).locator("img")).toHaveJSProperty("complete", true);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // A layer.
  await page.getByRole("button", { name: "Add layer" }).click();
  let dialog = page.getByRole("dialog", { name: "Add a layer" });
  await dialog.getByLabel("Layer name", { exact: true }).fill("Towns");
  await dialog.getByRole("button", { name: "Add layer" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("checkbox", { name: /Show Towns/ })).toBeChecked();

  // A marker by keyboard: Add marker, then Enter places it at the crosshair (the middle).
  await page.getByRole("button", { name: "Add marker" }).click();
  await expect(page.getByTestId("map-frame")).toBeFocused();
  await page.keyboard.press("Enter");
  dialog = page.getByRole("dialog", { name: "Add a marker" });
  await expect(dialog.getByLabel("Across (%)", { exact: true })).toHaveValue("50");
  await expect(dialog.getByLabel("Down (%)", { exact: true })).toHaveValue("50");
  await dialog.getByLabel("Label", { exact: true }).fill("Midpoint");
  await dialog.getByRole("button", { name: "Add marker" }).click();
  await expect(dialog).toBeHidden();

  // A marker by clicking, on the Towns layer, linked to the tower and the scene.
  await page.getByRole("button", { name: "Add marker" }).click();
  await clickMap(page, 0.25, 0.3);
  dialog = page.getByRole("dialog", { name: "Add a marker" });
  await dialog.getByLabel("Label", { exact: true }).fill("Harbour Town");
  await dialog.getByLabel("Layer", { exact: true }).selectOption({ label: "Towns" });
  await dialog.getByLabel("Link an entry", { exact: true }).selectOption({ label: `Tower ${tag}` });
  await dialog
    .getByLabel("Link a scene", { exact: true })
    .selectOption({ label: "Shore: Harbour" });
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Add marker" }).click();
  await expect(dialog).toBeHidden();

  // A marker by entering its position.
  await page.getByRole("button", { name: "Add marker" }).click();
  await page.getByRole("button", { name: "Enter a position…" }).click();
  dialog = page.getByRole("dialog", { name: "Add a marker" });
  await dialog.getByLabel("Label", { exact: true }).fill("Lighthouse");
  await dialog.getByLabel("Across (%)", { exact: true }).fill("80");
  await dialog.getByLabel("Down (%)", { exact: true }).fill("120");
  await expect(
    dialog.getByText("Enter both positions as percentages from 0 to 100."),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add marker" })).toBeDisabled();
  await dialog.getByLabel("Down (%)", { exact: true }).fill("75");
  await dialog.getByRole("button", { name: "Add marker" }).click();
  await expect(dialog).toBeHidden();

  // A region, point by point.
  await page.getByRole("button", { name: "Draw region" }).click();
  await clickMap(page, 0.55, 0.15);
  await clickMap(page, 0.75, 0.2);
  await expect(page.getByRole("button", { name: "Finish region" })).toBeDisabled();
  await clickMap(page, 0.65, 0.4);
  await page.getByRole("button", { name: "Finish region" }).click();
  dialog = page.getByRole("dialog", { name: "Add a region" });
  await expect(dialog.getByText("3 points.")).toBeVisible();
  await dialog.getByLabel("Label", { exact: true }).fill("Saltmarsh");
  await dialog.getByRole("button", { name: "Add region" }).click();
  await expect(dialog).toBeHidden();

  // The list holds everything on the map.
  const list = page.getByRole("region", { name: /Markers and regions/ });
  for (const label of ["Midpoint", "Harbour Town", "Lighthouse", "Saltmarsh"])
    await expect(list.getByRole("button", { name: new RegExp(label) })).toBeVisible();
  let stored = await features(page, map.id);
  const point = (label: string) =>
    stored.find((f) => f.label === label)?.points[0] ?? { x: -1, y: -1 };
  expect(Math.abs(point("Harbour Town").x - 0.25)).toBeLessThan(0.01);
  expect(Math.abs(point("Harbour Town").y - 0.3)).toBeLessThan(0.01);
  expect(point("Lighthouse")).toEqual({ x: 0.8, y: 0.75 });
  expect(stored.find((f) => f.label === "Saltmarsh")?.points).toHaveLength(3);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // Markers stay on their spot of the picture: as drawn, zoomed in, and after a resize.
  for (const label of ["Harbour Town", "Lighthouse", "Midpoint"])
    await expectDrawnAt(page, label, point(label));
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByTestId("map-frame")).toHaveAttribute("data-zoom", "1.5625");
  await expectDrawnAt(page, "Midpoint", point("Midpoint"));
  await page.getByTestId("map-frame").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expectDrawnAt(page, "Midpoint", point("Midpoint"));
  const viewport = page.viewportSize();
  if (viewport) {
    await page.setViewportSize({
      width: Math.round(viewport.width * 0.8),
      height: viewport.height,
    });
    await expectDrawnAt(page, "Midpoint", point("Midpoint"));
    await page.setViewportSize(viewport);
  }
  await page.getByRole("button", { name: "Reset view" }).click();
  await expect(page.getByTestId("map-frame")).toHaveAttribute("data-zoom", "1");

  // Hiding a layer hides its markers; the list still names them.
  await page.getByRole("checkbox", { name: /Show Towns/ }).uncheck();
  await expect(pictureOf(page).locator("svg text", { hasText: "Harbour Town" })).toHaveCount(0);
  await expect(list.getByText("Towns (hidden)")).toBeVisible();
  // Choosing it in the list shows its layer again and selects it.
  await list.getByRole("button", { name: /Harbour Town/ }).click();
  const selected = page.getByRole("region", { name: "Selected: Harbour Town" });
  await expect(selected).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Show Towns/ })).toBeChecked();
  await expect(selected.getByRole("button", { name: `Tower ${tag}` })).toBeVisible();
  await expect(selected.getByRole("link", { name: "Scene: Harbour" })).toBeVisible();

  // Move it by clicking its new place.
  await page.getByRole("button", { name: "Reset view" }).click();
  await selected.getByRole("button", { name: "Move" }).click();
  await clickMap(page, 0.3, 0.6);
  await expect(page.getByText("Moved “Harbour Town”", { exact: true })).toBeVisible();
  stored = await features(page, map.id);
  expect(Math.abs(point("Harbour Town").x - 0.3)).toBeLessThan(0.01);
  expect(Math.abs(point("Harbour Town").y - 0.6)).toBeLessThan(0.01);

  // On maps, on the Codex entry: the link opens the Atlas at the marker.
  await page.goto(`/novels/${novel.id}/write?openEntry=${tower.id}`);
  const entry = page
    .getByRole("complementary", { name: /Codex entry/ })
    .or(page.getByRole("dialog", { name: /Codex entry/ }));
  await entry.getByRole("tab", { name: "On maps" }).click();
  const onMaps = entry.getByRole("region", { name: `On maps: Tower ${tag}` });
  await expect(onMaps.getByText(`Marker on Coast ${tag}`)).toBeVisible();
  await expectAccessible(page);
  await onMaps.getByRole("link", { name: "Harbour Town" }).click();
  await expect(page).toHaveURL(/world\/atlas/);
  if (await page.getByRole("dialog", { name: /Codex entry/ }).isVisible())
    await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Selected: Harbour Town" })).toBeVisible();

  // On maps, in the scene's details.
  await page.goto(`/novels/${novel.id}/write?scene=${scene.id}`);
  const details = await sceneDetails(page);
  await expect(
    details.getByRole("region", { name: "On maps: Harbour" }).getByRole("link", {
      name: "Harbour Town",
    }),
  ).toBeVisible();

  // Delete the layer: its marker stays, on no layer. Then delete a marker.
  await page.goto(`/novels/${novel.id}/world/atlas?map=${map.id}`);
  await page.getByRole("button", { name: "Delete layer Towns" }).click();
  const confirmLayer = page.getByRole("dialog", { name: "Delete the layer “Towns”?" });
  await expect(confirmLayer.getByText("Its 1 markers and regions stay on the map")).toBeVisible();
  await confirmLayer.getByRole("button", { name: "Delete layer" }).click();
  await expect(confirmLayer).toBeHidden();
  await expect(page.getByText("No layers.", { exact: false })).toBeVisible();
  stored = await features(page, map.id);
  expect(stored.find((f) => f.label === "Harbour Town")?.layerId).toBeNull();
  await list.getByRole("button", { name: /Lighthouse/ }).click();
  await page
    .getByRole("region", { name: "Selected: Lighthouse" })
    .getByRole("button", { name: "Delete" })
    .click();
  const confirm = page.getByRole("dialog", { name: "Delete “Lighthouse”?" });
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toBeHidden();
  await expect(list.getByRole("button", { name: /Lighthouse/ })).toHaveCount(0);
  expect((await features(page, map.id)).map((f) => f.label).sort()).toEqual([
    "Harbour Town",
    "Midpoint",
    "Saltmarsh",
  ]);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});
