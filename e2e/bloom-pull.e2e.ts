import { expect, type Locator, type Page, test } from '@playwright/test';
import { analyzeMockRepository, forgetSlowRepository, repositoryField, title } from './helpers';

/** Opening a pull request by its address on GitHub (ticket #112). */

const MAIN = 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678';
const FIRST = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';
const WORDS = '4 files changed: 1 new, 1 edited, 1 moved and 1 removed.';

const panel = (page: Page): Locator => page.locator('.bloom-panel');

test('the address of a pull request shows what choosing both commits by hand shows', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.goto('/mock/gitg/pull/2/files');
  await expect(panel(page)).toContainText(WORDS);
  const address = new URL(page.url());
  expect(address.pathname).toBe(`/mock/gitg/commit/${MAIN}/graph`);
  expect(Object.fromEntries(address.searchParams)).toEqual({ compare: FIRST, pull: '2' });

  const about = page.getByRole('region', { name: 'Pull request' });
  // A stranger wrote the title: it is text, and nothing in it is a link or a tag.
  await expect(about).toContainText('Use <b>more</b> languages & [links](https://example.com)');
  await expect(about.getByRole('link')).toHaveCount(1);
  await expect(about.getByRole('link')).toHaveAttribute(
    'href',
    'https://github.com/mock/gitg/pull/2',
  );
  await expect(about).toContainText('merged from someone:more-languages into main');
  await expect(panel(page)).not.toContainText('Since “');

  await page.getByRole('link', { name: /^Stop/ }).click();
  await expect(about).toBeHidden();
  expect(new URL(page.url()).search).toBe('');
});

test('a pull request that nobody has analyzed says so, and nothing starts by itself', async ({
  page,
}) => {
  await forgetSlowRepository();
  try {
    let started = 0;
    page.on('request', (sent) => {
      if (sent.method() === 'POST') started += 1;
    });
    await page.goto('/mock/gitg-slow/pull/1');
    await expect(page.getByRole('main')).toContainText('Try an experimental API module');
    await expect(page.getByRole('main')).toContainText('Nobody has analyzed pull request #1 yet.');
    expect(started).toBe(0);
    await page.getByRole('main').getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(panel(page)).toContainText('open, from develop into main', { timeout: 30_000 });
    await expect(panel(page)).toContainText(/files? changed/);
  } finally {
    await forgetSlowRepository();
  }
});

test('newer commits are offered, not swapped in', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.goto(`/mock/gitg/commit/${MAIN}/graph?compare=${FIRST}&pull=1`);
  await expect(panel(page)).toContainText('These are not its newest changes.');
  await expect(panel(page)).toContainText(WORDS);
  await expect(panel(page).getByRole('link', { name: 'Open those' })).toHaveAttribute(
    'href',
    '/mock/gitg/pull/1',
  );
});

test('opening the address again leads to commits pushed since', async ({ page, request }) => {
  const pushed = 'f9e8d7c6b5a4938271605f4e3d2c1b0a99887766';
  await analyzeMockRepository(request);
  await page.goto('/mock/gitg/pull/2');
  await expect(panel(page)).toContainText(WORDS);
  expect(new URL(page.url()).pathname).toBe(`/mock/gitg/commit/${MAIN}/graph`);

  await page.route('**/api/v1/repositories/mock/gitg/pulls/2', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.head.sha = pushed;
    await route.fulfill({ response, json: body });
  });
  // The answer from the first visit is only cached while the same document lives.
  await page.evaluate(() => {
    document.documentElement.dataset.sameDocument = 'yes';
  });
  await page.getByRole('link', { name: 'gitg home' }).click();
  await repositoryField(page).fill('https://github.com/mock/gitg/pull/2');
  await repositoryField(page).press('Enter');

  await expect(page).toHaveURL((url) => url.pathname === `/mock/gitg/commit/${pushed}/graph`);
  await expect(page.locator('html')).toHaveAttribute('data-same-document', 'yes');
});

test('a number without a pull request, and one that is no number', async ({ page }) => {
  await page.goto('/mock/gitg/pull/404');
  await expect(title(page)).toHaveText('There is no pull request #404');
  await expect(page.getByRole('link', { name: 'Open the repository' })).toHaveAttribute(
    'href',
    '/mock/gitg',
  );
  await page.goto('/mock/gitg/pull/new');
  await expect(title(page)).toHaveText('Nothing grows here');
});

test('the link of a pull request can be pasted on the home page', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.goto('/');
  await repositoryField(page).fill('https://github.com/mock/gitg/pull/2');
  await repositoryField(page).press('Enter');
  await expect(panel(page)).toContainText(WORDS);
});
