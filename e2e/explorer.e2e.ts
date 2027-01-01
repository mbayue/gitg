import { expect, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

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
  else await button('Show file tree').click();
  await page.getByLabel('Filter file tree').fill('api.ts');
  await page.getByLabel('Repository files').getByTitle('src/lib/api.ts', { exact: true }).click();
  await button('Trace blast radius').click();
  const inspector = page.getByRole('region', { name: 'Node inspector' });
  await inspector
    .getByRole('button')
    .and(inspector.getByTitle('Trace how src/main.tsx connects to api.ts'))
    .click();
  const chain = page.getByLabel('Dependency connection chain');
  await expect(chain.getByRole('listitem')).toContainText(['api.ts', 'App.tsx', 'main.tsx']);
  await button('Layers').click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/analyses/${analysis.id}` &&
      url.searchParams.get('view') === 'graph' &&
      url.searchParams.get('node') === 'file:src/lib/api.ts' &&
      url.searchParams.get('scope') === 'impact' &&
      url.searchParams.get('trace') === 'file:src/main.tsx' &&
      url.searchParams.get('layout') === 'layers',
  );
  await expect(surface).toHaveAttribute('data-selected-node', 'file:src/lib/api.ts');
  await expect(surface).toHaveAttribute('data-graph-scope', 'impact');
  await expect(surface).toHaveAttribute('data-graph-layout', 'layers');
  await page.reload();
  await expect(surface).toBeVisible();
  await expect(surface).toHaveAttribute('data-selected-node', 'file:src/lib/api.ts');
  await expect(surface).toHaveAttribute('data-graph-scope', 'impact');
  await expect(surface).toHaveAttribute('data-graph-layout', 'layers');
  await expect(chain.getByRole('listitem')).toContainText(['api.ts', 'App.tsx', 'main.tsx']);
  await expect(button('Layers')).toHaveAttribute('aria-pressed', 'true');
  const history = page.getByRole('tab', { name: /History/ });
  const expand = page.getByRole('button', { name: /^(Expand|Collapse) panel$/ });
  if (testInfo.project.use.isMobile) {
    await expect(history).toBeVisible();
    await expect(expand).toBeVisible();
    const tab = await history.boundingBox();
    const toggle = await expand.boundingBox();
    expect(tab).not.toBeNull();
    expect(toggle).not.toBeNull();
    if (tab !== null && toggle !== null) {
      expect(tab.x + tab.width).toBeLessThanOrEqual(toggle.x);
    }
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
