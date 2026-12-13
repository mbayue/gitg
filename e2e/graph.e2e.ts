import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { analyzeMockRepository } from './helpers';

/**
 * The Graph workspace walking skeleton against `mock/gitg` (Spec #67 seam 4):
 * a completed analysis opens into the live Sigma WebGL graph beside the
 * docked Ask rail, the `[ Graph | Summary ]` switcher round-trips through
 * the URL, and a typed question streams an answer in the rail. Headless
 * Chromium renders WebGL through SwiftShader (playwright.config.ts).
 */
/** Pixels in the surface screenshot that differ from the card background. */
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
    const data = ctx.getImageData(0, 0, copy.width, copy.height).data;
    const bg = [data[0] ?? 255, data[1] ?? 255, data[2] ?? 255];
    let drawn = 0;
    for (let i = 0; i < data.length; i += 4) {
      const differs =
        Math.abs((data[i] ?? 255) - (bg[0] ?? 255)) > 30 ||
        Math.abs((data[i + 1] ?? 255) - (bg[1] ?? 255)) > 30 ||
        Math.abs((data[i + 2] ?? 255) - (bg[2] ?? 255)) > 30;
      if (differs) drawn += 1;
    }
    return drawn;
  }, shot.toString('base64'));
}

/** Viewport position of the largest file node, via the mounted Sigma instance. */
async function nodeScreenPosition(
  page: Page,
): Promise<{ key: string; x: number; y: number } | null> {
  await page.waitForTimeout(1_500);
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
          getNodeDisplayData: (key: string) => { size?: number } | undefined;
          graphToViewport: (point: { x: number; y: number }) => { x: number; y: number };
        }
      | undefined;
    if (sigma === undefined) return null;
    const graph = sigma.getGraph();
    let best: { key: string; x: number; y: number; size: number } | null = null;
    for (const key of graph.nodes()) {
      if (graph.getNodeAttribute(key, 'kind') !== 'file') continue;
      const display = sigma.getNodeDisplayData(key);
      if (display === undefined) continue;
      const size = display.size ?? 0;
      if (best === null || size > best.size) {
        // Display data carries normalized coords; viewport pixels need the conversion.
        const point = sigma.graphToViewport({
          x: Number(graph.getNodeAttribute(key, 'x')),
          y: Number(graph.getNodeAttribute(key, 'y')),
        });
        best = { key, x: point.x, y: point.y, size };
      }
    }
    return best === null ? null : { key: best.key, x: best.x, y: best.y };
  });
}

test.describe('graph workspace', () => {
  test('opens into the graph, toggles to summary, and answers in the rail', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);

    // The completed analysis lands on the graph, not a text summary.
    const graphSurface = page.locator('[data-graph-nodes]');
    await expect(graphSurface).toBeVisible();
    const nodeCount = Number(await graphSurface.getAttribute('data-graph-nodes'));
    expect(nodeCount).toBeGreaterThan(0);

    // Real rendering, not just data attributes: the composited screenshot of
    // the surface contains node/edge pixels unlike the card background.
    // (Direct WebGL readback is blank by design: Sigma does not preserve
    // its drawing buffer, so pixels are sampled from the screenshot.)
    const drawnPixels = await drawnPixelCount(page);
    expect(drawnPixels).toBeGreaterThan(200);

    // Clicking a known node position selects it (proves picking works).
    let selected = false;
    for (let attempt = 0; attempt < 3 && !selected; attempt += 1) {
      const target = await nodeScreenPosition(page);
      expect(target).not.toBeNull();
      if (target === null) break;
      const box = await page.locator('canvas.sigma-stage').boundingBox();
      expect(box).not.toBeNull();
      if (box === null) break;
      await page.mouse.click(box.x + target.x, box.y + target.y);
      selected =
        (await page.locator('[data-graph-nodes]').getAttribute('data-selected-node')) ===
        target.key;
    }
    expect(selected).toBe(true);
    await expect(page.getByRole('link', { name: 'Graph' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByLabel('Ask a question about this analysis')).toBeVisible();

    // The retired overview endpoint stays retired.
    const worldResponse = await request.get(`/api/v1/analyses/${analysis.id}/world`);
    expect(worldResponse.status()).toBe(404);

    // Summary is one switch away and the choice lives in the URL.
    await page.getByRole('link', { name: 'Summary' }).click();
    await expect(page).toHaveURL(/view=summary/);
    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    await expect(page.getByText('Files indexed')).toBeVisible();

    await page.getByRole('link', { name: 'Graph' }).click();
    await expect(page).toHaveURL(/view=graph/);
    await expect(page.locator('[data-graph-nodes]')).toBeVisible();

    // A typed question streams an answer into the docked rail (fake model).
    await page
      .getByLabel('Ask a question about this analysis')
      .fill('How many files were indexed?');
    await page.getByRole('button', { name: 'Ask' }).click();
    await expect(page.getByText('Files indexed').first()).toBeVisible({ timeout: 15_000 });

    // No horizontal overflow at this viewport (desktop and 390x844 alike).
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('restores the summary view from a shared link', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=summary`);

    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Summary' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});
