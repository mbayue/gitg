import { expect, type Locator, type Page, type Route, test } from '@playwright/test';
import { forgetSlowRepository } from './helpers';

/**
 * The home page, a running analysis and every message in Bloom (Spec #87,
 * ticket #95). `entry`, `journeys`, `recent` and `recovery` test them against the
 * real API, so states here are stubs.
 */

const ID = '11111111-2222-4333-8444-555555555555';
const SHA = '3f9c1ae5b1a4c9d2e7f8a0b1c2d3e4f5a6b7c8d9';
const TOKEN = 'ghp_bloom_fixture_token_value';
const UPSTREAM_MARKER = 'upstream-secret-body';

const title = (page: Page): Locator => page.getByRole('heading', { level: 1 });
const picture = (page: Page): Locator => page.locator('canvas[data-bloom-place]');
const field = (page: Page): Locator => page.getByRole('textbox', { name: 'Repository' });
const send = (page: Page): Locator => page.getByRole('button', { name: 'Analyze', exact: true });
const tokenBox = (page: Page): Locator => page.getByRole('textbox', { name: 'GitHub token' });
const example = (page: Page, name: string): Locator =>
  page.getByRole('group', { name: 'Example repositories' }).getByRole('button', { name });

const analysis = (changes: object = {}): object => ({
  data: {
    id: ID,
    repository: { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' },
    commitSha: SHA,
    ref: 'main',
    status: 'running',
    stage: 'repository.parsing',
    progress: 46,
    errorCode: null,
    truncated: false,
    counts: null,
    packages: null,
    dependencies: null,
    diagnostics: null,
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:01.000Z',
    startedAt: '2026-12-11T00:00:01.000Z',
    completedAt: null,
    ...changes,
  },
  meta: { requestId: 'r' },
});

const refuse = (route: Route, name: string, status: number, headers = {}): Promise<void> =>
  route.fulfill({
    status,
    contentType: 'application/problem+json',
    headers,
    body: JSON.stringify({
      type: `https://gitg.xyz/problems/${name}`,
      title: name,
      status,
      detail: UPSTREAM_MARKER,
      instance: '/',
      requestId: 'r',
    }),
  });

/** Opens an analysis with this answer. Its live updates keep waiting, unless they are stubbed. */
async function openAnalysis(page: Page, changes: object): Promise<void> {
  await page.route(`**/api/v1/analyses/${ID}/events`, () => undefined);
  await page.route(`**/api/v1/analyses/${ID}`, (route) =>
    route.fulfill({ json: analysis(changes) }),
  );
  await page.goto(`/analyses/${ID}`);
}

/** How many times the picture was drawn so far. */
const framesOf = (page: Page): Promise<number> =>
  picture(page).evaluate(
    (canvas) =>
      (
        canvas as HTMLCanvasElement & { __gitgBloom: { probe: () => { frames: number } } }
      ).__gitgBloom.probe().frames,
  );

/** Nothing draws any more. */
const expectToRest = (page: Page): Promise<void> =>
  expect
    .poll(async () => {
      const before = await framesOf(page);
      await page.waitForTimeout(300);
      return (await framesOf(page)) - before;
    })
    .toBe(0);

/** Nothing sticks out sideways, and all words can be reached. */
async function expectToFit(page: Page): Promise<void> {
  const over = await page.evaluate(() => {
    const panel = document.querySelector('main');
    if (panel === null) throw new Error('there is no main part');
    return {
      page: document.documentElement.scrollWidth - innerWidth,
      panel: panel.scrollWidth - panel.clientWidth,
    };
  });
  expect(over).toEqual({ page: 0, panel: 0 });
}

test('an example fills the box and shows its flowers, and starts nothing', async ({ page }) => {
  const starts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') starts.push(request.url());
  });
  await page.goto('/');
  await expect(title(page)).toHaveText('See your repository in bloom');
  await expect(send(page)).toBeDisabled();
  await expect(picture(page)).toHaveAccessibleName(/^facebook\/react as a garden of \d+ flowers$/);
  await expectToFit(page);

  await example(page, 'colinhacks/zod').click();
  await expect(field(page)).toHaveValue('colinhacks/zod');
  await expect(field(page)).toBeFocused();
  await expect(picture(page)).toHaveAccessibleName('colinhacks/zod as a flower');
  await expect(send(page)).toBeEnabled();

  // Its picture stays while something else is typed.
  await field(page).fill('honojs/hon');
  await expect(picture(page)).toHaveAccessibleName('colinhacks/zod as a flower');
  await field(page).fill('https://github.com/HonoJS/hono');
  await expect(picture(page)).toHaveAccessibleName(/^honojs\/hono as a/);
  expect(starts).toEqual([]);
});

test('works without its picture in a browser that refuses to draw', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto('/');
  // The picture arrives after the words, and must not take them away.
  await expect(page.getByRole('img', { name: /^facebook\/react as/ })).toBeAttached();
  await expect(title(page)).toHaveText('See your repository in bloom');
  await field(page).fill('mock/gitg');
  await send(page).click();
  await expect(page.getByRole('navigation', { name: 'Views' })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByLabel('Find a file or folder')).toBeVisible();
});

test('a screen that cannot be downloaded says so, and can be asked for again', async ({ page }) => {
  await page.route('**/assets/analysis-screen-*.js', (route) => route.abort());
  await openAnalysis(page, {});
  await expect(title(page)).toHaveText('This page didn’t load');
  await expectToFit(page);
  // No empty place for flowers above the words.
  expect((await page.getByRole('main').boundingBox())?.y).toBeLessThan(120);
  await page.unroute('**/assets/analysis-screen-*.js');
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(title(page)).toHaveText('Analyzing gitg');
});

test('says how to write a repository, and / goes to the box', async ({ page }) => {
  await page.goto('/');
  await expect(title(page)).toBeVisible();
  await page.keyboard.press('/');
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('');
  await field(page).fill('nope');
  await expect(page.locator('#repository-error')).toContainText('owner/repo');
  await expect(field(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(send(page)).toBeDisabled();
});

test('a link fills the form, and one press grows the repository', async ({ page }) => {
  await page.goto('/?repo=mock/gitg&ref=main');
  await expect(field(page)).toHaveValue('mock/gitg');
  // The branch can be seen while its box is folded away.
  const options = page.getByText('Branch or private access');
  await expect(options).toContainText('main');
  await options.click();
  await expect(page.getByRole('textbox', { name: 'Branch, tag or commit' })).toHaveValue('main');
  await send(page).click();
  await expect(page.getByRole('navigation', { name: 'Views' })).toBeVisible({ timeout: 45_000 });
});

test('a private repository asks for a token, which stays out of the address and storage', async ({
  page,
}) => {
  const tokens: (string | undefined)[] = [];
  await page.route('**/api/v1/repositories/mock/secret**', (route) => {
    tokens.push(route.request().headers()['x-github-token']);
    return refuse(route, 'repository-not-found', 404);
  });
  await page.goto('/');
  await field(page).fill('mock/secret');
  await send(page).click();
  const problem = page.locator('#repository-error');
  await expect(problem).toContainText('was not found');
  await expect(problem).not.toContainText('Analyze');
  await expect(problem).not.toContainText(UPSTREAM_MARKER);
  await expect(tokenBox(page)).toBeFocused();
  await expectToFit(page);

  await tokenBox(page).fill(TOKEN);
  await send(page).click();
  await expect.poll(() => tokens.at(-1)).toBe(TOKEN);
  expect(tokens[0]).toBeUndefined();
  expect(page.url()).not.toContain(TOKEN);
  const storage = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  );
  expect(storage).not.toContain(TOKEN);

  // It can be seen while its box is folded away, and forgotten again.
  await expect(send(page)).toBeEnabled();
  const options = page.getByText('Branch or private access');
  await options.click();
  await expect(options).toContainText('Token set');
  await options.click();
  await page.getByRole('button', { name: 'Forget the token' }).click();
  await expect(tokenBox(page)).toHaveValue('');
  await expect(tokenBox(page)).toBeFocused();
  const asked = tokens.length;
  await send(page).click();
  await expect.poll(() => tokens.length).toBeGreaterThan(asked);
  expect(tokens.at(-1)).toBeUndefined();
});

test('keeps the repository in the box while it is being checked', async ({ page }) => {
  let answer = (): void => undefined;
  const waiting = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/v1/repositories/mock/gitg/analyze', async (route) => {
    await waiting;
    await refuse(route, 'analysis-queue-full', 503);
  });
  await page.goto('/?repo=mock/gitg');
  await field(page).press('Enter');
  await expect(page.getByRole('button', { name: 'Checking…' })).toBeVisible();
  await expect(field(page)).not.toBeEditable();
  await expect(field(page)).toBeFocused();
  await expect(example(page, 'honojs/hono')).toBeDisabled();
  answer();
  const problem = page.locator('#repository-error');
  await expect(problem).toContainText('queue is full');
  await expect(problem).not.toContainText(UPSTREAM_MARKER);
  await expect(field(page)).toBeEditable();
  await expect(example(page, 'honojs/hono')).toBeEnabled();
});

test('a limit counts down, and an example does not get around it', async ({ page }) => {
  await page.route('**/api/v1/repositories/mock/gitg/analyze', (route) =>
    refuse(route, 'analyze-quota-exceeded', 429, { 'retry-after': '5' }),
  );
  await page.goto('/?repo=mock/gitg');
  await send(page).click();
  const problem = page.locator('#repository-error');
  await expect(problem).toContainText(/Try again in \d seconds?/);
  await expect(problem).not.toContainText(UPSTREAM_MARKER);
  await example(page, 'honojs/hono').click();
  await expect(send(page)).toBeDisabled();
  // Opening a pull request starts no analysis, so it has nothing to wait for.
  await field(page).fill('https://github.com/mock/gitg/pull/2');
  await expect(send(page)).toBeEnabled();
  await field(page).fill('honojs/hono');
  await expect(send(page)).toBeDisabled();
  await expect(problem).toContainText('The wait is over', { timeout: 9_000 });
  await expect(send(page)).toBeEnabled();
});

test('lists recent analyses, or says what to do without them', async ({ page }) => {
  let isBroken = true;
  await page.route('**/api/v1/repositories?**', (route) =>
    isBroken
      ? refuse(route, 'internal', 503)
      : route.fulfill({
          json: {
            data: [
              {
                owner: 'mock',
                name: 'gitg',
                description: null,
                language: null,
                stars: 0,
                latestAnalysis: {
                  id: ID,
                  ref: 'main',
                  commitSha: SHA,
                  completedAt: new Date().toISOString(),
                },
              },
            ],
            meta: { requestId: 'r', nextCursor: null },
          },
        }),
  );
  await page.goto('/');
  const recent = page.getByRole('region', { name: 'Recently analyzed' });
  await expect(recent.getByRole('alert')).toHaveText('Recent analyses could not be loaded.');
  isBroken = false;
  await recent.getByRole('button', { name: 'Try again' }).click();
  await expect(recent.getByRole('link', { name: /mock\/gitg/ })).toHaveAttribute(
    'href',
    '/mock/gitg',
  );
});

test('has the whole home page in sight on a laptop, and each message has its own flower', async ({
  page,
}, { project }) => {
  test.skip(!project.name.startsWith('desktop'), 'a phone scrolls');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/v1/repositories?**', (route) =>
    route.fulfill({
      json: {
        data: Array.from({ length: 6 }, (_, index) => ({
          owner: 'mock',
          name: `repository-${index}`,
          description: null,
          language: null,
          stars: 0,
          latestAnalysis: {
            id: ID,
            ref: 'main',
            commitSha: SHA,
            completedAt: new Date().toISOString(),
          },
        })),
        meta: { requestId: 'r', nextCursor: 'more' },
      },
    }),
  );
  await page.goto('/');
  await expect(page.getByRole('link', { name: /repository-5/ })).toBeVisible();
  await expect(picture(page)).toBeVisible();
  const hidden = await page
    .getByRole('main')
    .evaluate((panel) => panel.scrollHeight - panel.clientHeight);
  expect(hidden).toBe(0);

  const flowers: (string | null)[] = [];
  await page.route('**/api/v1/repositories/mock/secret**', (route) =>
    refuse(route, 'repository-not-found', 404),
  );
  await page.route(`**/api/v1/analyses/${ID}`, (route) => route.abort('internetdisconnected'));
  for (const [path, heading] of [
    ['/mock/secret', 'gitg can’t open this repository'],
    [`/analyses/${ID}`, 'gitg can’t be reached'],
    ['/no/such/page/at/all', 'Nothing grows here'],
  ] as const) {
    await page.goto(path);
    await expect(title(page)).toHaveText(heading);
    flowers.push(await picture(page).getAttribute('aria-label'));
  }
  expect(new Set(flowers).size).toBe(3);
});

test('still has flowers and a form when the examples cannot be downloaded', async ({ page }) => {
  await page.route('**/assets/examples-*.js', (route) => route.abort());
  await page.goto('/');
  await expect(picture(page)).toHaveAccessibleName('A flower');
  await field(page).fill('mock/gitg');
  await expect(send(page)).toBeEnabled();
});

test('shows how far an analysis has come', async ({ page }) => {
  await openAnalysis(page, {});
  await expect(title(page)).toHaveText('Analyzing gitg');
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '46');
  await expect(page.getByRole('listitem')).toHaveText([
    /Fetching repository\s*Done/,
    /Parsing sources\s*In progress/,
    /Building graph\s*Waiting/,
  ]);
  await expect(picture(page)).toHaveAccessibleName('A flower, 46% open');
  await expectToFit(page);
});

test('a flower that has grown stops drawing, and does not answer the pointer', async ({ page }) => {
  await openAnalysis(page, {});
  await expect(picture(page)).toBeVisible();
  await expectToRest(page);
  const before = await framesOf(page);
  expect(before).toBeGreaterThan(10);
  await picture(page).hover({ position: { x: 200, y: 200 }, force: true });
  await page.waitForTimeout(300);
  expect(await framesOf(page)).toBe(before);
  // It is only at rest: other colours are drawn at once.
  await page.getByRole('button', { name: /colours/ }).click();
  await expect.poll(() => framesOf(page)).toBeGreaterThan(before);
  await expectToRest(page);
});

test('an analysis whose token was lost takes it again', async ({ page }) => {
  const tokens: (string | undefined)[] = [];
  await page.route('**/api/v1/repositories/mock/gitg/analyze', (route) => {
    tokens.push(route.request().headers()['x-github-token']);
    return refuse(route, 'analysis-queue-full', 503);
  });
  await openAnalysis(page, {
    status: 'failed',
    stage: 'analysis.failed',
    errorCode: 'ANALYSIS_TOKEN_UNREADABLE',
  });
  await expect(page.getByRole('main')).toContainText('Enter the token again');
  await expectToFit(page);
  await tokenBox(page).fill(TOKEN);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toContainText('A token is set.');
  await page.getByRole('button', { name: 'Analyze again' }).click();
  await expect.poll(() => tokens).toEqual([TOKEN]);
  expect(page.url()).not.toContain(TOKEN);
});

test('grows a repository from the form to its flowers', async ({ page }) => {
  await forgetSlowRepository();
  await page.goto('/?repo=mock/gitg-slow&ref=v0.9.0');
  await send(page).click();
  await expect(page).toHaveURL(/\/analyses\/[0-9a-f-]+$/);
  await expect(title(page)).toHaveText(/^(Analyzing )?(mock\/)?gitg-slow$/);
  await expect(page.getByRole('navigation', { name: 'Views' })).toBeVisible({ timeout: 45_000 });
});

test('says when live updates stop, and reads the analysis again', async ({ page }) => {
  await openAnalysis(page, {});
  await expect(title(page)).toHaveText('Analyzing gitg');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  let reads = 0;
  await page.route(`**/api/v1/analyses/${ID}/events`, (route) =>
    route.fulfill({ headers: { 'content-type': 'text/event-stream' }, body: 'retry: 50\n\n' }),
  );
  await page.route(`**/api/v1/analyses/${ID}`, (route) => {
    reads += 1;
    return route.fulfill({ json: analysis() });
  });
  await page.reload();
  await expect(title(page)).toHaveText('Live updates stopped', { timeout: 15_000 });
  await expect(page.getByRole('listitem').nth(1)).toContainText('Paused');
  await expectToFit(page);
  const before = reads;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => reads).toBeGreaterThan(before);
});

for (const [status, heading, words] of [
  ['failed', 'This analysis failed', /took|time|longer/i],
  ['cancelled', 'This analysis was cancelled', /Nothing was saved/],
] as const) {
  test(`a ${status} analysis explains itself and can start again`, async ({ page }) => {
    await page.route('**/api/v1/repositories/mock/gitg/analyze', (route) =>
      refuse(route, 'analysis-queue-full', 503),
    );
    await openAnalysis(page, {
      status,
      stage: `analysis.${status}`,
      errorCode: status === 'failed' ? 'ANALYSIS_TIMEOUT' : null,
    });
    await expect(title(page)).toHaveText(heading);
    await expect(page.getByRole('main')).toContainText(words);
    await expect(page.getByRole('main')).not.toContainText('ANALYSIS_TIMEOUT');
    await expectToFit(page);
    await page.getByRole('button', { name: 'Analyze again' }).click();
    const problem = page.getByRole('alert');
    await expect(problem).not.toBeEmpty();
    await expect(problem).not.toContainText(UPSTREAM_MARKER);
    await page.getByRole('link', { name: 'Choose another repository' }).click();
    await expect(field(page)).toBeVisible();
  });
}

test('a missing result takes a token, and says when that did not help', async ({ page }) => {
  const tokens: (string | undefined)[] = [];
  await page.route(`**/api/v1/analyses/${ID}`, (route) => {
    tokens.push(route.request().headers()['x-github-token']);
    return refuse(route, 'analysis-not-found', 404);
  });
  await page.goto(`/analyses/${ID}`);
  await expect(title(page)).toHaveText('This result isn’t available');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expectToFit(page);
  await tokenBox(page).fill(TOKEN);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('can’t open it either');
  await expect(tokenBox(page)).toHaveValue('');
  expect(tokens.at(-1)).toBe(TOKEN);
  expect(page.url()).not.toContain(TOKEN);
});

test('a repository that cannot be opened, and an address that is nothing', async ({ page }) => {
  await page.route('**/api/v1/repositories/mock/secret**', (route) =>
    refuse(route, 'repository-not-found', 404),
  );
  await page.goto('/mock/secret');
  await expect(title(page)).toHaveText('gitg can’t open this repository');
  await expect(tokenBox(page)).toBeVisible();
  await expectToFit(page);

  await page.goto('/no/such/page/at/all');
  await expect(title(page)).toHaveText('Nothing grows here');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expectToFit(page);
  await page.getByRole('link', { name: 'Choose a repository' }).click();
  await expect(field(page)).toBeVisible();
});

test('without a connection it says so, and tries again', async ({ page }) => {
  let isOffline = true;
  await page.route(`**/api/v1/analyses/${ID}/events`, () => undefined);
  await page.route(`**/api/v1/analyses/${ID}`, (route) =>
    isOffline ? route.abort('internetdisconnected') : route.fulfill({ json: analysis() }),
  );
  await page.goto(`/analyses/${ID}`);
  await expect(title(page)).toHaveText('gitg can’t be reached');
  await expect(page.getByRole('main')).toContainText('Check your connection');
  isOffline = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(title(page)).toHaveText('Analyzing gitg');
});

test('a repository that nobody grew yet starts from its own address', async ({ page }) => {
  let starts = 0;
  await page.route('**/api/v1/repositories/mock/fresh**', (route) => {
    if (route.request().method() === 'POST') {
      starts += 1;
      return refuse(route, 'analysis-queue-full', 503);
    }
    return route.fulfill({
      json: {
        data: {
          repository: {
            owner: 'mock',
            repo: 'fresh',
            fullName: 'mock/fresh',
            url: 'https://github.com/mock/fresh',
            // One long word must wrap instead of pushing the page sideways.
            description: `A new repository ${'x'.repeat(90)}`,
            defaultBranch: 'main',
            private: false,
            stars: 1,
            forks: 0,
            language: 'TypeScript',
            topics: [],
            license: null,
            createdAt: '2026-12-11T00:00:00.000Z',
            updatedAt: '2026-12-11T00:00:00.000Z',
          },
          latestAnalysis: null,
        },
        meta: { requestId: 'r' },
      },
    });
  });
  await page.goto('/mock/fresh');
  await expect(title(page)).toHaveText('mock/fresh');
  await expect(page.getByRole('main')).toContainText('1 star');
  expect(starts).toBe(0);
  await expectToFit(page);
  await send(page).click();
  await expect(page.getByRole('alert')).not.toBeEmpty();
  expect(starts).toBe(1);
});
