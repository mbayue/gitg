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
  // A phone says it too: without the days, "0" would mean that a file never changed.
  await expect(legend.getByText('in 90 days')).toBeVisible();
  await expect(panel(page).getByRole('heading', { name: 'Files', exact: true })).toBeVisible();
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
    if (new URL(sent.url()).pathname === '/api/v1/repositories/mock/gitg/history') asked += 1;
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
  await expect(first).toHaveAccessibleName(
    'Use <b>one</b> request & [no more](https://example.com) (in a new tab)',
  );
  expect((await first.boundingBox())?.height).toBeGreaterThanOrEqual(44);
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
  await expect(panel(page)).toContainText('At least 7 commits by 3 people in the 90 days');
  await expect(page.getByRole('region', { name: 'Newest commits' })).toBeVisible();
  // Every number says that it is only the least, also in the list of files.
  const files = panel(page).getByRole('region', { name: 'Files', exact: true });
  await expect(files.getByRole('button', { name: /^App\.tsx at least 7 commits/ })).toBeVisible();
  await expect(panel(page)).not.toContainText(/(?<!at least )\b\d+ commits?\b/i);
  await page.goto(`${GARDEN}?view=files&colorBy=commits&node=src/App.tsx`);
  const tree = page.getByRole('tree', { name: 'Files and folders' });
  await expect(tree.locator('[title="src/App.tsx"]')).toContainText('at least 7 commits');
  await expect(tree.locator('[title="src/main.tsx"]')).toContainText('none counted');

  await page.goto(`${GARDEN}?colorBy=commits&node=src/lib/api.ts`);
  await commitsTab(page).click();
  await expect(panel(page)).toContainText('At least 3 commits by 2 people in the 90 days');
  await expect(panel(page)).toContainText('Only the newest commits of that time could be counted.');
  await expect(commitsTab(page)).toHaveText(/^Commits\s*$/);
  await expect(panel(page)).not.toContainText('3 commits in 90 days');

  // Older commits can have changed a file that none of the counted ones did.
  await page.goto(`${GARDEN}?colorBy=commits&node=src/main.tsx`);
  await commitsTab(page).click();
  await expect(panel(page)).toContainText('None of the newest commits in the 90 days');
  await expect(panel(page)).not.toContainText('No commit changed this file');
});

test('every tab of an open file is in sight', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${GARDEN}?node=src/lib/api.ts`);
  await commitsTab(page).click();
  const list = page.getByRole('tablist', { name: 'About this file' });
  const measure = () =>
    list.evaluate((box) => {
      const { right } = box.getBoundingClientRect();
      const tabs = [...box.querySelectorAll('[role="tab"]')].map((tab) =>
        tab.getBoundingClientRect(),
      );
      return {
        tabs: tabs.length,
        cut: tabs.filter((tab) => tab.right > right + 0.5).length,
        lines: new Set(tabs.map((tab) => Math.round(tab.top))).size,
      };
    });
  await expect.poll(measure).toEqual({ tabs: 5, cut: 0, lines: 1 });
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(measure).toMatchObject({ tabs: 5, cut: 0 });

  // A file that many others import has longer numbers.
  const numbers = list.locator('[role="tab"] span:not([aria-hidden])');
  await expect(numbers).toHaveCount(4);
  for (const [at, text] of ['12', '10', '150', '14'].entries()) {
    await numbers.nth(at).evaluate((number, words) => {
      number.textContent = words;
    }, text);
  }
  for (const width of [1000, 1180, 1280, 1366, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(measure, `${width} px`).toMatchObject({ tabs: 5, cut: 0 });
  }
});

test('the link to GitHub keeps the focus while the commits are counted', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let answer = (): void => {};
  const isAsked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(HISTORY, async (route) => {
    await isAsked;
    await route.continue();
  });
  await page.goto(`${GARDEN}?node=src/lib/api.ts`);
  await commitsTab(page).click();
  await expect(panel(page)).toContainText('Counting the commits of the 90 days up to this one');
  const link = panel(page).getByRole('link', { name: 'All commits on GitHub' });
  await link.focus();
  answer();
  await expect(panel(page)).toContainText('3 commits by 2 people');
  await expect(link).toBeFocused();
});

test('a history without commits says so, and so does one that is gone', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await stubHistory(page, { commits: 0, people: 0, files: [], latest: [] });
  await page.goto(`${GARDEN}?colorBy=commits`);
  await expect(panel(page)).toContainText('No commit changed a file in the 90 days up to');
  await page.goto(`${GARDEN}?node=src/lib/api.ts`);
  await commitsTab(page).click();
  await expect(panel(page)).toContainText('No commit changed this file in the 90 days up to');

  await page.route(HISTORY, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/problem+json',
      json: { type: 'about:blank', title: 'Not Found', status: 404 },
    }),
  );
  await page.goto(`${GARDEN}?colorBy=commits`);
  await expect(panel(page).getByRole('alert').filter({ hasText: 'commits' })).toContainText(
    'GitHub no longer has this commit, or the repository is private now.',
  );
});

test('the list of files says how many commits a colour stands for', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.goto(`${GARDEN}?view=files&colorBy=commits&node=src/App.tsx`);
  const row = (path: string): Locator =>
    page.getByRole('tree', { name: 'Files and folders' }).locator(`[title="${path}"]`);
  await expect(row('src/App.tsx')).toContainText('7 commits');
  await expect(row('src/engine.rs')).toContainText('1 commit');
});

test('petals stay grey without a history, which can be asked for again', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let isBroken = true;
  let asked = 0;
  await page.route(HISTORY, async (route) => {
    asked += 1;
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
  await expect(alert).toContainText('They are too many, or GitHub took too long');
  await expect(page.getByRole('region', { name: 'Commits in 90 days' })).toContainText(
    'Not counted',
  );
  // Coming back to the page does not start another download.
  expect(asked).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(500);
  expect(asked).toBe(1);
  // The list of files has the same colours, and says the same.
  await page.goto(`${GARDEN}?view=files&colorBy=commits`);
  await expect(alert).toContainText('They are too many, or GitHub took too long');
  await page.goto(`${GARDEN}?colorBy=commits`);
  await expect(alert).toBeVisible();
  isBroken = false;
  const again = panel(page).getByRole('button', { name: 'Try again', exact: true });
  await again.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toContainText('7 commits by 3 people');
  // The button is gone, and a keyboard goes on from the title.
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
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
