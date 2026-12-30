import { expect, type Locator, type Page, test } from '@playwright/test';
import type { AnalysisFile, AnalysisView } from '@/api/contracts';
import { analyzeMockRepository, startAnalysis, waitForAnalysis } from './helpers';

/** A file's code beside its flower (Spec #87, ticket #94), from the real `mock/gitg` files. */

const title = (page: Page): Locator => page.getByRole('heading', { level: 1 });
const section = (page: Page): Locator => page.getByRole('tabpanel', { name: 'Code' });
const code = (page: Page, path: string): Locator =>
  page.getByRole('textbox', { name: `Code of ${path}` });
const linkedLine = (page: Page): Locator => page.locator('.cm-line.code-linked');
const toButton = '[title="src/components/Button.tsx"]';
const imports = (page: Page): Locator => page.getByRole('tabpanel', { name: /^Imports/ });
const lineField = (page: Page): Locator => section(page).getByLabel('Line', { exact: true });
interface Probe {
  readonly settled: boolean;
  readonly petals: readonly { readonly file: number; readonly x: number; readonly y: number }[];
  readonly lit: number | null;
}
const probe = (page: Page): Promise<Probe> =>
  page
    .locator('canvas')
    .evaluate((canvas) =>
      (canvas as HTMLCanvasElement & { __gitgBloom: { probe: () => Probe } }).__gitgBloom.probe(),
    );
const searchParam = (page: Page, name: string): string | null =>
  new URL(page.url()).searchParams.get(name);

const openFile = (page: Page, analysis: AnalysisView, path: string, query = ''): Promise<unknown> =>
  page.goto(`/analyses/${analysis.id}?bloom=on&node=file:${path}${query}`);

/** Answers one file read, for what `mock/gitg` does not have. */
async function stubFile(page: Page, change: Partial<AnalysisFile['file']>): Promise<void> {
  await page.route('**/api/v1/analyses/*/file?**', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: AnalysisFile };
    await route.fulfill({
      json: { ...body, data: { ...body.data, file: { ...body.data.file, ...change } } },
    });
  });
}

const manyLines = Array.from({ length: 400 }, (_, index) =>
  index % 100 === 41 ? `const needle${index + 1} = true;` : `const line${index + 1} = ${index};`,
).join('\n');

test('shows the file at the analysed commit, and downloads the viewer only then', async ({
  page,
  request,
}) => {
  // `docs/develop.md` is only on this branch: the default branch has no such file.
  const { analysisId } = await startAnalysis(request, { ref: 'develop' });
  const analysis = await waitForAnalysis(request, analysisId);
  const requested: string[] = [];
  page.on('request', (sent) => requested.push(new URL(sent.url()).pathname));
  await page.goto(`/analyses/${analysis.id}?bloom=on`);
  await expect(title(page)).toHaveText('mock/gitg');
  await page.getByLabel('Find a file or folder').fill('develop.md');
  expect(requested.filter((path) => path.includes('code-view'))).toEqual([]);
  await page.keyboard.press('Enter');

  await expect(title(page)).toHaveText('develop.md');
  await expect(code(page, 'docs/develop.md')).toContainText('Branch-specific documentation');
  expect(requested.some((path) => path.includes('code-view'))).toBe(true);
  await expect(section(page).getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
    'href',
    `https://github.com/mock/gitg/blob/${analysis.commitSha}/docs/develop.md`,
  );
});

test('a click on a line number puts the line in the address, and the copied link opens it', async ({
  page,
  request,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const analysis = await analyzeMockRepository(request);
  await page.goto('/?bloom=on');
  await page.goto('/mock/gitg/graph?node=src/App.tsx');
  await expect(code(page, 'src/App.tsx')).toContainText('export function App()');
  await expect(linkedLine(page)).toHaveCount(0);

  await page.locator('.cm-gutterElement', { hasText: /^4$/ }).click();
  await expect(linkedLine(page)).toHaveText('export function App() {');
  expect(searchParam(page, 'line')).toBe('4');
  await expect(lineField(page)).toHaveValue('4');
  await expect(section(page).getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
    'href',
    /\/src\/App\.tsx#L4$/,
  );

  await section(page).getByRole('button', { name: 'Copy link' }).click();
  await expect(section(page).getByRole('status')).toHaveText('Link copied');
  const copied = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  // The commit is in the link, so the line is still the same one when the branch moves on.
  expect(copied.pathname).toBe(`/mock/gitg/commit/${analysis.commitSha}/graph`);
  await page.goto(copied.href);
  await expect(title(page)).toHaveText('App.tsx');
  await expect(linkedLine(page)).toHaveText('export function App() {');
  await expect(linkedLine(page)).toBeInViewport();

  // The line belongs to its file.
  await page.getByRole('tab', { name: 'Imports 2' }).click();
  await imports(page)
    .getByRole('button', { name: /^Button\.tsx/ })
    .click();
  await expect(title(page)).toHaveText('Button.tsx');
  await expect(imports(page)).toBeVisible();
  expect(searchParam(page, 'line')).toBeNull();
  await page.goBack();
  await expect(linkedLine(page)).toHaveText('export function App() {');

  await page.getByRole('tab', { name: /^Imported by/ }).click();
  const importedBy = page.getByRole('tabpanel', { name: /^Imported by/ });
  await importedBy.getByRole('button', { name: /^main\.tsx/ }).click();
  await expect(title(page)).toHaveText('main.tsx');
  await expect(importedBy).toBeVisible();
});

test('a link to a line far down brings that line into sight', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await stubFile(page, { content: manyLines });
  await openFile(page, analysis, 'src/App.tsx', '&line=300');
  await expect(linkedLine(page)).toHaveText('const line300 = 299;');
  await expect(linkedLine(page)).toBeInViewport();

  // A line past the end is the last one; one that is no line at all is ignored.
  await openFile(page, analysis, 'src/App.tsx', '&line=9999');
  await expect(linkedLine(page)).toHaveText('const line400 = 399;');
  await expect(lineField(page)).toHaveValue('400');
  await expect(section(page).getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
    'href',
    /\/src\/App\.tsx#L400$/,
  );
  await openFile(page, analysis, 'src/App.tsx', '&line=-3');
  await expect(code(page, 'src/App.tsx')).toContainText('const line1 = 0;');
  await expect(linkedLine(page)).toHaveCount(0);
});

test('searches inside the file and goes to a line with the keyboard alone', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await stubFile(page, { content: manyLines });
  await openFile(page, analysis, 'src/App.tsx');
  await code(page, 'src/App.tsx').focus();
  await page.keyboard.press('ControlOrMeta+f');
  const field = page.getByRole('textbox', { name: 'Find in this file' });
  await expect(field).toBeFocused();
  await page.keyboard.type('needle');
  const count = section(page)
    .getByRole('status')
    .filter({ hasText: /of|match/i });
  await expect(count).toHaveText('1 of 4');
  await page.keyboard.press('Enter');
  await expect(count).toHaveText('2 of 4');
  await expect(page.locator('.cm-line', { hasText: 'needle142' })).toBeInViewport();
  await page.keyboard.press('Shift+Enter');
  await expect(count).toHaveText('1 of 4');
  await page.keyboard.type('zzz');
  await expect(count).toHaveText('No match');

  // Escape closes the search first, and the file only after that.
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(title(page)).toHaveText('App.tsx');

  await lineField(page).focus();
  await page.keyboard.type('250');
  await page.keyboard.press('Enter');
  await expect(linkedLine(page)).toHaveText('const line250 = 249;');
  await expect(linkedLine(page)).toBeInViewport();
  await expect(lineField(page)).toBeFocused();
  expect(searchParam(page, 'line')).toBe('250');

  // Submitting an empty Line input clears the linked line for keyboard users.
  await lineField(page).fill('');
  await page.keyboard.press('Enter');
  await expect(linkedLine(page)).toHaveCount(0);
  expect(searchParam(page, 'line')).toBeNull();
});

test('an import in the code is a link to its file, and so is the petal beside it', async ({
  page,
  request,
  isMobile,
}) => {
  const analysis = await analyzeMockRepository(request);
  await openFile(page, analysis, 'src/App.tsx');
  const link = code(page, 'src/App.tsx').getByRole('link').first();
  await expect(link).toHaveText('@components/Button');
  // The words are a real address, so they also open in a new tab.
  const href = await link.getAttribute('href');
  expect(href).toBeTruthy();
  const target = new URL(href ?? '', page.url());
  expect(target.pathname).toBe(`/analyses/${analysis.id}`);
  expect(target.searchParams.get('node')).toBe('file:src/components/Button.tsx');
  await link.press('Enter');
  await expect(title(page)).toHaveText('Button.tsx');
  await expect(title(page)).toBeFocused();
  await expect(code(page, 'src/components/Button.tsx')).toContainText('export interface');

  await page.goBack();
  await expect(title(page)).toHaveText('App.tsx');
  // The space around the petal counts too, or a finger would miss it.
  const petal = page.locator(`.code-petal${toButton}`);
  const box = await petal.boundingBox();
  const least = isMobile ? { width: 36, height: 24 } : { width: 26, height: 22 };
  expect(box?.width).toBeGreaterThanOrEqual(least.width);
  expect(box?.height).toBeGreaterThanOrEqual(least.height);
  const corner = { x: 1, y: 1 };
  if (isMobile) await petal.tap({ position: corner });
  else await petal.click({ position: corner });
  await expect(title(page)).toHaveText('Button.tsx');

  if (isMobile) {
    await page.goBack();
    await expect(title(page)).toHaveText('App.tsx');
    await petal.tap({ position: { x: 33, y: 21 } });
    await expect(title(page)).toHaveText('Button.tsx');
  }
});

test('code and flower point at each other', async ({ page, request, isMobile }) => {
  test.skip(isMobile, 'a finger does not point');
  const analysis = await analyzeMockRepository(request);
  await openFile(page, analysis, 'src/App.tsx');
  const file = Number(await page.locator(`.code-link${toButton}`).getAttribute('data-file'));
  await expect.poll(async () => (await probe(page)).settled).toBe(true);
  const petal = (await probe(page)).petals.find((other) => other.file === file);
  if (petal === undefined) throw new Error('The file has no petal.');
  await expect(page.locator('.code-pointed')).toHaveCount(0);
  await page.mouse.move(petal.x, petal.y);
  await expect(page.locator('.code-pointed')).toContainText('@components/Button');

  // Now the other way: the import, its petal beside the line, and its row.
  await page.locator(`.code-link${toButton}`).hover();
  await expect(page.locator('.code-pointed')).toHaveCount(0);
  await expect.poll(async () => (await probe(page)).lit).toBe(file);
  await title(page).hover();
  await expect.poll(async () => (await probe(page)).lit).toBeNull();
  await page.locator(`.code-petal${toButton}`).hover();
  await expect.poll(async () => (await probe(page)).lit).toBe(file);
  await page.getByRole('tab', { name: 'Imports 2' }).click();
  await imports(page)
    .getByRole('button', { name: /^Button\.tsx/ })
    .hover();
  await expect.poll(async () => (await probe(page)).lit).toBe(file);
});

test('says why a binary, a large and an empty file are not shown, and links to GitHub', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  for (const [change, reason] of [
    [{ content: null, isBinary: true, omittedReason: 'binary' }, 'This is a binary file'],
    [
      { content: null, size: 812 * 1024, omittedReason: 'too_large' },
      'This file is 812 KB. Files over 500 KB are not shown here.',
    ],
    [{ content: '' }, 'This file is empty.'],
  ] as const) {
    await page.unrouteAll();
    await stubFile(page, change);
    await openFile(page, analysis, 'assets/logo.svg', '&line=3');
    await expect(section(page)).toContainText(reason);
    await expect(section(page).getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
      'href',
      `https://github.com/mock/gitg/blob/${analysis.commitSha}/assets/logo.svg`,
    );
  }
});

test('offers another try when the code does not load, and keeps the rest of the panel', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  let fails = true;
  await page.route('**/api/v1/analyses/*/file?**', (route) =>
    fails
      ? route.fulfill({
          status: 502,
          contentType: 'application/problem+json',
          body: JSON.stringify({ title: 'Bad Gateway', detail: 'upstream text', status: 502 }),
        })
      : route.continue(),
  );
  await openFile(page, analysis, 'src/App.tsx');
  await expect(section(page).getByRole('alert')).toHaveText('The code could not be loaded.');
  await expect(page.getByText('upstream text')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Imports 2' }).click();
  await expect(imports(page).getByRole('button')).toHaveCount(2);
  await page.getByRole('tab', { name: 'Code' }).click();
  fails = false;
  await section(page).getByRole('button', { name: 'Try again' }).click();
  await expect(code(page, 'src/App.tsx')).toContainText('export function App()');
});

test('sends the token as a header only, and never puts it in an address', async ({ page }) => {
  const token = 'ghp_bloom_code_secret_value';
  await page.goto('/?bloom=on');
  await page.getByRole('textbox', { name: 'Repository' }).fill('mock/gitg');
  await page.getByText('Branch or private access').click();
  await page.getByRole('textbox', { name: 'GitHub token' }).fill(token);
  await page.getByRole('button', { name: /^(Analyze|Checking…)$/ }).click();
  await expect(title(page)).toHaveText('mock/gitg');
  await page.getByLabel('Find a file or folder').fill('src/App.tsx');
  const read = page.waitForRequest((req) =>
    /^\/api\/v1\/analyses\/[^/]+\/file$/.test(new URL(req.url()).pathname),
  );
  await page.keyboard.press('Enter');
  const sent = await read;
  expect(sent.headers()['x-github-token']).toBe(token);
  expect(sent.url()).not.toContain(token);
  await expect(code(page, 'src/App.tsx')).toContainText('export function App()');
  expect(page.url()).not.toContain(token);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toContain(token);
});

test('fits the screen, with the whole code box beside or below the flower', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await stubFile(page, { content: `${'x'.repeat(900)}\n${manyLines}` });
  await openFile(page, analysis, 'src/App.tsx', '&line=1');
  await expect(linkedLine(page)).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await expect(section(page).getByRole('button', { name: 'Find in file' })).toBeInViewport({
    ratio: 1,
  });
  await expect(
    code(page, 'src/App.tsx').locator('xpath=ancestor::*[contains(@class,"cm-editor")]'),
  ).toBeInViewport({ ratio: 1 });
});
