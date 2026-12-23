import { expect, test } from "@playwright/test";
import {
  collectConsoleErrors,
  expectAccessible,
  expectNoHorizontalOverflow,
  signInThroughForm,
} from "./helpers.ts";

// Runs once per browser × viewport project (Chromium/WebKit at 1440/1280/768/390).

test("unauthenticated visitors are sent to sign-in, and the API refuses them", async ({
  page,
  request,
}) => {
  for (const path of ["/", "/settings"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in$/);
  }
  const api = await request.get("/api/v1/me");
  expect(api.status()).toBe(401);
  expect((await api.json()) as unknown).toMatchObject({ error: { code: "unauthenticated" } });
});

test("pages carry a nonce-based CSP and security headers", async ({ request }) => {
  const response = await request.get("/sign-in");
  const headers = response.headers();
  expect(headers["content-security-policy"]).toMatch(
    /script-src 'self' 'nonce-[^']+' 'strict-dynamic'/,
  );
  expect(headers["content-security-policy"]).not.toContain("unsafe-eval");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-powered-by"]).toBeUndefined();
});

test("sign in, use the shell, persist the theme, sign out", async ({ page }) => {
  const errors = collectConsoleErrors(page);

  await signInThroughForm(page, "definitely the wrong password");
  await expect(page.locator("form").getByRole("alert")).toHaveText(
    "Email or password is incorrect.",
  );

  await signInThroughForm(page);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);

  // The default look is the dark "Codex night" theme (ADR-049).
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // The logo mark and the brand icons load (served from /brand, outside the auth proxy).
  const images = page.locator('img[src^="/brand/"]');
  await expect(images.first()).toBeVisible();
  expect(await images.count()).toBeGreaterThan(3);
  await expect
    .poll(() =>
      images.evaluateAll((all) =>
        all.every(
          (img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0,
        ),
      ),
    )
    .toBe(true);

  // Settings → Appearance: pick Light; the server acknowledges before "Saved" shows.
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.getByRole("radio", { name: "Light" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);

  // Persisted on the server: survives a reload (rendered server-side, no flash).
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("radio", { name: "Light" })).toBeChecked();

  // The top-bar theme menu changes it too, and the page stays accessible in dark mode.
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/me/preferences") &&
      response.request().method() === "PATCH" &&
      response.status() === 200,
  );
  await page.getByRole("button", { name: /^Theme:/ }).click();
  await page.getByRole("menuitem", { name: /Dark/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await saved;
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expectAccessible(page);

  // "Match system" is still offered; leave the shared account on the default (Dark).
  await page.getByRole("radio", { name: "Match system" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "system");
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  // Keyboard: the account menu opens from the keyboard and Escape closes it.
  await page.getByRole("button", { name: "Account" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu", { name: "Account" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Account" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Account" })).toBeFocused();

  // Sign out from the account menu.
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);

  expect(errors).toEqual([]);
});

test("unknown pages show the 404 page", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "This page doesn't exist" })).toBeVisible();
});

test("can be installed as an app: manifest, icons, window colour, no service worker (UI-015)", async ({
  page,
  browserName,
}) => {
  // Signed out: the browser fetches these files without a session.
  await page.goto("/sign-in");
  const link = page.locator('link[rel="manifest"]');
  await expect(link).toHaveAttribute("href", "/manifest.webmanifest");
  const response = await page.request.get("/manifest.webmanifest");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = (await response.json()) as {
    name: string;
    display: string;
    start_url: string;
    scope: string;
    icons: { src: string; sizes: string; purpose: string }[];
  };
  expect(manifest).toMatchObject({
    name: "PoiesisCodex",
    display: "standalone",
    start_url: "/",
    scope: "/",
  });
  expect(manifest.icons.map((icon) => `${icon.purpose} ${icon.sizes}`)).toEqual([
    "any 192x192",
    "any 512x512",
    "maskable 512x512",
  ]);
  for (const icon of manifest.icons) {
    const size = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${String(image.naturalWidth)}x${String(image.naturalHeight)}`;
    }, icon.src);
    expect(size).toBe(icon.sizes);
  }
  if (browserName === "chromium") {
    // The browser's own verdict. Test windows are private ones, which never install.
    const session = await page.context().newCDPSession(page);
    const { installabilityErrors } = await session.send("Page.getInstallabilityErrors");
    expect(
      installabilityErrors.map((e) => e.errorId).filter((id) => id !== "in-incognito"),
    ).toEqual([]);
  }

  // The window takes the colour of the top bar, also right after a change of theme.
  await signInThroughForm(page);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  const colours = () =>
    page.evaluate(() => ({
      window: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
      bar: getComputedStyle(document.documentElement).getPropertyValue("--surface").trim(),
    }));
  await page.goto("/settings");
  for (const theme of ["Light", "Dark"]) {
    await page.getByRole("radio", { name: theme }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase());
    await expect.poll(async () => (await colours()).window).toBe((await colours()).bar);
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await page.reload();
    expect((await colours()).window).toBe((await colours()).bar);
  }
  expect(
    await page.evaluate(async () =>
      "serviceWorker" in navigator ? (await navigator.serviceWorker.getRegistrations()).length : 0,
    ),
  ).toBe(0);
});
