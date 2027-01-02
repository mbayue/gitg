import { expect, type Locator, type Page, test } from '@playwright/test';
import type { RepositoryHistory } from '@/api/contracts';
import { analyzeMockRepository, picture } from './helpers';

/** Seeing what changes often, and the latest commits of a file (ticket #113). */

const MAIN = 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678';
const GARDEN = `/mock/gitg/commit/${MAIN}/graph`;
const HISTORY = '**/api/v1/repositories/mock/gitg/history?*';

const panel = (page: Page): Locator => page.locator('.bloom-panel');
const colours = (page: Page): Locator => page.getByRole('combobox', { name: 'Petal colours' });
const commitsTab = (page: Page): Locator => page.getByRole('tab', { name: /^Commits/ });

/** Answers with a change of the real history. */
async function stubHistory(page: Page, change: Partial<RepositoryHistory>): Promise<void> {
  await page.route(HISTORY, async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, data: { ...body.data, ...change } } });
  });
}

test('petals show how often a file changed, and the address keeps it', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.goto(GARDEN);
  await colours(page).click();
  await page.getByRole('option', { name: 'By commits', exact: true }).click();

  await expect(panel(page)).toContainText('7 commits by 3 people in the 90 days up to 1 May 2024.');
  expect(new URL(page.url()).searchParams.get('colorBy')).toBe('commits');
  const legend = page.getByRole('region', { name: 'Commits in 90 days' });
  await expect(legend).toContainText('6 to 11');
  // The same is said in words, the file that changed most first.
  await expect(panel(page).getByRole('button', { name: /^App\.tsx 7 commits/ })).toHaveCount(1);
  await expect(
    panel(page).getByRole('region', { name: 'Complex files that change often' }),
  ).toContainText('None here. Tests are left out.');

  await page.reload();
  await expect(panel(page)).toContainText('7 commits by 3 people');
  await expect(colours(page)).toContainText('By commits');
});

test('the latest commits are beside an open file, and are only counted when asked for', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let asked = 0;
  page.on('request', (sent) => {
    if (sent.url().includes('/history?')) asked += 1;
  });
  await page.goto(`${GARDEN}?node=src/lib/api.ts`);
  await expect(commitsTab(page)).toBeVisible();
  await expect(picture(page)).toBeVisible();
  expect(asked).toBe(0);

  await commitsTab(page).click();
  await expect(panel(page)).toContainText('3 commits by 2 people in the 90 days up to 1 May 2024.');
  expect(asked).toBe(1);
  const commits = panel(page).getByRole('list', { name: 'Newest commits' }).getByRole('listitem');
  await expect(commits).toHaveCount(3);
  // What strangers write is text, not a part of the page.
  const first = commits.first().getByRole('link');
  await expect(first).toHaveText('Use <b>one</b> request & [no more](https://example.com)');
  await expect(first).toHaveAttribute(
    'href',
    /^https:\/\/github\.com\/mock\/gitg\/commit\/[0-9a-f]{40}$/,
  );
  await expect(panel(page)).not.toContainText('@');
  await expect(panel(page).getByRole('link', { name: 'All commits on GitHub' })).toHaveAttribute(
    'href',
    `https://github.com/mock/gitg/commits/${MAIN}/src/lib/api.ts`,
  );
});

test('a history that was cut short says so, and shows no low number for a file', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await stubHistory(page, { isComplete: false });
  await page.goto(`${GARDEN}?colorBy=commits`);
  await expect(panel(page)).toContainText('These are only the newest commits of that time.');
  await expect(page.getByRole('region', { name: 'Newest commits' })).toBeVisible();
  await expect(panel(page)).not.toContainText(/\b[01] commits?\b/);

  await page.goto(`${GARDEN}?colorBy=commits&node=src/lib/api.ts`);
  await commitsTab(page).click();
  await expect(panel(page)).toContainText('Only the newest commits of that time could be counted.');
  await expect(commitsTab(page)).toHaveText(/^Commits\s*$/);
  await expect(panel(page)).not.toContainText('3 commits in 90 days');
});

test('petals stay grey without a history, which can be asked for again', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let isBroken = true;
  await page.route(HISTORY, async (route) => {
    if (!isBroken) return route.continue();
    await route.fulfill({
      status: 504,
      contentType: 'application/problem+json',
      json: {
        type: 'https://gitg.xyz/problems/history-too-large',
        title: 'History Too Large',
        status: 504,
      },
    });
  });
  await page.goto(`${GARDEN}?colorBy=commits`);
  const alert = panel(page).getByRole('alert').filter({ hasText: 'commits' });
  await expect(alert).toContainText('This repository has too many of them.');
  await expect(page.getByRole('region', { name: 'Commits in 90 days' })).toContainText(
    'Not counted',
  );
  isBroken = false;
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page)).toContainText('7 commits by 3 people');
});

test('a comparison that fails leaves the colours by commits to look at', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.route('**/api/v1/repositories/mock/gitg/changes?*', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'application/problem+json',
      json: { type: 'about:blank', title: 'Bad Gateway', status: 502 },
    }),
  );
  await page.goto(`${GARDEN}?colorBy=commits&compare=0a1b2c3d4e5f60718293a4b5c6d7e8f901234567`);
  await expect(panel(page)).toContainText('7 commits by 3 people', { timeout: 20_000 });
});
