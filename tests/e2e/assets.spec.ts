import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { E2E_ORIGIN } from "./env.ts";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Phase 13 asset library (EXN-001, ADR-122/124): Library → Images (add with metadata and
// scope, a duplicate offered instead, edit, archive, trash, delete permanently), an image
// shown with a scene and a Codex entry, and Settings → Storage. Synthetic images only.

test.use({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from this pattern.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    const base = testInfo.project.use.extraHTTPHeaders ?? {};
    const address = (base["x-forwarded-for"] ?? "198.18.0.1").replace(/^198\.18\./, "198.24.");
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

/** A colour block unique to this project and use, so projects never collide as duplicates. */
async function picture(tag: string, use: string): Promise<Buffer> {
  const [r = 0, g = 0, b = 0] = createHash("sha256").update(`${tag}:${use}`).digest();
  return sharp({ create: { width: 640, height: 400, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();
}

async function sceneDetails(page: Page) {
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

test("images: add, find, edit, show with a scene, trash and delete; storage", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectConsoleErrors(page);
  const tag = testInfo.project.name;
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const novel = await api(page, "POST", "/novels", { title: `Images ${tag}` });
  const act = await api(page, "POST", `/novels/${novel.id}/acts`, { title: "Act One" });
  const chapter = await api(page, "POST", `/acts/${act.id}/chapters`, { title: "Shore" });
  await api(page, "POST", `/chapters/${chapter.id}/scenes`, { title: "Harbour" });

  // Library → Images: add a map for the whole library.
  await page.goto("/");
  await page.getByRole("tab", { name: "Images" }).click();
  await expect(page.getByRole("meter", { name: "Storage used" })).toBeVisible();
  await page.getByRole("button", { name: "Add image" }).click();
  const add = page.getByRole("dialog", { name: "Add an image" });
  const map = await picture(tag, "map");
  await add.getByLabel("Image file").setInputFiles({
    name: "coast.png",
    mimeType: "image/png",
    buffer: map,
  });
  const title = `Coast map ${tag}`;
  await add.getByLabel("Title").fill(title);
  await add.getByLabel("Alt text").fill("A coastline with a harbour and a lighthouse.");
  await add.getByLabel("Folder").fill("Maps");
  await add.getByLabel("Tags").fill("coast, harbour");
  await add.getByLabel("This is a map").check();
  await expect(add.getByLabel("Belongs to")).toHaveValue("account");
  await expectAccessible(page);
  await add.getByRole("button", { name: "Add image" }).click();
  await expect(add).toBeHidden();
  const card = page.getByRole("button", { name: title });
  await expect(card).toBeVisible();
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);

  // The same file again: offered, not stored twice.
  await page.getByRole("button", { name: "Add image" }).click();
  await add.getByLabel("Image file").setInputFiles({
    name: "coast-again.png",
    mimeType: "image/png",
    buffer: map,
  });
  await add.getByRole("button", { name: "Add image" }).click();
  await expect(add.getByRole("alert")).toContainText(`already in your library as “${title}”`);
  await add.getByRole("button", { name: "Open it" }).click();
  const detail = page.getByRole("dialog", { name: title });
  await expect(detail.getByRole("img", { name: /coastline/ })).toBeVisible();

  // Edit the caption; find it by its tag.
  await detail.getByLabel("Caption").fill("Drawn from the lighthouse gallery.");
  await detail.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Image saved").first()).toBeVisible();
  await detail.getByRole("button", { name: "Close dialog" }).click();
  await expect(detail).toBeHidden();
  await page.getByLabel("Find images").fill("lighthouse gallery");
  await expect(card).toBeVisible();
  await page.getByLabel("Find images").fill("");

  // Show it with a scene in Write.
  await page.goto(`/novels/${novel.id}/write`);
  let details = await sceneDetails(page);
  const images = details.getByRole("region", { name: /^Images for/ });
  await images.getByRole("button", { name: "Show an image" }).click();
  const chooser = page.getByRole("dialog", { name: /^Show an image with/ });
  await chooser.getByRole("button", { name: title }).click();
  await expect(chooser).toBeHidden();
  details = await sceneDetails(page);
  await expect(
    details.getByRole("region", { name: /^Images for/ }).getByRole("img", { name: /coastline/ }),
  ).toBeVisible();
  await expectAccessible(page);

  // Back in the library it lists where it is shown; trash it, then delete it permanently.
  await page.goto("/");
  await page.getByRole("tab", { name: "Images" }).click();
  await page.getByRole("button", { name: title }).click();
  await expect(detail.getByText("Scene: Harbour")).toBeVisible();
  await detail.getByRole("button", { name: "Move to trash" }).click();
  await expect(detail).toBeHidden();
  await expect(card).toBeHidden();
  await page.getByLabel("Show", { exact: true }).selectOption("trash");
  await page.getByRole("button", { name: title }).click();
  await detail.getByRole("button", { name: "Delete permanently…" }).click();
  const purge = page.getByRole("dialog", { name: "Delete this image permanently?" });
  await expect(purge.getByRole("list", { name: "Links cleared elsewhere" })).toContainText(
    "Shown with scenes",
  );
  await expectAccessible(page);
  await purge.getByRole("checkbox").check();
  await purge.getByRole("button", { name: "Delete permanently" }).click();
  await expect(purge).toBeHidden();
  await expect(page.getByRole("button", { name: title })).toBeHidden();

  // Settings → Storage shows the meter and, for the owner, the limit.
  await page.goto("/settings");
  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(page.getByRole("meter", { name: "Storage used" })).toBeVisible();
  await expect(page.getByLabel("Limit (GB)")).toHaveValue(/^\d+$/);
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});
