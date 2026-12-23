import type { Page } from "@playwright/test";

// How smoothly the graph moves (P17-06, EXN-014): frames from "Reset layout" until it rests,
// and frames while an entry is dragged about. Runs in the page's own animation frames.

export interface MotionResult {
  entries: number;
  links: number;
  settleMs: number;
  settleFps: number;
  dragFps: number;
  /** The slowest of 20 frames (95th percentile), over both. */
  frameP95Ms: number;
  /** The longest single pause, working out the starting layout included. */
  longestFrameMs: number;
}

export async function measureGraphMotion(page: Page): Promise<MotionResult> {
  const frame = page.getByTestId("graph-frame");
  await page.locator('[data-testid="graph-frame"][data-settled="true"]').waitFor();
  await frame.scrollIntoViewIfNeeded();
  const settle = page.evaluate(async () => {
    const box = document.querySelector<HTMLElement>("[data-testid=graph-frame]");
    const reset = [...document.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Reset layout"),
    );
    if (!box || !reset) throw new Error("no graph");
    const start = performance.now();
    const frames: number[] = [];
    let last = start;
    reset.click();
    do {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      frames.push(now - last);
      last = now;
    } while (box.dataset.settled !== "true" && last - start < 20_000);
    return { ms: last - start, frames };
  });
  const settled = await settle;
  const node = page.locator("[data-node]").first();
  const at = await node.boundingBox();
  const box = await frame.boundingBox();
  if (!at || !box) throw new Error("no entry");
  const x = at.x + at.width / 2;
  const y = at.y + at.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 12, { steps: 3 });
  const dragging = page.evaluate(async () => {
    const frames: number[] = [];
    const start = performance.now();
    let last = start;
    while (last - start < 2500) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    return frames;
  });
  for (let i = 0; i < 40; i += 1) {
    await page.mouse.move(
      box.x + box.width * (0.5 + 0.3 * Math.cos(i / 5)),
      box.y + box.height * (0.5 + 0.3 * Math.sin(i / 5)),
    );
    await page.waitForTimeout(40);
  }
  const drag = await dragging;
  await page.mouse.up();
  const fps = (frames: number[]) =>
    Math.round((10_000 * frames.length) / frames.reduce((sum, f) => sum + f, 0)) / 10;
  const all = [...settled.frames, ...drag].sort((a, b) => a - b);
  return {
    entries: await page.locator("[data-node]").count(),
    links:
      Number(await frame.getAttribute("data-relations")) +
      Number(await frame.getAttribute("data-together")),
    settleMs: Math.round(settled.ms),
    settleFps: fps(settled.frames),
    dragFps: fps(drag),
    longestFrameMs: Math.round(all[all.length - 1] ?? 0),
    frameP95Ms: Math.round((all[Math.floor(all.length * 0.95)] ?? 0) * 10) / 10,
  };
}
