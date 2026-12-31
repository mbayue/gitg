import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * WebGL render proof in both themes at both project viewports: screenshot
 * pixels drawn by Sigma (not merely `data-graph-nodes`, which is computed
 * from input data and passes on a blank canvas), plus a canvas click on a
 * known node asserting `data-selected-node`. The theme is set before the
 * workspace loads so the canvas paints with that palette from frame one.
 */
async function drawnPixelCount(page: Page): Promise<number> {
  const shot = await page.locator('[data-graph-nodes]').screenshot();
  return page.evaluate(async (base64) => {
    const img = new Image();
    const loaded = Promise.withResolvers<void>();
    img.onload = () => loaded.resolve();
    img.onerror = () => loaded.reject(new Error('screenshot decode failed'));
    img.src = `data:image/png;base64,${base64}`;
    await loaded.promise;
    const copy = document.createElement('canvas');
    copy.width = img.width;
    copy.height = img.height;
    const ctx = copy.getContext('2d');
    if (ctx === null) return 0;
    ctx.drawImage(img, 0, 0);
    const margin = 24;
    if (copy.width <= margin * 2 || copy.height <= margin * 2) return 0;
    const data = ctx.getImageData(0, 0, copy.width, copy.height).data;
    const bgIndex = (margin * copy.width + margin) * 4;
    const bg = [data[bgIndex] ?? 255, data[bgIndex + 1] ?? 255, data[bgIndex + 2] ?? 255];
    let drawn = 0;
    for (let y = margin; y < copy.height - margin; y += 1) {
      for (let x = margin; x < copy.width - margin; x += 1) {
        const i = (y * copy.width + x) * 4;
        if (
          Math.abs((data[i] ?? 255) - (bg[0] ?? 255)) > 30 ||
          Math.abs((data[i + 1] ?? 255) - (bg[1] ?? 255)) > 30 ||
          Math.abs((data[i + 2] ?? 255) - (bg[2] ?? 255)) > 30
        ) {
          drawn += 1;
        }
      }
    }
    return drawn;
  }, shot.toString('base64'));
}

async function nodeScreenPosition(
  page: Page,
): Promise<{ key: string; x: number; y: number } | null> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-graph-nodes] > div') as
      | (HTMLDivElement & { __gitgSigma?: unknown })
      | null;
    const sigma = host?.__gitgSigma as
      | {
          getGraph: () => {
            nodes: () => string[];
            getNodeAttribute: (key: string, attr: string) => unknown;
          };
          getNodeDisplayData: (key: string) => { size?: number; visibility?: string } | undefined;
          graphToViewport: (point: { x: number; y: number }) => { x: number; y: number };
        }
      | undefined;
    if (sigma === undefined) return null;
    const graph = sigma.getGraph();
    const stageWidth = host?.clientWidth ?? 0;
    const stageHeight = host?.clientHeight ?? 0;
    let best: { key: string; x: number; y: number; size: number } | null = null;
    for (const key of graph.nodes()) {
      if (graph.getNodeAttribute(key, 'kind') !== 'file') continue;
      const displayData = sigma.getNodeDisplayData(key);
      if (displayData === undefined || displayData.visibility === 'hidden') continue;
      const size = displayData.size ?? 0;
      const point = sigma.graphToViewport({
        x: Number(graph.getNodeAttribute(key, 'x')),
        y: Number(graph.getNodeAttribute(key, 'y')),
      });
      if (point.x < 0 || point.y < 0 || point.x > stageWidth || point.y > stageHeight) continue;
      if (best === null || size > best.size) best = { key, x: point.x, y: point.y, size };
    }
    return best === null ? null : { key: best.key, x: best.x, y: best.y };
  });
}

test.describe('webgl render in both themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`draws graph pixels and selects a node by canvas click (${theme})`, async ({
      page,
      request,
    }, testInfo) => {
      test.setTimeout(180_000);
      const analysis = await analyzeMockRepository(request);
      await page.goto('/');
      await page.evaluate((value) => localStorage.setItem('gitg-theme', value), theme);
      await page.goto(`/analyses/${analysis.id}?view=graph`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const surface = page.locator('[data-graph-nodes]');
      await expect(surface).toBeVisible();
      expect(Number(await surface.getAttribute('data-graph-nodes'))).toBeGreaterThan(0);

      // Let the bounded layout settle so pixels and click targets are stable.
      await page.waitForTimeout(2_500);
      const pixels = await drawnPixelCount(page);
      // Wide margin: the desktop frame holds thousands of node/edge pixels;
      // the short mobile stage holds far fewer, but never zero.
      expect(pixels, `${theme} drawn pixels`).toBeGreaterThan(
        testInfo.project.name === 'desktop' ? 500 : 50,
      );

      let selected = false;
      for (let attempt = 0; attempt < 4 && !selected; attempt += 1) {
        const target = await nodeScreenPosition(page);
        expect(target).not.toBeNull();
        if (target === null) break;
        await page.locator('canvas.sigma-stage').scrollIntoViewIfNeeded();
        const box = await page.locator('canvas.sigma-stage').boundingBox();
        expect(box).not.toBeNull();
        if (box === null) break;
        await page.mouse.click(box.x + target.x, box.y + target.y);
        selected = (await surface.getAttribute('data-selected-node')) === target.key;
      }
      expect(selected, `${theme} canvas click selected a node`).toBe(true);
    });
  }
});
