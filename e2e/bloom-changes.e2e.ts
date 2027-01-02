import { expect, type Locator, type Page, test } from '@playwright/test';
import type { RepositoryChanges } from '@/api/contracts';
import { analyzeMockRepository, picture, startAnalysis, title, waitForAnalysis } from './helpers';

/** Seeing what is different between two commits (ticket #110). */

const MAIN = 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678';
const FIRST = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';
const COMPARED = `/mock/gitg/commit/${MAIN}/graph?compare=${FIRST}`;
const WORDS = '4 files changed: 1 new, 1 edited, 1 moved and 1 removed.';

const panel = (page: Page): Locator => page.locator('.bloom-panel');
const compare = (page: Page): Locator =>
  page.getByRole('button', { name: /(Compare with another|Compared with)/ });
const choice = (page: Page): Locator =>
  page.getByRole('region', { name: 'Branches, tags and commits to compare with' });
/** Exact, because "Removed 1" has "moved 1" in it. */
const section = (page: Page, name: string): Locator =>
  page.getByRole('region', { name, exact: true });

/** Answers the comparison with a change of the real one. */
async function stubChanges(page: Page, change: Partial<RepositoryChanges>): Promise<void> {
  await page.route('**/api/v1/repositories/*/*/changes?*', async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, data: { ...body.data, ...change } } });
  });
}

test('a commit is compared by choosing it, and the address shows the same again', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let started = 0;
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && sent.url().endsWith('/analyze')) started += 1;
  });
  await page.goto('/mock/gitg/graph?colorBy=type');
  await compare(page).click();
  await choice(page).getByRole('button', { name: 'Commits' }).click();
  // The open commit is listed, but it is not one to compare with.
  await expect(choice(page)).toContainText('Start the multi-language fixture');
  await expect(
    choice(page).getByRole('button', { name: /Start the multi-language fixture/ }),
  ).toHaveCount(0);
  await choice(page)
    .getByRole('button', { name: /^Try a smaller fixture first/ })
    .click();

  await expect(panel(page)).toContainText(WORDS);
  await expect(choice(page)).toBeHidden();
  await expect(compare(page)).toBeFocused();
  await expect(panel(page)).toContainText('Since “Try a smaller fixture first”');
  const address = new URL(page.url());
  expect(address.pathname).toBe(`/mock/gitg/commit/${MAIN}/graph`);
  expect(Object.fromEntries(address.searchParams)).toEqual({ colorBy: 'type', compare: FIRST });

  await page.reload();
  await expect(panel(page)).toContainText(WORDS);
  expect(started).toBe(0);

  await page.getByRole('link', { name: /^Stop/ }).click();
  await expect(compare(page)).toContainText('Compare with another');
  await expect(compare(page)).toBeFocused();
  await expect(panel(page)).not.toContainText('files changed');
  expect(new URL(page.url()).searchParams.has('compare')).toBe(false);
});

test('choosing a typed branch again resolves its current commit', async ({ page, request }) => {
  await analyzeMockRepository(request);
  const other = 'd'.repeat(40);
  let tip = FIRST;
  await page.route('**/api/v1/repositories/*/*/changes?*', async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('base', FIRST);
    const body = await (await route.fetch({ url: url.href })).json();
    body.data.base.sha = tip;
    body.data.from = tip;
    await route.fulfill({ json: body });
  });
  await page.goto(`/mock/gitg/commit/${MAIN}/graph`);
  for (const sha of [FIRST, other]) {
    tip = sha;
    await compare(page).click();
    await choice(page).getByRole('searchbox').fill('moving-branch');
    await choice(page).getByRole('button', { name: 'Compare with moving-branch' }).click();
    await expect(page).toHaveURL(new RegExp(`compare=${sha}`));
    await page.getByRole('link', { name: /^Stop/ }).click();
    await expect(compare(page)).toContainText('Compare with another');
    await expect(compare(page)).toHaveAttribute('aria-expanded', 'false');
  }
});

test('every change has a word in the panel, the picture, the file and the file list', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.goto(COMPARED);
  await expect(section(page, 'New 1')).toContainText('api.test.ts');
  await expect(section(page, 'Edited 1')).toContainText('App.tsx');
  await expect(section(page, 'Moved 1')).toContainText('from src/old/engine.rs');
  await expect(section(page, 'Removed 1')).toContainText('src/lib/legacy.ts');
  await expect(picture(page)).toHaveAccessibleName(
    /Files lit up by their change: 1 new, 1 edited, 1 moved and 1 removed\./,
  );

  await section(page, 'Moved 1').getByRole('button').click();
  await expect(title(page)).toHaveText('engine.rs');
  await expect(panel(page)).toContainText('Moved here from src/old/engine.rs since commit 0a1b2c3');

  await page.goto(`${COMPARED}&view=files&node=src/App.tsx`);
  await expect(page.getByRole('treeitem', { name: /App\.tsx/ })).toContainText('edited');
  await expect(page.getByRole('treeitem', { name: /engine\.rs/ })).toContainText('moved');
});

test('an older commit says so, and the two can be swapped', async ({ page, request }) => {
  const { analysisId } = await startAnalysis(request, { ref: FIRST });
  await waitForAnalysis(request, analysisId);
  await analyzeMockRepository(request);
  await page.goto(`/mock/gitg/commit/${FIRST}/graph?compare=${MAIN}`);
  await expect(panel(page)).toContainText('The open commit is older than commit b1a2c3d.');
  await page.getByRole('button', { name: 'Swap the two' }).click();
  await expect(panel(page)).toContainText('Since “Try a smaller fixture first”');
  await expect(title(page)).toBeFocused();
  const address = new URL(page.url());
  expect(address.pathname).toBe(`/mock/gitg/commit/${MAIN}/graph`);
  expect(address.searchParams.get('compare')).toBe(FIRST);
  // Both are analyzed, so their imports are compared without asking.
  await expect(panel(page)).toContainText('4 new imports.');
});

test('imports are only compared after asking, when the other commit has no analysis', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.route(`**/api/v1/repositories/mock/gitg?saved=${FIRST}`, async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...body, data: { ...body.data, latestAnalysis: null } },
    });
  });
  const held = Promise.withResolvers<void>();
  const started: (string | null)[] = [];
  await page.route('**/analyze', async (route) => {
    started.push(route.request().postData());
    await held.promise;
    await route.fulfill({ status: 503, json: {} });
  });
  await page.goto(COMPARED);
  await expect(panel(page)).toContainText('counts as one of your analyses');
  expect(started).toEqual([]);
  await page.getByRole('button', { name: 'Compare the imports too' }).click();
  try {
    await expect(panel(page)).toContainText('Analyzing commit 0a1b2c3 to compare the imports');
    await expect(page.getByRole('button', { name: 'Compare the imports too' })).toHaveCount(0);
  } finally {
    held.resolve();
  }
  await expect(panel(page).getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
  expect(started).toEqual([JSON.stringify({ ref: FIRST })]);
});

test('an analysis for the imports that cannot be followed says so', async ({ page, request }) => {
  const { id } = await analyzeMockRepository(request);
  await page.route(`**/api/v1/repositories/mock/gitg?saved=${FIRST}`, async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...body, data: { ...body.data, latestAnalysis: null } },
    });
  });
  const other = '00000000-0000-4000-8000-000000000000';
  await page.route('**/analyze', (route) =>
    route.fulfill({
      status: 202,
      json: { data: { analysisId: other, status: 'queued' }, meta: { requestId: 'stub' } },
    }),
  );
  let isDown = true;
  await page.route(`**/api/v1/analyses/${other}`, async (route) => {
    if (isDown) await route.fulfill({ status: 502, json: {} });
    else
      await route.fulfill({
        response: await route.fetch({ url: route.request().url().replace(other, id) }),
      });
  });
  await page.route(`**/api/v1/analyses/${other}/graph`, async (route) => {
    await route.fulfill({
      response: await route.fetch({ url: route.request().url().replace(other, id) }),
    });
  });
  await page.goto(COMPARED);
  await page.getByRole('button', { name: 'Compare the imports too' }).click();
  await expect(panel(page)).toContainText('The imports could not be compared.');
  isDown = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page)).toContainText('The imports between files are the same.');
});

test('waiting and failing have their own words, and a failure can be tried again', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let answer = (): void => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let isDown = true;
  await page.route('**/api/v1/repositories/*/*/changes?*', async (route) => {
    await answered;
    if (isDown) await route.fulfill({ status: 502, json: {} });
    else await route.continue();
  });
  await page.goto(COMPARED);
  await expect(panel(page)).toContainText('Comparing with commit 0a1b2c3…');
  // Nothing is shown that the comparison would take away again.
  await expect(page.getByRole('combobox', { name: 'Petal colours' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Changed files' })).toHaveCount(0);
  answer();
  await expect(panel(page).getByRole('alert').filter({ hasText: 'commit 0a1b2c3' })).toContainText(
    'This could not be compared with commit 0a1b2c3.',
  );
  // The flower is still there to look at.
  await expect(panel(page)).toContainText('tied together by');
  isDown = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page)).toContainText(WORDS);
});

test('a comparison that leaves files out says so', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await stubChanges(page, { isComplete: false });
  await page.goto(COMPARED);
  await expect(panel(page)).toContainText('so some changes are missing here.');
});

test('two branches are compared from where they split', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await stubChanges(page, { relation: 'diverged', from: 'c'.repeat(40) });
  await page.goto(COMPARED);
  await expect(panel(page)).toContainText(
    'This and commit 0a1b2c3 both went on after commit ccccccc.',
  );
  await section(page, 'Moved 1').getByRole('button').click();
  await expect(panel(page)).toContainText('Moved here from src/old/engine.rs since commit ccccccc');
});

test('a comparison with only removed files has no blast radius', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await stubChanges(page, { files: [{ path: 'src/old.rs', change: 'removed', from: null }] });
  await page.goto(`${COMPARED}&scope=impact`);
  await expect(section(page, 'Removed 1')).toBeVisible();
  await expect(panel(page)).not.toContainText(/blast radius/i);
});

test('nothing different is said in words', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await stubChanges(page, { files: [] });
  await page.goto(COMPARED);
  await expect(panel(page)).toContainText('No file here is different.');
  await expect(picture(page)).toHaveAccessibleName(/Nothing here changed\./);
});
