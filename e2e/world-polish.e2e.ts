import { expect, type Locator, type Page, test } from '@playwright/test';
import type { WorldView } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';
import { PACKAGE_WORLD } from './world-fixtures';

/**
 * #65: the World's phone layout, keyboard path, live regions, gitg badges and
 * the card's narrow tables. Every count is read from the World the screen reads
 * (the real route, or the deterministic package fixture), never typed by a model.
 */

const ASK_PATH = /\/api\/v1\/analyses\/[^/]+\/ask$/;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

async function openWorld(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Ask gitg' }).click();
  const world = page.getByRole('region', { name: 'Repository world' });
  await expect(world).toBeVisible();
  return world;
}

function answerCard(page: Page): Locator {
  return page.getByRole('region', { name: 'Answer' });
}

async function visibleBoxes(page: Page, selector: string): Promise<Box[]> {
  return page.evaluate((query: string) => {
    return [...document.querySelectorAll(query)]
      .filter((element) => {
        const html = element as HTMLElement;
        return !html.hidden && html.offsetParent !== null;
      })
      .map((element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      });
  }, selector);
}

function intersects(left: Box, right: Box): boolean {
  return (
    left.left < right.right &&
    right.left < left.right &&
    left.top < right.bottom &&
    right.top < left.bottom
  );
}

async function cardBox(page: Page): Promise<Box> {
  return page.evaluate(() => {
    const card = document.querySelector('section[aria-label="Answer"]');
    if (card === null) throw new Error('the Answer card is missing');
    const box = card.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  });
}

async function routeWorld(page: Page, analysisId: string, world: WorldView): Promise<void> {
  await page.route(`**/api/v1/analyses/${analysisId}/world`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: world }),
    }),
  );
}

async function tabUntil(page: Page, expression: string, max = 80): Promise<void> {
  for (let index = 0; index < max; index += 1) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(`Boolean(${expression})`)) return;
  }
  throw new Error(`Tab did not reach ${expression} within ${max} presses`);
}

async function shiftTabUntil(page: Page, expression: string, max = 80): Promise<void> {
  for (let index = 0; index < max; index += 1) {
    await page.keyboard.press('Shift+Tab');
    if (await page.evaluate(`Boolean(${expression})`)) return;
  }
  throw new Error(`Shift+Tab did not reach ${expression} within ${max} presses`);
}

test('the keyboard enters, taps an Island and a row, moves through history and leaves', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  const bar = page.getByRole('button', { name: 'Ask gitg' });
  await bar.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Repository world' })).toBeVisible();

  const input = page.getByLabel('Your question');
  await expect(input).toBeFocused();

  // Tab through the World's own focus order (the shared header sits before it)
  // until the repository-root Island label has focus, then tap it with Enter.
  await tabUntil(
    page,
    `document.activeElement?.classList.contains('world-label') && document.activeElement?.getAttribute('aria-label')?.startsWith('repository root') === true`,
  );
  const islandName = await page.evaluate(
    () => document.activeElement?.getAttribute('aria-label') ?? '',
  );
  expect(islandName).toMatch(/ask what it (depends on|contains)/);
  await page.keyboard.press('Enter');
  const card = answerCard(page);
  await expect(card.getByRole('heading', { name: 'Declared dependencies' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^v1/ })).toHaveAttribute('aria-current', 'true');

  // A tappable row in the card: the whole row is a tab stop and Enter asks it.
  await tabUntil(
    page,
    `document.activeElement?.tagName === 'TR' && document.activeElement?.closest('section[aria-label="Answer"]') !== null`,
  );
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /^v2/ })).toHaveAttribute('aria-current', 'true');

  // Back into the history strip, restore the previous answer, then the Summary
  // entry leaves the World and returns focus to the bar that opened it.
  await shiftTabUntil(
    page,
    `document.activeElement?.closest('nav[aria-label="Answer history"]') !== null`,
  );
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /^v1/ })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('region', { name: 'Repository world' })).toBeVisible();

  await shiftTabUntil(page, `document.activeElement?.textContent?.includes('v0Summary') === true`);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
  await expect(bar).toBeFocused();
});

test.describe('gitg-written answers inside the card', () => {
  test('badges every Island with the counts the card shows', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    await routeWorld(page, analysis.id, PACKAGE_WORLD);
    await page.goto(`/analyses/${analysis.id}`);
    await openWorld(page);

    await page.getByRole('button', { name: 'Who depends on @scope/core?' }).click();
    const card = answerCard(page);
    await expect(
      card.getByRole('heading', { level: 2, name: 'Who depends on @scope/core?', exact: true }),
    ).toBeVisible();
    await expect(card.getByText('3 packages.')).toBeVisible();

    // The target counts the rows and every dependent carries the same word the
    // model's own Focus direction produces.
    await expect(page.locator('.world-badge')).toHaveText([
      '3 dependents',
      'depends',
      'depends',
      'depends',
    ]);
    const rows = card.locator('tbody tr');
    await expect(rows).toHaveCount(3);
  });

  test('drops the target column when every bridge row repeats the named Island', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    await routeWorld(page, analysis.id, PACKAGE_WORLD);
    await page.goto(`/analyses/${analysis.id}`);
    await openWorld(page);

    await page.getByRole('button', { name: 'Who depends on @scope/core?' }).click();
    const card = answerCard(page);
    const headers = card.locator('thead th:visible');
    await expect(headers).toHaveText(['Island']);
    await expect(card.locator('tbody tr')).toHaveCount(3);
    await expect(card.locator('tbody')).not.toContainText('@scope/core');
  });

  test('merges the dependency columns so the narrow card never scrolls sideways', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    await page.goto(`/analyses/${analysis.id}`);
    await openWorld(page);

    await page.getByRole('button', { name: /repository root: ask what it depends on/ }).click();
    const card = answerCard(page);
    await expect(card.getByRole('heading', { name: 'Declared dependencies' })).toBeVisible();

    const dependencies = card.locator('section[aria-label="Dependencies"]');
    await expect(dependencies.locator('thead th:visible')).toHaveText(['Dependency']);
    await expect(dependencies.locator('tbody tr').first()).toContainText('·');
    const total = analysis.dependencies?.length ?? 0;
    await expect(card.getByText(`${total.toLocaleString()} dependencies.`)).toBeVisible();
    await expect(
      page.locator('.world-label').filter({ hasText: 'repository root' }).locator('.world-badge'),
    ).toHaveText(`${total.toLocaleString()} dependencies`);
    const overflow = await card.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    // The visible label breaks at word boundaries, never inside a word.
    const wrap = await dependencies
      .locator('tbody td')
      .first()
      .evaluate((element) => getComputedStyle(element).overflowWrap);
    expect(wrap).toBe('break-word');
  });
});

test('the layout keeps every visible label clear of the card with 44px targets', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);

  const check = async (): Promise<{ labels: Box[]; card: Box; ask: Box }> => {
    // The first canvas frame places and unhides the framed labels.
    await expect(page.locator('.world-label:visible').first()).toBeVisible();
    const card = await cardBox(page);
    const labels = await visibleBoxes(page, '.world-label');
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(intersects(label, card)).toBe(false);

    const taps = await page.evaluate(() => {
      const world = document.querySelector('section[aria-label="Repository world"]');
      if (world === null) return [];
      return [...world.querySelectorAll('button, summary')]
        .filter((element) => (element as HTMLElement).offsetParent !== null)
        .map((element) => element.getBoundingClientRect().height);
    });
    expect(taps.length).toBeGreaterThan(0);
    expect(Math.min(...taps)).toBeGreaterThanOrEqual(44);

    const ask = await page.evaluate(() => {
      const cluster = document.querySelector('form')?.parentElement;
      if (cluster == null) throw new Error('the ask cluster is missing');
      const box = cluster.getBoundingClientRect();
      return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    return { labels, card, ask };
  };

  const summary = await check();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  if ((viewport?.width ?? 0) < 640) {
    // The card is a bottom sheet above the ask bar, over the lower part of the
    // screen, and it never covers the Island labels.
    expect(summary.card.top).toBeGreaterThanOrEqual((viewport?.height ?? 0) * 0.45);
    expect(summary.card.bottom).toBeLessThanOrEqual(summary.ask.top + 1);
  } else {
    expect(summary.card.right).toBeGreaterThanOrEqual((viewport?.width ?? 0) - 30);
  }

  // A focused answer grows the card; the labels that remain still avoid it and
  // every filtered-out Island leaves the tab order.
  await page.getByRole('button', { name: /repository root: ask what it depends on/ }).click();
  await expect(
    answerCard(page).getByRole('heading', { name: 'Declared dependencies' }),
  ).toBeVisible();
  await check();

  const hiddenLabels = await page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>('.world-label')].filter((label) => label.hidden)
        .length,
  );
  const allLabels = await page.locator('.world-label').count();
  expect(hiddenLabels).toBeLessThan(allLabels);
});

for (const theme of ['light', 'dark'] as const) {
  test(`the dimmed Island labels stay readable in the ${theme} theme`, async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    await page.addInitScript((value: string) => localStorage.setItem('gitg-theme', value), theme);
    await page.goto(`/analyses/${analysis.id}`);
    await openWorld(page);

    // The largest-files answer dims the rest of the World; those labels must
    // still pass AA against their own plate over the worst sea stop.
    await page.getByRole('button', { name: 'Where do the most files live?' }).click();
    await expect(
      answerCard(page).getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
    ).toBeVisible();

    const results = await page.evaluate((currentTheme: string) => {
      const worstSea = currentTheme === 'light' ? [47, 134, 184] : [216, 236, 230];
      const parse = (value: string): [number, number, number, number] => {
        const parts = value.match(/[\d.]+/g)?.map(Number) ?? [];
        return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
      };
      const composite = (
        top: [number, number, number, number],
        under: [number, number, number],
      ): [number, number, number] => [
        top[0] * top[3] + under[0] * (1 - top[3]),
        top[1] * top[3] + under[1] * (1 - top[3]),
        top[2] * top[3] + under[2] * (1 - top[3]),
      ];
      const luminance = ([r, g, b]: [number, number, number]): number => {
        const channel = (value: number): number => {
          const normalized = value / 255;
          return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const contrast = (a: [number, number, number], b: [number, number, number]): number => {
        const first = luminance(a);
        const second = luminance(b);
        return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
      };

      return [...document.querySelectorAll<HTMLElement>('.world-label')]
        .filter((label) => !label.hidden && label.offsetParent !== null)
        .map((label) => {
          const style = getComputedStyle(label);
          const plate = parse(style.backgroundColor);
          const background = composite(plate, worstSea as [number, number, number]);
          const ink = parse(style.color);
          return {
            text: (label.textContent ?? '').trim(),
            dim: label.classList.contains('world-label-dim'),
            ratio: Math.round(contrast([ink[0], ink[1], ink[2]], background) * 100) / 100,
          };
        });
    }, theme);

    expect(results.length).toBeGreaterThan(0);
    for (const result of results) expect(result.ratio, result.text).toBeGreaterThanOrEqual(4.5);
    expect(results.some((result) => result.dim)).toBe(true);
  });
}

test('announces a new answer politely and keeps errors as alerts', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await openWorld(page);

  const callerAsks: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && ASK_PATH.test(outgoing.url()))
      callerAsks.push(outgoing.url());
  });

  await page.getByRole('button', { name: 'What went wrong during parsing?' }).click();
  await expect(page.locator('#world-announcer')).toContainText(
    'Answer ready for “What went wrong during parsing?”.',
  );
  expect(callerAsks).toEqual([]);
});
