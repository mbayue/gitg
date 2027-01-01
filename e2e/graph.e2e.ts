import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * The Graph workspace walking skeleton against `mock/gitg` (Spec #67 seam 4):
 * completed analyses open on Summary and switch via `[ Summary | Graph ]` into
 * the live Sigma WebGL graph beside the docked Ask rail, round-tripping
 * through the URL while a typed question streams an answer in the rail.
 * Headless Chromium renders WebGL through SwiftShader (playwright.config.ts).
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
    const margin = 24;
    if (copy.width <= margin * 2 || copy.height <= margin * 2) return 0;
    const data = ctx.getImageData(0, 0, copy.width, copy.height).data;
    // Sample the interior background; (0, 0) is the rounded card corner
    // over the sky backdrop, which differs from the card interior everywhere.
    const bgIndex = (margin * copy.width + margin) * 4;
    const bg = [data[bgIndex] ?? 255, data[bgIndex + 1] ?? 255, data[bgIndex + 2] ?? 255];
    let drawn = 0;
    for (let y = margin; y < copy.height - margin; y += 1) {
      for (let x = margin; x < copy.width - margin; x += 1) {
        const i = (y * copy.width + x) * 4;
        const differs =
          Math.abs((data[i] ?? 255) - (bg[0] ?? 255)) > 30 ||
          Math.abs((data[i + 1] ?? 255) - (bg[1] ?? 255)) > 30 ||
          Math.abs((data[i + 2] ?? 255) - (bg[2] ?? 255)) > 30;
        if (differs) drawn += 1;
      }
    }
    return drawn;
  }, shot.toString('base64'));
}

/** Viewport position of the largest file node, via the mounted Sigma instance. */
async function nodeScreenPosition(
  page: Page,
): Promise<{ key: string; x: number; y: number; gx: number; gy: number } | null> {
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
          getNodeDisplayData: (key: string) => { size?: number; visibility?: string } | undefined;
          graphToViewport: (point: { x: number; y: number }) => { x: number; y: number };
        }
      | undefined;
    if (sigma === undefined) return null;
    const graph = sigma.getGraph();
    const stageWidth = host?.clientWidth ?? 0;
    const stageHeight = host?.clientHeight ?? 0;
    let best: { key: string; x: number; y: number; gx: number; gy: number; size: number } | null =
      null;
    let fallback: {
      key: string;
      x: number;
      y: number;
      gx: number;
      gy: number;
      size: number;
    } | null = null;
    for (const key of graph.nodes()) {
      if (graph.getNodeAttribute(key, 'kind') !== 'file') continue;
      const displayData = sigma.getNodeDisplayData(key);
      if (displayData === undefined || displayData.visibility === 'hidden') continue;
      const size = displayData.size ?? 0;
      const gx = Number(graph.getNodeAttribute(key, 'x'));
      const gy = Number(graph.getNodeAttribute(key, 'y'));
      // Display data carries normalized coords; viewport pixels need the conversion.
      const point = sigma.graphToViewport({ x: gx, y: gy });
      if (fallback === null || size > fallback.size) {
        fallback = { key, x: point.x, y: point.y, gx, gy, size };
      }
      // A selection camera flight can leave the largest node offscreen;
      // only a point inside the stage can be clicked or dragged.
      if (point.x < 0 || point.y < 0 || point.x > stageWidth || point.y > stageHeight) continue;
      if (best === null || size > best.size) {
        best = { key, x: point.x, y: point.y, gx, gy, size };
      }
    }
    const picked = best ?? fallback;
    return picked === null
      ? null
      : { key: picked.key, x: picked.x, y: picked.y, gx: picked.gx, gy: picked.gy };
  });
}

/** Graph-space coordinates of one node key, via the mounted Sigma instance. */
async function nodeGraphCoords(page: Page, key: string): Promise<{ x: number; y: number } | null> {
  return page.evaluate((nodeKey) => {
    const host = document.querySelector('[data-graph-nodes] > div') as
      | (HTMLDivElement & { __gitgSigma?: unknown })
      | null;
    const sigma = host?.__gitgSigma as
      | {
          getGraph: () => {
            hasNode: (candidate: string) => boolean;
            getNodeAttribute: (candidate: string, attr: string) => unknown;
          };
        }
      | undefined;
    if (sigma === undefined) return null;
    const graph = sigma.getGraph();
    if (!graph.hasNode(nodeKey)) return null;
    return {
      x: Number(graph.getNodeAttribute(nodeKey, 'x')),
      y: Number(graph.getNodeAttribute(nodeKey, 'y')),
    };
  }, key);
}

test.describe('graph workspace', () => {
  test('opens into the graph, toggles to summary, and answers in the rail', async ({
    page,
    request,
  }, testInfo) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    // The dark projects really run the workspace dark (system scheme, no saved choice).
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      testInfo.project.use.colorScheme === 'dark' ? 'dark' : 'light',
    );

    // The graph view renders the live Sigma stage with no sky backdrop.
    const graphSurface = page.locator('[data-graph-nodes]');
    await expect(graphSurface).toBeVisible();
    await expect(page.getByTestId('sky')).toHaveCount(0);
    const nodeCount = Number(await graphSurface.getAttribute('data-graph-nodes'));
    expect(nodeCount).toBeGreaterThan(0);

    if (testInfo.project.name.startsWith('desktop')) {
      const stageBox = await graphSurface.boundingBox();
      expect(stageBox?.height ?? 0).toBeGreaterThanOrEqual(650);
      const separator = page.getByRole('separator', {
        name: 'Resize graph and inspector panels',
      });
      await expect(separator).toBeVisible();
      const beforeWidth = stageBox?.width ?? 0;
      await separator.focus();
      await page.keyboard.press('ArrowLeft');
      await expect
        .poll(async () => (await graphSurface.boundingBox())?.width ?? beforeWidth)
        .toBeLessThan(beforeWidth);
      await page.keyboard.press('ArrowRight');
    } else {
      const sheet = page.getByRole('region', { name: 'Workspace sheet' });
      await expect(sheet).toHaveAttribute('data-sheet-detent', 'peek');
      await page.getByRole('button', { name: 'Expand panel' }).click();
      await expect(sheet).toHaveAttribute('data-sheet-detent', 'expanded');
      const expandedGraphBox = await graphSurface.boundingBox();
      expect(expandedGraphBox?.height ?? 0).toBeGreaterThanOrEqual(180);
      const expandedOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(expandedOverflow).toBeLessThanOrEqual(0);
      await page.getByRole('button', { name: 'Collapse panel' }).click();
      await expect(sheet).toHaveAttribute('data-sheet-detent', 'peek');
    }

    // Real rendering, not just data attributes: the composited screenshot of
    // the surface contains node/edge pixels unlike the card background.
    // (Direct WebGL readback is blank by design: Sigma does not preserve
    // its drawing buffer, so pixels are sampled from the screenshot.)
    const drawnPixels = await drawnPixelCount(page);
    expect(drawnPixels).toBeGreaterThan(500);

    // The toolbar sits above the graph pane, so bring the canvas into the
    // viewport before mouse coordinates are computed from its box.
    await page.locator('canvas.sigma-stage').scrollIntoViewIfNeeded();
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

    // Native Sigma node dragging moves the node in graph space.
    await page.locator('canvas.sigma-stage').scrollIntoViewIfNeeded();
    const dragTarget = await nodeScreenPosition(page);
    expect(dragTarget).not.toBeNull();
    if (dragTarget !== null) {
      const dragBox = await page.locator('canvas.sigma-stage').boundingBox();
      expect(dragBox).not.toBeNull();
      const before = await nodeGraphCoords(page, dragTarget.key);
      expect(before).not.toBeNull();
      if (dragBox !== null && before !== null) {
        const dx = dragTarget.x < dragBox.width / 2 ? 60 : -60;
        const dy = dragTarget.y < dragBox.height / 2 ? 40 : -40;
        await page.mouse.move(dragBox.x + dragTarget.x, dragBox.y + dragTarget.y);
        await page.mouse.down();
        await page.mouse.move(dragBox.x + dragTarget.x + dx, dragBox.y + dragTarget.y + dy, {
          steps: 8,
        });
        await page.mouse.up();
        await page.waitForTimeout(300);
        const after = await nodeGraphCoords(page, dragTarget.key);
        expect(after).not.toBeNull();
        expect(after?.x !== before.x || after?.y !== before.y).toBe(true);
      }
    }
    await expect(page.getByRole('link', { name: 'Graph' })).toHaveAttribute('aria-current', 'page');
    await page.getByRole('tab', { name: 'Ask' }).click();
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
    await expect(page.getByTestId('sky')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Summary' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('returns to summary on browser back after selecting a node in graph', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);
    await expect(page.getByRole('main', { name: 'Analysis summary' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: 'Workspace view' }).getByRole('link'),
    ).toHaveText(['Summary', 'Graph']);

    await page.getByRole('link', { name: 'Graph' }).click();
    await expect(page.getByRole('main', { name: 'Graph workspace' })).toBeVisible();
    await expect(page.locator('[data-graph-nodes]')).toBeVisible();

    await page.getByLabel('Search files, packages and folders').fill('App.tsx');
    await page.getByRole('option', { name: /Fly to App\.tsx/ }).click();
    await expect(page).toHaveURL(/node=/);

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/analyses/${analysis.id}$`));
    await expect(page.getByRole('main', { name: 'Analysis summary' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    await expect(page.getByTestId('sky')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Summary' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});
