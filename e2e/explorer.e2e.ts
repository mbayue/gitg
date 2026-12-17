import { expect, test } from '@playwright/test';
import { analyzeMockRepository } from './helpers';

test('follows a file through its dependents and restores the layered trace', async ({
  page,
  request,
}, testInfo) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}?view=graph`);
  const surface = page.locator('[data-graph-nodes]');
  await expect(surface).toBeVisible();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  if (testInfo.project.use.isMobile) await page.getByRole('tab', { name: 'Files' }).click();
  else if (await button('Show file tree').isVisible()) await button('Show file tree').click();
  await page.getByLabel('Filter file tree').fill('api.ts');
  await page.getByLabel('Repository files').getByTitle('src/lib/api.ts', { exact: true }).click();
  await button('Trace blast radius').click();
  await page.getByTitle('Trace how src/main.tsx connects to api.ts').click();
  const chain = page.getByLabel('Dependency connection chain');
  await expect(chain).toContainText('App.tsx');
  await button('Layers').click();
  await expect(page).toHaveURL(/layout=layers/);
  await page.reload();
  await expect(chain).toContainText('main.tsx');
  await expect(button('Layers')).toHaveAttribute('aria-pressed', 'true');
  const history = page.getByRole('tab', { name: /History/ });
  const expand = page.getByRole('button', { name: /^(Expand|Collapse) panel$/ });
  if (testInfo.project.use.isMobile) {
    await expect(history).toBeVisible();
    await expect(expand).toBeVisible();
    const tab = await history.boundingBox();
    const toggle = await expand.boundingBox();
    expect((tab?.x ?? 0) + (tab?.width ?? 0)).toBeLessThanOrEqual(toggle?.x ?? 0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});
