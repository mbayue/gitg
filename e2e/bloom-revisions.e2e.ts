import { expect, type Locator, type Page, test } from '@playwright/test';
import type { RevisionItem, RevisionKind, RevisionList } from '@/api/contracts';
import { analyzeMockRepository, startAnalysis, waitForAnalysis } from './helpers';

/** Opening a `Repository` at another branch, tag or commit (ticket #109). */

const change = (page: Page): Locator =>
  page.getByRole('button', { name: /(Change branch, tag or commit|Close the choice of)/ });
const choice = (page: Page): Locator =>
  page.getByRole('region', { name: 'Branches, tags and commits' });
const row = (page: Page, name: string | RegExp): Locator =>
  choice(page).getByRole('button', { name });
const title = (page: Page): Locator => page.getByRole('heading', { level: 1 });

const named = (ref: string, sha: string | null = null): RevisionItem => ({
  ref,
  sha,
  title: null,
  committedAt: null,
});

/** Answers with `lists` instead of the server, and remembers what was asked. */
async function stubRevisions(
  page: Page,
  lists: (query: URLSearchParams) => Partial<RevisionList> | number,
): Promise<string[]> {
  const asked: string[] = [];
  await page.route('**/api/v1/repositories/*/*/revisions?*', async (route) => {
    const { searchParams } = new URL(route.request().url());
    asked.push(searchParams.toString());
    const answer = lists(searchParams);
    if (typeof answer === 'number') {
      await route.fulfill({ status: answer, json: {} });
      return;
    }
    await route.fulfill({
      json: {
        data: {
          kind: searchParams.get('kind') as RevisionKind,
          defaultBranch: 'main',
          items: [],
          hasMore: false,
          ...answer,
        },
        meta: { requestId: 'stub' },
      },
    });
  });
  return asked;
}

test('a branch opens at the address of its commit, and keeps the colours', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.goto('/mock/gitg/graph?colorBy=type');
  await expect(title(page)).toHaveText('mock/gitg');
  await expect(change(page)).toHaveAttribute('aria-expanded', 'false');
  await change(page).click();
  await expect(change(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(row(page, /^main/)).toContainText('Open now');

  await row(page, /^develop/).click();
  await expect(page).toHaveURL(/\/mock\/gitg\/commit\/f9e8d7c6b5a4938271605f4e3d2c1b0a99887766/);
  expect(new URL(page.url()).searchParams.get('colorBy')).toBe('type');
  await expect(change(page)).toContainText('develop at commit f9e8d7c');
  // The row that was pressed is gone, so the new page takes the focus.
  await expect(title(page)).toBeFocused();
  // What only `develop` has is there.
  await page.getByLabel('Find a file or folder').fill('experimental');
  await expect(page.getByRole('button', { name: /experimental\.py/ })).toBeVisible();

  // The way back is one step, and keeps the colours too.
  await page.getByRole('link', { name: 'Back to main' }).click();
  await expect(change(page)).toContainText('main at commit b1a2c3d');
  await expect(page).toHaveURL(/\/mock\/gitg\/graph\?colorBy=type$/);
  await expect(page.getByRole('link', { name: 'Back to main' })).toBeHidden();
});

test('the name stays in place on a wide screen, and the flower makes room on a narrow one', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.goto('/mock/gitg');
  const top = async (): Promise<number> => (await title(page).boundingBox())?.y ?? 0;
  await expect(title(page)).toHaveText('mock/gitg');
  const before = await top();
  await change(page).click();
  await expect(row(page, /^main/)).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) < 1000) expect(await top()).toBeLessThan(before - 80);
  else expect(Math.abs((await top()) - before)).toBeLessThan(1);
  await row(page, 'Commits').click();
  await expect(choice(page)).toContainText('The newest on main');
  await change(page).click();
  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(1);
});

test('an older commit that is stored opens when it is pasted, without a new analysis', async ({
  page,
  request,
}) => {
  const { analysisId } = await startAnalysis(request, { ref: 'develop' });
  await waitForAnalysis(request, analysisId);
  await analyzeMockRepository(request);
  let started = 0;
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && sent.url().endsWith('/analyze')) started += 1;
  });
  await page.goto('/mock/gitg');
  await change(page).click();
  await row(page, 'Commits').click();
  await expect(choice(page)).toContainText('The newest on main');
  const find = choice(page).getByRole('searchbox');
  await find.fill('F9E8D7C');
  await find.press('Enter');
  await expect(page).toHaveURL(/\/commit\/f9e8d7c6b5a4938271605f4e3d2c1b0a99887766/);
  expect(started).toBe(0);
});

test('a commit that is stored opens without a new analysis', async ({ page, request }) => {
  const { analysisId } = await startAnalysis(request, { ref: 'develop' });
  await waitForAnalysis(request, analysisId);
  await analyzeMockRepository(request);
  let started = 0;
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && sent.url().endsWith('/analyze')) started += 1;
  });
  await page.goto('/mock/gitg');
  await change(page).click();
  await row(page, 'Tags').click();
  await row(page, /^v0\.9\.0/).click();
  await expect(change(page)).toContainText('at commit f9e8d7c');
  expect(started).toBe(0);
});

test('the newest commits are listed by their message', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.goto('/mock/gitg?view=summary');
  await change(page).click();
  await row(page, 'Commits').click();
  await expect(choice(page)).toContainText('The newest on main');
  await expect(row(page, /^Start the multi-language fixture/)).toContainText('b1a2c3d');
  // The one that is open only closes the choice.
  await row(page, /^Start the multi-language fixture/).click();
  await expect(choice(page)).toBeHidden();
  await expect(change(page)).toBeFocused();
});

test('a name that does not exist gets its own message, and nothing else opens', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.goto('/mock/gitg');
  await change(page).click();
  const find = choice(page).getByRole('searchbox');
  await find.fill('release/9');
  await expect(choice(page)).toContainText('No branch here matches “release/9”.');
  await find.press('Enter');
  await expect(choice(page).getByRole('alert')).toHaveText(
    'This repository has no branch, tag or commit with that name. Check the spelling.',
  );
  await expect(change(page)).toContainText('main at commit b1a2c3d');
  await page.keyboard.press('Escape');
  await expect(choice(page)).toBeHidden();
  await expect(change(page)).toBeFocused();
});

test('Enter never picks one of several, and GitHub is asked for names beyond the first page', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  const first = Array.from({ length: 100 }, (_, index) =>
    named(`feature/${index}`, 'a'.repeat(40)),
  );
  const asked = await stubRevisions(page, (query) =>
    query.has('startsWith') ? { items: [named('zebra/stripes')] } : { items: first, hasMore: true },
  );
  let started = '';
  await page.route('**/analyze', async (route) => {
    started = route.request().postData() ?? '';
    await route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/mock/gitg');
  await change(page).click();
  await expect(choice(page)).toContainText('These are the first 100. Type to find others.');

  const find = choice(page).getByRole('searchbox');
  await find.fill('feature');
  await find.press('Enter');
  await find.fill('zebra');
  await expect(row(page, /^zebra\/stripes/)).toBeVisible();
  expect(started).toBe('');
  expect(asked.at(-1)).toBe('kind=branch&startsWith=zebra');
  await find.press('Enter');
  await expect.poll(() => started).toBe('{"ref":"zebra/stripes"}');
});

test('a list that fails says so, and can be tried again', async ({ page, request }) => {
  await analyzeMockRepository(request);
  let isDown = true;
  await stubRevisions(page, () => (isDown ? 502 : { items: [named('main')] }));
  await page.goto('/mock/gitg');
  await change(page).click();
  await expect(choice(page).getByText('The branches could not be loaded.')).toBeVisible();
  isDown = false;
  await row(page, 'Try again').click();
  await expect(row(page, /^main/)).toBeVisible();
});

test('the way back stays in the summary, and a long name of a branch fits', async ({
  page,
  request,
}) => {
  const { analysisId } = await startAnalysis(request, { ref: 'develop' });
  await waitForAnalysis(request, analysisId);
  await analyzeMockRepository(request);
  const long = 'a_branch_name_without_a_place_to_break_'.repeat(3);
  let name = long;
  await page.route('**/api/v1/repositories/mock/gitg?saved=latest', async (route) => {
    const body = await (await route.fetch()).json();
    body.data.repository.defaultBranch = name;
    body.data.latestAnalysis.ref = name;
    await route.fulfill({ json: body });
  });
  const address = '/mock/gitg/commit/f9e8d7c6b5a4938271605f4e3d2c1b0a99887766?view=summary';
  await page.goto(address);
  const back = page.getByRole('link', { name: `Back to ${long}` });
  await expect(back).toBeVisible();
  const panel = page.locator('.bloom-panel');
  expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);

  name = 'main';
  await page.goto(address);
  await page.getByRole('link', { name: 'Back to main' }).click();
  await expect(change(page)).toContainText('main at commit b1a2c3d');
  expect(new URL(page.url()).searchParams.get('view')).toBe('summary');
});

test('Enter waits while GitHub is still asked, and opens nothing else meanwhile', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let answer = (): void => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/v1/repositories/*/*/revisions?*', async (route) => {
    const isSearch = new URL(route.request().url()).searchParams.has('startsWith');
    if (isSearch) await answered;
    await route.fulfill({
      json: {
        data: {
          kind: 'branch',
          defaultBranch: 'main',
          items: isSearch ? [named('zebra')] : [named('main'), named('fix-zebra')],
          hasMore: !isSearch,
        },
        meta: { requestId: 'stub' },
      },
    });
  });
  const started: (string | null)[] = [];
  await page.route('**/analyze', async (route) => {
    started.push(route.request().postData());
    await route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/mock/gitg');
  await change(page).click();
  await expect(row(page, /^main/)).toBeVisible();
  const find = choice(page).getByRole('searchbox');
  await find.fill('zebra');
  await find.press('Enter');
  await expect(choice(page)).toContainText('Looking for more branches…');
  answer();
  await expect(row(page, /^zebra/)).toBeVisible();
  await find.press('Enter');
  // The first Enter would have come first in this list.
  await expect.poll(() => started).toEqual(['{"ref":"zebra"}']);
});

test('a stored commit pasted among the branches opens without a new analysis', async ({
  page,
  request,
}) => {
  const { analysisId } = await startAnalysis(request, { ref: 'develop' });
  await waitForAnalysis(request, analysisId);
  await analyzeMockRepository(request);
  await stubRevisions(page, () => ({ items: [named('main')] }));
  let started = 0;
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && sent.url().endsWith('/analyze')) started += 1;
  });
  await page.goto('/mock/gitg');
  await change(page).click();
  await expect(row(page, /^main/)).toBeVisible();
  const find = choice(page).getByRole('searchbox');
  await find.fill('f9e8d7c6b5a4938271605f4e3d2c1b0a99887766');
  await find.press('Enter');
  await expect(page).toHaveURL(/\/commit\/f9e8d7c6b5a4938271605f4e3d2c1b0a99887766/);
  expect(started).toBe(0);
});

test('a list that was loaded stays when it cannot be refreshed', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.clock.install();
  let isDown = false;
  const asked = await stubRevisions(page, (query) =>
    isDown ? 502 : { items: [named(query.get('kind') === 'tag' ? 'v1' : 'main')] },
  );
  await page.goto('/mock/gitg');
  await change(page).click();
  await expect(row(page, /^main/)).toBeVisible();
  await row(page, 'Tags').click();
  await expect(row(page, /^v1/)).toBeVisible();
  await page.clock.fastForward(61_000);
  isDown = true;
  const refused = page.waitForResponse(
    (response) => response.url().includes('/revisions?') && response.status() === 502,
  );
  await row(page, 'Branches').click();
  await refused;
  // The next list shows that the refused answer has arrived on the screen.
  await row(page, 'Commits').click();
  await expect(choice(page)).toContainText('The commits could not be loaded.');
  await row(page, 'Branches').click();
  await expect(row(page, /^main/)).toBeVisible();
  await expect(choice(page)).not.toContainText('could not be loaded');
  expect(asked.length).toBeGreaterThanOrEqual(4);
});

test('a search that fails or finds too much never says that nothing matches', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let found: Partial<RevisionList> | number = 502;
  await stubRevisions(page, (query) =>
    query.has('startsWith') ? found : { items: [named('main')], hasMore: true },
  );
  await page.goto('/mock/gitg');
  await change(page).click();
  await choice(page).getByRole('searchbox').fill('zebra');
  await expect(choice(page).getByRole('alert').last()).toHaveText(
    'GitHub could not be searched for more branches.',
  );
  await expect(choice(page)).not.toContainText('No branch here matches');
  found = { items: [], hasMore: true };
  await row(page, 'Search again').click();
  await expect(choice(page)).toContainText('Too many branches start with “zebra”.');
  await expect(choice(page)).not.toContainText('No branch here matches');
});

for (const [outcome, answer, said] of [
  ['fails', 502, 'GitHub could not be searched for more branches.'],
  ['finds too much', { items: [], hasMore: true }, 'Too many branches start with “zebra”.'],
  ['finds nothing', { items: [], hasMore: false }, 'Open zebra'],
] satisfies [string, Partial<RevisionList> | number, string][]) {
  test(`Enter opens no other branch when the search ${outcome}`, async ({ page, request }) => {
    await analyzeMockRepository(request);
    await stubRevisions(page, (query) =>
      query.has('startsWith')
        ? answer
        : { items: [named('main'), named('fix-zebra')], hasMore: true },
    );
    const started: (string | null)[] = [];
    await page.route('**/analyze', async (route) => {
      started.push(route.request().postData());
      await route.fulfill({ status: 503, json: {} });
    });
    await page.goto('/mock/gitg');
    await change(page).click();
    await expect(row(page, /^main/)).toBeVisible();
    const find = choice(page).getByRole('searchbox');
    await find.fill('zebra');
    // The list shows one that only contains what was typed, and says it is not complete.
    await expect(row(page, 'Open zebra')).toBeVisible();
    await expect(row(page, /^fix-zebra/)).toBeVisible();
    await find.press('Enter');
    await expect(choice(page)).toContainText(said);
    await row(page, 'Open zebra').click();
    // What Enter opened would have come first in this list.
    await expect.poll(() => started).toEqual(['{"ref":"zebra"}']);
  });
}

test('a pasted commit opens, not one that only mentions it', async ({ page, request }) => {
  const { analysisId } = await startAnalysis(request, { ref: 'develop' });
  await waitForAnalysis(request, analysisId);
  await analyzeMockRepository(request);
  const pasted = 'f9e8d7c6b5a4938271605f4e3d2c1b0a99887766';
  const titled = (sha: string, title: string): RevisionItem => ({
    ...named(sha, sha),
    title,
  });
  const revert = titled('a'.repeat(40), 'Revert f9e8d7c');
  // The pasted commit can be older than the listed ones, or one of them.
  for (const items of [[revert], [revert, titled(pasted, 'Add a door')]]) {
    await page.unrouteAll();
    await stubRevisions(page, () => ({ items }));
    await page.goto('/mock/gitg');
    await change(page).click();
    await row(page, 'Commits').click();
    const find = choice(page).getByRole('searchbox');
    await find.fill('f9e8d7c');
    await expect(row(page, /^Revert f9e8d7c/)).toBeVisible();
    await find.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/commit/${pasted}`));
  }
});

test('trying again with the keyboard keeps the focus in the choice', async ({ page, request }) => {
  await analyzeMockRepository(request);
  let isDown = true;
  await stubRevisions(page, (query) =>
    isDown ? 502 : { items: query.has('startsWith') ? [] : [named('main')], hasMore: true },
  );
  await page.goto('/mock/gitg');
  await change(page).click();
  const find = choice(page).getByRole('searchbox');
  const again = async (name: string): Promise<void> => {
    await expect(row(page, name)).toBeVisible();
    isDown = false;
    await row(page, name).press('Enter');
    await expect(row(page, name)).toBeHidden();
    await expect(find).toBeFocused();
  };
  await again('Try again');
  isDown = true;
  await find.fill('zebra');
  await again('Search again');

  await page.route('**/analyze', (route) => route.fulfill({ status: 503, json: {} }));
  await row(page, 'Open zebra').press('Enter');
  await expect(row(page, 'Open zebra')).toBeHidden();
  await expect(find).toBeFocused();
});

test('an older commit can be pasted although the open branch is gone', async ({
  page,
  request,
}) => {
  const { analysisId } = await startAnalysis(request, { ref: 'develop' });
  await waitForAnalysis(request, analysisId);
  await analyzeMockRepository(request);
  await stubRevisions(page, (query) =>
    query.get('kind') === 'commit' ? 404 : { items: [named('main')] },
  );
  await page.goto('/mock/gitg');
  await change(page).click();
  await row(page, 'Commits').click();
  await expect(choice(page)).toContainText('The commits could not be loaded.');
  const find = choice(page).getByRole('searchbox');
  await find.fill('f9e8d7c');
  await expect(row(page, 'Open f9e8d7c')).toBeVisible();
  await find.press('Enter');
  await expect(page).toHaveURL(/\/commit\/f9e8d7c6b5a4938271605f4e3d2c1b0a99887766/);
});

test('Enter opens no branch in other capitals while the list is not complete', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  // GitHub tells capitals apart, so `zebra-b` is not found and only `zebra-a` is listed.
  const asked = await stubRevisions(page, (query) =>
    query.has('startsWith') ? {} : { items: [named('main'), named('zebra-a')], hasMore: true },
  );
  const started: (string | null)[] = [];
  await page.route('**/analyze', async (route) => {
    started.push(route.request().postData());
    await route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/mock/gitg');
  await change(page).click();
  const find = choice(page).getByRole('searchbox');
  await find.fill('ZEBRA');
  await expect(row(page, 'Open ZEBRA')).toBeVisible();
  expect(asked.at(-1)).toBe('kind=branch&startsWith=ZEBRA');
  await find.press('Enter');
  await row(page, 'Open ZEBRA').click();
  // What Enter opened would have come first in this list.
  await expect.poll(() => started).toEqual(['{"ref":"ZEBRA"}']);
});

test('a pasted commit of a listed branch shows that it opens', async ({ page, request }) => {
  await analyzeMockRepository(request);
  const sha = 'c'.repeat(40);
  await stubRevisions(page, () => ({ items: [named('main'), named('next', sha)] }));
  let answer = (): void => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/analyze', async (route) => {
    await answered;
    await route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/mock/gitg');
  await change(page).click();
  await expect(row(page, /^main/)).not.toContainText('Opening…');
  const find = choice(page).getByRole('searchbox');
  await find.fill(sha);
  await find.press('Enter');
  await expect(row(page, /^next/)).toContainText('Opening…');
  answer();
  await expect(row(page, /^next/)).not.toContainText('Opening…');
});
