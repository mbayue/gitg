import { expect, test } from '@playwright/test';
import { analyzeMockRepository } from './helpers';

/**
 * The World, end to end: the summary stays untouched until Ask gitg is pressed,
 * the World reads its chart from the stored graph by analysis id, and Escape,
 * Back or the Summary history entry return to the same summary.
 */

interface WorldBody {
  readonly data: {
    readonly level: string;
    readonly islands: ReadonlyArray<{ readonly key: string; readonly label: string }>;
    readonly bridges: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  };
}

async function openWorld(page: import('@playwright/test').Page): Promise<void> {
  await page.getByRole('button', { name: 'Ask gitg' }).click();
  await expect(page.getByRole('region', { name: 'Repository world' })).toBeVisible();
}

test('enters the World from the summary and keeps the summary counts in the card', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/v1/analyses/${analysis.id}/world`) && response.status() === 200,
  );
  await openWorld(page);
  const world = (await (await responsePromise).json()) as WorldBody;

  // The World reads the stored graph by analysis id, not the live branch head.
  expect(world.data.islands.length).toBeGreaterThan(0);
  expect(world.data.level).toBe('folders');
  // The stored analysis is the same one the summary showed.
  const card = page.getByRole('region', { name: 'Answer' });
  await expect(card.getByText(analysis.repository.fullName)).toBeVisible();
  await expect(card.getByText('Files indexed')).toBeVisible();
  await expect(card.getByText('Package dependencies')).toBeVisible();

  await expect(page.getByTestId('world')).toBeVisible();
  await expect(
    page.getByRole('button', { name: /repository root: ask what it depends on/ }),
  ).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('Escape, Back and the Summary history entry all return to the unchanged summary', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  const bar = page.getByRole('button', { name: 'Ask gitg' });

  // Escape.
  await openWorld(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
  await expect(bar).toBeFocused();

  // Back.
  await openWorld(page);
  await page.getByRole('button', { name: 'Back to summary' }).click();
  await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
  await expect(bar).toBeFocused();

  // The Summary entry in the history strip.
  await openWorld(page);
  await page.getByRole('button', { name: /^v0Summary$/ }).click();
  await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
  await expect(bar).toBeFocused();
});

test('the Summary card transition is about 700ms, and reduced motion swaps instantly', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);
  const duration = await page
    .getByTestId('world')
    .evaluate((canvas) => getComputedStyle(canvas).transitionDuration);
  expect(duration).toBe('0.7s');

  await page.keyboard.press('Escape');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openWorld(page);
  const reduced = await page
    .getByTestId('world')
    .evaluate((canvas) => getComputedStyle(canvas).transitionDuration);
  expect(reduced).toBe('0s');
  await expect(page.getByRole('region', { name: 'Answer' })).toBeVisible();
});

test('a typed question still goes to the Ask route and renders in the World card', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  const files = analysis.counts?.files ?? 0;
  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);

  const asks: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/v1\/analyses\/[^/]+\/ask$/.test(request.url())) {
      asks.push(request.url());
    }
  });

  await page.getByLabel('Your question').fill('How many files were indexed?');
  await page.getByRole('button', { name: 'Send' }).click();

  const card = page.getByRole('region', { name: 'Answer' });
  await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
  await expect(card.getByText(files.toLocaleString(), { exact: true })).toBeVisible();
  expect(asks).toHaveLength(1);

  // The typed answer gets its own history entry and can be reached again.
  await expect(page.getByRole('button', { name: /v1.*How many files were indexed/ })).toBeVisible();
});

test('an Island label tap asks what that Island depends on, without a model call', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);

  const asks: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/ask')) asks.push(request.url());
  });

  await page.getByRole('button', { name: /repository root: ask what it depends on/ }).click();

  const card = page.getByRole('region', { name: 'Answer' });
  await expect(card.getByRole('heading', { name: 'Declared dependencies' })).toBeVisible();
  await expect(
    card.getByRole('row', { name: /Ask: Which packages depend on react\?/ }),
  ).toBeVisible();
  expect(asks).toEqual([]);
});

test('a typed question re-stages the World and fills the card', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  const worldResponse = await request.get(`/api/v1/analyses/${analysis.id}/world`);
  expect(worldResponse.status()).toBe(200);
  const world = (await worldResponse.json()) as WorldBody;
  const islandCount = world.data.islands.length;
  const lit = Math.min(3, islandCount);

  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);
  await expect(
    page.getByRole('button', { name: /repository root: ask what it depends on/ }),
  ).toBeVisible();

  await page.getByLabel('Your question').fill('What are the largest islands?');
  await page.getByRole('button', { name: 'Send' }).click();

  const card = page.getByRole('region', { name: 'Answer' });
  await expect(
    card.getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
  ).toBeVisible();

  // The program's Focus lights the largest Islands and badges their file counts,
  // exactly the counts the card's IslandTable reads from the same World.
  await expect(page.locator('.world-badge')).toHaveCount(lit);
  const rows = card.locator('tbody tr');
  await expect(rows).toHaveCount(Math.min(islandCount, 10));
  const rowText = (await rows.allTextContents()).join('\n');
  for (const badge of await page.locator('.world-badge').allTextContents()) {
    const count = badge.replace(/\s*files?$/, '').trim();
    expect(rowText).toMatch(new RegExp(`(^|\\D)${count}(\\D|$)`));
  }
  await expect(page.locator('.world-label-glow')).toHaveCount(lit);
  await expect(page.locator('.world-label-dim')).toHaveCount(islandCount - lit);
});

test('the starters are fixed templates that cost no model call', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);

  const asks: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/ask')) asks.push(request.url());
  });

  await page.getByRole('button', { name: 'What went wrong during parsing?' }).click();
  const card = page.getByRole('region', { name: 'Answer' });
  await expect(card.getByRole('heading', { name: 'Parsing diagnostics' })).toBeVisible();
  expect(asks).toEqual([]);
});
