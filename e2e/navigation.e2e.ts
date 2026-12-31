import { expect, type Page, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * In-app links must navigate on the client. A hard navigation reloads the
 * document: the page flashes blank, the sky restarts, the theme script runs
 * again and the in-memory GitHub token is lost.
 */

declare global {
  interface Window {
    __documentSentinel?: boolean;
  }
}

/** Marks this document and its sky canvas, so a reload or a remount is visible. */
async function markDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__documentSentinel = true;
    document.querySelector('[data-testid="sky"]')?.setAttribute('data-probe', 'kept');
  });
}

/**
 * The graph workbench never mounts the sky, so leaving it mounts a fresh one;
 * from any sky screen the same canvas must survive the navigation.
 */
async function expectSameDocument(page: Page, { skyKept }: { skyKept: boolean }): Promise<void> {
  await expect(page).toHaveURL((url) => url.pathname === '/');
  expect(await page.evaluate(() => window.__documentSentinel === true)).toBe(true);
  await expect(page.locator('[data-testid="sky"]')).toHaveCount(1);
  if (skyKept) {
    await expect(page.locator('[data-testid="sky"][data-probe="kept"]')).toHaveCount(1);
  }
}

test.describe('client-side navigation', () => {
  test('"New analysis" in the graph workspace returns to the entry screen without a reload', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expect(page.locator('[data-graph-nodes]')).toBeVisible();
    await markDocument(page);

    await page.getByRole('link', { name: 'New analysis' }).click();

    await expectSameDocument(page, { skyKept: false });
    await expect(page.getByRole('textbox', { name: 'Repository' })).toBeVisible();
  });

  test('the logo returns home without a reload', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expect(page.locator('[data-graph-nodes]')).toBeVisible();
    await markDocument(page);

    await page.getByRole('link', { name: /gitg/i }).first().click();

    await expectSameDocument(page, { skyKept: false });
  });

  test('the unavailable page leads back without a reload', async ({ page }) => {
    await page.goto('/analyses/00000000-0000-4000-8000-000000000000');
    await expect(page.getByRole('heading', { name: 'Analysis unavailable' })).toBeVisible();
    await markDocument(page);

    await page.getByRole('link', { name: 'Back to search' }).click();

    await expectSameDocument(page, { skyKept: true });
  });
});
