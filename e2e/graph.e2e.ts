import { expect, test } from '@playwright/test';
import { analyzeMockRepository } from './helpers';

/**
 * The Graph workspace walking skeleton against `mock/gitg` (Spec #67 seam 4):
 * a completed analysis opens into the live Sigma WebGL graph beside the
 * docked Ask rail, the `[ Graph | Summary ]` switcher round-trips through
 * the URL, and a typed question streams an answer in the rail. Headless
 * Chromium renders WebGL through SwiftShader (playwright.config.ts).
 */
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
