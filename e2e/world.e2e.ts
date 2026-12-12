import { expect, type Locator, type Page, test } from '@playwright/test';
import type { WorldIsland, WorldView } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';
import { FOLDER_WORLD, PACKAGE_WORLD } from './world-fixtures';

/**
 * The World, end to end: the summary stays untouched until Ask gitg is pressed,
 * the World reads its chart from the stored graph by analysis id, and Escape,
 * Back or the Summary history entry return to the same summary.
 */

interface WorldBody {
  readonly data: WorldView;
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
  await expect(page.locator('.world-label-glow:visible')).toHaveCount(lit);
  expect(await page.locator('.world-label-dim:visible').count()).toBeGreaterThan(0);
  const staged = await page
    .locator('.world-label:visible')
    .evaluateAll((labels) =>
      labels.every(
        (label) =>
          label.classList.contains('world-label-glow') ||
          label.classList.contains('world-label-dim'),
      ),
    );
  expect(staged).toBe(true);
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

function nextQuestions(page: Page): Locator {
  return page.getByRole('region', { name: 'Next questions' });
}

function largestIsland(world: WorldView): WorldIsland {
  const island = [...world.islands].sort(
    (left, right) => right.files - left.files || left.key.localeCompare(right.key),
  )[0];
  if (island === undefined) throw new Error('the fixture World has no islands');
  return island;
}

function heaviestBridge(world: WorldBody['data']): { from: string; to: string } {
  const [first] = world.bridges;
  if (first === undefined) throw new Error('the fixture World has no bridges');
  return world.bridges.reduce(
    (best, bridge) => (bridge.weight > best.weight ? bridge : best),
    first,
  );
}

test('chooses folder starters from the World data, with the imports question', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  const response = await request.get(`/api/v1/analyses/${analysis.id}/world`);
  const world = ((await response.json()) as WorldBody).data;
  const largest = largestIsland(world);

  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);

  const asks: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().endsWith('/ask')) asks.push(outgoing.url());
  });

  const starters = nextQuestions(page);
  await expect(starters.getByRole('button')).toHaveText([
    'Where do the most files live?',
    'Which folders import each other most?',
    'What went wrong during parsing?',
  ]);

  await starters.getByRole('button', { name: 'Which folders import each other most?' }).click();
  const card = page.getByRole('region', { name: 'Answer' });
  await expect(
    card.getByRole('heading', { level: 3, name: 'Bridges between islands', exact: true }),
  ).toBeVisible();
  // `mock/gitg` has folder islands but no bridges, so the card says so.
  await expect(card.getByText('No bridges join these islands.')).toBeVisible();

  // The tapped starter leaves the strip, and the largest folder question follows.
  await expect(
    starters.getByRole('button', { name: 'Which folders import each other most?' }),
  ).toHaveCount(0);
  await expect(
    starters.getByRole('button', { name: `What does ${largest.label} contain?` }),
  ).toBeVisible();
  expect(asks).toEqual([]);
});

test('chooses package starters from the World data, not the folder ones', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.route(`**/api/v1/analyses/${analysis.id}/world`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: PACKAGE_WORLD }),
    }),
  );

  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);

  const asks: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().endsWith('/ask')) asks.push(outgoing.url());
  });

  const starters = nextQuestions(page);
  await expect(starters.getByRole('button')).toHaveText([
    'Who depends on @scope/core?',
    'Where do the most files live?',
    'What went wrong during parsing?',
  ]);

  await starters.getByRole('button', { name: 'Who depends on @scope/core?' }).click();
  const card = page.getByRole('region', { name: 'Answer' });
  await expect(
    card.getByRole('heading', { level: 2, name: 'Who depends on @scope/core?', exact: true }),
  ).toBeVisible();
  await expect(card.getByText('3 packages.')).toBeVisible();

  await expect(
    starters.getByRole('button', { name: 'What does @scope/core depend on?' }),
  ).toBeVisible();
  expect(asks).toEqual([]);
});

test('taps an Island row and a bridge row without a model call', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  const world = FOLDER_WORLD;
  const largest = largestIsland(world);
  const heaviest = heaviestBridge(world);
  const labels = new Map(world.islands.map((island) => [island.key, island.label]));
  const fromLabel = labels.get(heaviest.from) ?? heaviest.from;
  await page.route(`**/api/v1/analyses/${analysis.id}/world`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: world }),
    }),
  );

  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);
  const asks: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().endsWith('/ask')) asks.push(outgoing.url());
  });
  const card = page.getByRole('region', { name: 'Answer' });

  await nextQuestions(page).getByRole('button', { name: 'Where do the most files live?' }).click();
  await expect(
    card.getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
  ).toBeVisible();
  await card.getByRole('row', { name: `Ask: What does ${largest.label} contain?` }).click();
  await expect(
    card.getByRole('heading', {
      level: 2,
      name: `What does ${largest.label} contain?`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    card.getByRole('heading', { level: 3, name: 'Inside the island', exact: true }),
  ).toBeVisible();

  await nextQuestions(page)
    .getByRole('button', { name: 'Which folders import each other most?' })
    .click();
  await expect(
    card.getByRole('heading', { level: 3, name: 'Bridges between islands', exact: true }),
  ).toBeVisible();
  await expect(card.getByText('2 bridges.')).toBeVisible();
  await card.getByRole('row', { name: `Ask: What does ${fromLabel} depend on?` }).click();
  await expect(
    card.getByRole('heading', {
      level: 2,
      name: `What does ${fromLabel} depend on?`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    card.getByRole('heading', { level: 3, name: 'Bridges out of the island', exact: true }),
  ).toBeVisible();

  expect(asks).toEqual([]);
});

test('the history strip restores the exact World and card with no model call', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  const response = await request.get(`/api/v1/analyses/${analysis.id}/world`);
  const world = ((await response.json()) as WorldBody).data;
  const lit = Math.min(3, world.islands.length);

  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);
  const asks: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().endsWith('/ask')) asks.push(outgoing.url());
  });
  const card = page.getByRole('region', { name: 'Answer' });

  await nextQuestions(page).getByRole('button', { name: 'Where do the most files live?' }).click();
  await expect(
    card.getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
  ).toBeVisible();
  await expect(card.getByText('Written by gitg')).toBeVisible();
  await expect(page.locator('.world-label-glow:visible')).toHaveCount(lit);
  expect(await page.locator('.world-label-dim:visible').count()).toBeGreaterThan(0);
  await card.getByText('Show the program').click();
  await expect(card.locator('pre')).toContainText('IslandTable()');

  await page.getByLabel('Your question').fill('How many files were indexed?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(card.getByRole('heading', { name: 'Files indexed', level: 3 })).toBeVisible();
  await expect(card.getByText('Written by the model')).toBeVisible();
  // No stage directions: the World stays where the largest answer left it,
  // badges included.
  await expect(page.locator('.world-badge')).toHaveCount(lit);
  expect(asks).toHaveLength(1);

  await page.getByRole('button', { name: /^v1Where do the most files live\?$/ }).click();
  await expect(
    card.getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
  ).toBeVisible();
  await expect(card.getByText('Written by gitg')).toBeVisible();
  await expect(page.locator('.world-label-glow:visible')).toHaveCount(lit);
  expect(await page.locator('.world-label-dim:visible').count()).toBeGreaterThan(0);
  await expect(page.locator('.world-badge')).toHaveCount(lit);
  expect(asks).toHaveLength(1);

  await page.getByRole('button', { name: /^v2How many files were indexed\?$/ }).click();
  await expect(card.getByRole('heading', { name: 'Files indexed', level: 3 })).toBeVisible();
  await expect(card.getByText('Written by the model')).toBeVisible();
  await expect(page.locator('.world-badge')).toHaveCount(lit);
  expect(asks).toHaveLength(1);
});

test('a refresh clears the history and sends nothing', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);
  await nextQuestions(page).getByRole('button', { name: 'Where do the most files live?' }).click();
  await expect(
    page.getByRole('button', { name: /^v1Where do the most files live\?$/ }),
  ).toBeVisible();

  const asks: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().endsWith('/ask')) asks.push(outgoing.url());
  });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
  await openWorld(page);

  await expect(page.getByRole('button', { name: /^v1/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^v0Summary$/ })).toBeVisible();
  expect(asks).toEqual([]);
});

test('a follow-up chip answers from the template and is not offered again', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);
  const asks: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().endsWith('/ask')) asks.push(outgoing.url());
  });
  const card = page.getByRole('region', { name: 'Answer' });
  const starters = nextQuestions(page);

  await page.getByLabel('Your question').fill('How many files were indexed?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(card.getByRole('heading', { name: 'Files indexed', level: 3 })).toBeVisible();
  expect(asks).toHaveLength(1);

  await card.getByRole('button', { name: 'What went wrong during parsing?' }).click();
  await expect(
    card.getByRole('heading', { level: 3, name: 'Parsing diagnostics', exact: true }),
  ).toBeVisible();
  expect(asks).toHaveLength(1);
  await expect(
    starters.getByRole('button', { name: 'What went wrong during parsing?' }),
  ).toHaveCount(0);

  await page.getByRole('button', { name: /^v1How many files were indexed\?$/ }).click();
  await expect(card.getByRole('button', { name: 'What went wrong during parsing?' })).toHaveCount(
    0,
  );
  await card.getByRole('button', { name: 'Where do the most files live?' }).click();
  await expect(
    card.getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
  ).toBeVisible();
  expect(asks).toHaveLength(1);
});
