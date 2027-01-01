import { expect, type Locator, type Page, test } from '@playwright/test';
import type { AnalysisFile } from '@/api/contracts';
import { analyzeMockRepository, picture, title } from './helpers';

/** Reading what is different in a file between two commits (ticket #111). */

const MAIN = 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678';
const FIRST = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';
const COMPARED = `/mock/gitg/commit/${MAIN}/graph?compare=${FIRST}`;
const EDITED = `${COMPARED}&node=src/App.tsx`;
const REMOVED = `${COMPARED}&node=src/lib/legacy.ts`;

const panel = (page: Page): Locator => page.locator('.bloom-panel');
/** What is said above the code. */
const about = (page: Page): Locator => page.locator('.code-changes');
const code = (page: Page): Locator => page.getByRole('textbox', { name: /^Code of / });
const newLines = (page: Page): Locator => page.locator('.cm-line.code-new');
const oldLines = (page: Page): Locator => page.locator('.code-old del');

/** Changes what a request for a file answers: the one that is open, or the one before. */
async function stubFile(
  page: Page,
  which: 'open' | 'before',
  change: Partial<AnalysisFile['file']>,
): Promise<void> {
  const url =
    which === 'open' ? '**/api/v1/analyses/*/file?*' : '**/api/v1/repositories/*/*/files?*';
  await page.route(url, async (route) => {
    const body = await (await route.fetch()).json();
    Object.assign(body.data.file, change);
    await route.fulfill({ json: body });
  });
}

test('an edited file has its new lines marked, and its old lines above them', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  await page.goto(COMPARED);
  await page
    .getByRole('region', { name: 'Edited 1', exact: true })
    .getByRole('button', { name: /App\.tsx/ })
    .click();
  await expect(panel(page)).toContainText('Edited since commit 0a1b2c3');
  await expect(about(page)).toContainText('4 lines added, 1 removed');
  await expect(about(page).getByRole('status')).toHaveText(/1 of 2$/);
  await expect(newLines(page)).toHaveCount(4);
  await expect(oldLines(page)).toHaveText('  return <p>gitg</p>;');
  // Not only a colour: a sign for the eye, and words for a screen reader.
  await expect(page.locator('.code-signs .cm-gutterElement.code-new').first()).toHaveText('+');
  await expect(page.locator('.code-signs .cm-gutterElement.code-old')).toHaveText('\u2212');
  await expect(code(page)).toContainText('1 old line:');
  await expect(code(page)).toContainText(/\d new lines?:/);

  await about(page).getByRole('button', { name: 'Next change' }).click();
  await expect(about(page).getByRole('status')).toHaveText(/2 of 2$/);
});

test('a link to a line opens that line of the file as it is now', async ({ page, request }) => {
  await analyzeMockRepository(request);
  // The old lines above it are not counted.
  await page.goto(`${EDITED}&line=5`);
  await expect(page.locator('.cm-line.code-linked')).toContainText('return <Button label="Load"');
  await expect(page.getByLabel('Line', { exact: true })).toHaveValue('5');
  await expect(oldLines(page)).toHaveCount(1);
  await expect(about(page)).toContainText('2 changes');
});

test('a removed file opens as it last was, with lines to link to', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.goto(COMPARED);
  await page
    .getByRole('region', { name: 'Removed 1', exact: true })
    .getByRole('button', { name: 'src/lib/legacy.ts' })
    .click();
  await expect(title(page)).toHaveText('legacy.ts');
  await expect(title(page)).toBeFocused();
  await expect(panel(page)).toContainText(
    'Removed since commit 0a1b2c3, and shown as it was there',
  );
  await expect(code(page)).toContainText('export const legacy = true;');
  await expect(page.getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
    'href',
    `https://github.com/mock/gitg/blob/${FIRST}/src/lib/legacy.ts`,
  );

  await page.goto(`${REMOVED}&line=1`);
  await expect(page.locator('.cm-line.code-linked')).toHaveText('export const legacy = true;');
  await title(page).click();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toContainText('4 files changed');
  expect(new URL(page.url()).searchParams.has('node')).toBe(false);
});

for (const [name, which, change, words] of [
  ['binary now', 'open', { content: null, omittedReason: 'binary' }, 'This is a binary file'],
  ['too large now', 'open', { content: null, omittedReason: 'too_large' }, 'Files over 500'],
  ['binary before', 'before', { content: null, omittedReason: 'binary' }, 'it was a binary file'],
  ['too large before', 'before', { content: null, omittedReason: 'too_large' }, 'it was over 500'],
] as const) {
  test(`an edited file that was ${name} says why no line is marked`, async ({ page, request }) => {
    await analyzeMockRepository(request);
    await stubFile(page, which, change);
    await page.goto(EDITED);
    await expect(panel(page)).toContainText(words);
    await expect(panel(page)).toContainText(
      which === 'open'
        ? 'It changed since commit 0a1b2c3, but it'
        : 'its changed lines are not marked',
    );
    await expect(newLines(page)).toHaveCount(0);
    await expect(code(page)).toHaveCount(which === 'open' ? 0 : 1);
  });
}

test('the code is there without marks when the old lines cannot be loaded', async ({
  page,
  request,
}) => {
  await analyzeMockRepository(request);
  let isDown = true;
  await page.route('**/api/v1/repositories/*/*/files?*', (route) =>
    isDown ? route.abort() : route.continue(),
  );
  await page.goto(EDITED);
  await expect(about(page)).toContainText('The old lines could not be loaded.');
  await expect(code(page)).toContainText('export function App()');
  await expect(newLines(page)).toHaveCount(0);
  isDown = false;
  await about(page).getByRole('button', { name: 'Try again' }).click();
  await expect(newLines(page)).toHaveCount(4);
});

test('the blast radius can start from everything that changed', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.goto(COMPARED);
  await page.getByRole('button', { name: /^Blast radius: \d+ other files?$/ }).click();
  const reach = page.getByRole('region', { name: 'Blast radius' });
  await expect(reach).toContainText(/What changed in 3 files can reach \d+ other files?/);
  await expect(picture(page)).toHaveAccessibleName(
    /^The blast radius of everything that changed: /,
  );
  const address = new URL(page.url()).searchParams;
  expect([address.get('scope'), address.has('node')]).toEqual(['impact', false]);

  await page.reload();
  await expect(reach).toContainText('What changed in 3 files');
  await reach
    .getByRole('button', { name: /^Route to / })
    .first()
    .click();
  await expect(reach.getByRole('list', { name: 'Route' })).toContainText('the change starts here');
  await reach.getByRole('button', { name: 'Back to the blast radius' }).click();
  await reach.getByRole('button', { name: 'Back to the changes' }).click();
  await expect(panel(page)).toContainText('4 files changed');
});
