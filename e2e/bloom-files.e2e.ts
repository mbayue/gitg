import { expect, type Locator, type Page, test } from '@playwright/test';
import type { AnalysisView, StoredGraphBody } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';

/**
 * Bloom's list of every folder and file (Spec #87, ticket #93), with the
 * keyboard alone and tied to the picture. The large tree is a stub.
 */

interface Probe {
  readonly settled: boolean;
  readonly petals: readonly { readonly x: number; readonly y: number; readonly file: number }[];
}

const picture = (page: Page): Locator => page.locator('canvas[data-bloom-place]');
const title = (page: Page): Locator => page.getByRole('heading', { level: 1 });
const findBox = (page: Page): Locator => page.getByLabel('Find a file or folder');
const tree = (page: Page): Locator => page.getByRole('tree', { name: 'Files and folders' });
/** A row by its whole path. */
const row = (page: Page, path: string): Locator => tree(page).locator(`[title="${path}"]`);
const openRow = (page: Page): Locator => tree(page).getByRole('treeitem', { selected: true });
const view = (page: Page, name: string): Locator =>
  page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name });
const param = (page: Page, name: string): string | null =>
  new URL(page.url()).searchParams.get(name);

const probe = (page: Page): Promise<Probe> =>
  picture(page).evaluate((canvas) =>
    (canvas as HTMLCanvasElement & { __gitgBloom: { probe: () => Probe } }).__gitgBloom.probe(),
  );

const FOLDERS = 60;
const FILES = 120;

const pathOf = (index: number): string => {
  const folder = String(Math.floor(index / FILES)).padStart(2, '0');
  return `packages/part-${folder}/file-${String(index % FILES).padStart(3, '0')}.ts`;
};

/** 7,200 files in 60 folders of one parent folder, so a few folders are many rows. */
function largeGraph(analysis: AnalysisView): StoredGraphBody {
  const paths = Array.from({ length: FOLDERS * FILES }, (_, index) => pathOf(index));
  return {
    analysisId: analysis.id,
    sha: analysis.commitSha,
    truncated: false,
    graph: {
      options: {},
      attributes: {},
      nodes: paths.map((path) => ({
        key: `file:${path}`,
        attributes: { kind: 'file', path, label: path.slice(17), fileClass: 'source' },
      })),
      edges: paths.slice(1).map((path, index) => ({
        key: `e${index}`,
        source: `file:${path}`,
        target: `file:${paths[index]}`,
        attributes: { type: 'imports' },
      })),
    },
  };
}

async function openLarge(page: Page, analysis: AnalysisView, query = ''): Promise<void> {
  await page.route(`**/api/v1/analyses/${analysis.id}/graph`, (route) =>
    route.fulfill({ json: largeGraph(analysis) }),
  );
  await page.goto(`/analyses/${analysis.id}?bloom=on&view=files${query}`);
  await expect(tree(page)).toBeVisible();
}

test('works with the keyboard alone, and says where each row stands', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}?bloom=on`);
  await view(page, 'Files').focus();
  await page.keyboard.press('Enter');
  await expect(title(page)).toBeFocused();
  await expect(view(page, 'Files')).toHaveAttribute('aria-current', 'page');

  await page.keyboard.press('/');
  await expect(findBox(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const first = tree(page).getByRole('treeitem').first();
  await expect(first).toBeFocused();
  // The tree is one stop for Tab.
  await expect(tree(page).locator('[tabindex="0"]')).toHaveCount(1);

  await page.keyboard.type('src');
  const src = row(page, 'src');
  await expect(src).toBeFocused();
  await expect(src).toHaveAttribute('aria-level', '1');
  await expect(src).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowRight');
  await expect(src).toHaveAttribute('aria-expanded', 'true');
  await expect(src).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const inside = tree(page).locator(':focus');
  await expect(inside).toHaveAttribute('aria-level', '2');
  await expect(inside).toHaveAttribute('aria-posinset', '1');
  await page.keyboard.press('End');
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();

  await src.focus();
  await page.keyboard.type('lib');
  await expect(row(page, 'src/lib')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type('api.ts');
  const api = row(page, 'src/lib/api.ts');
  await expect(api).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(openRow(page)).toHaveAttribute('title', 'src/lib/api.ts');
  await expect(api).toBeFocused();
  expect(param(page, 'node')).toBe('file:src/lib/api.ts');
  await expect(picture(page)).toHaveAccessibleName(/^src\/lib\/api\.ts as a petal/);

  await page.keyboard.press('ArrowLeft');
  await expect(row(page, 'src/lib')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(row(page, 'src/lib')).toHaveAttribute('aria-expanded', 'false');
  await expect(row(page, 'src/lib')).toContainText('open file inside');

  await page.keyboard.press('ArrowRight');
  await api.focus();
  await page.keyboard.press('Enter');
  await expect(title(page)).toContainText('api.ts');
  await expect(page.getByRole('tab', { name: 'Code' })).toBeVisible();
});

test('opens the same petal as the list, and the other way round', async ({
  page,
  request,
  isMobile,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}?bloom=on&view=files`);
  await expect(openRow(page)).toHaveCount(0);
  await expect.poll(async () => (await probe(page)).settled).toBe(true);
  const { petals } = await probe(page);
  // A petal in the middle of the picture, clear of the header and the edges.
  const petal = petals.at(0);
  if (petal === undefined) throw new Error('expected a petal');
  if (isMobile) await page.touchscreen.tap(petal.x, petal.y);
  else await page.mouse.click(petal.x, petal.y);
  await expect(openRow(page)).toBeInViewport();
  const path = await openRow(page).getAttribute('title');
  expect(param(page, 'node')).toBe(`file:${path}`);
  expect(param(page, 'view')).toBe('files');

  await page.reload();
  await expect(openRow(page)).toHaveAttribute('title', path ?? '');
  await expect(openRow(page)).toBeInViewport();

  const ties = (await openRow(page).locator('.files-ties').textContent()) ?? '';
  expect(ties).toMatch(/^import(ed by|s) \d+$/);
  await page.getByRole('button', { name: 'Read the code' }).click();
  // The list says the same as the tabs of the file.
  await expect(page.getByRole('tab', { name: new RegExp(`^${ties}$`, 'i') })).toBeVisible();
  await expect(page.getByText(/complexity/)).toBeVisible();
  expect(param(page, 'node')).toBe(`file:${path}`);
  await view(page, 'Files').click();
  await expect(openRow(page)).toHaveAttribute('title', path ?? '');
  await page.getByRole('button', { name: 'Close file' }).click();
  await expect(openRow(page)).toHaveCount(0);
  await expect(title(page)).toBeFocused();
  expect(param(page, 'node')).toBeNull();
});

test('filters the list, and keeps the filter while files are opened', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}?bloom=on&view=files`);
  await findBox(page).fill('src/lib');
  await expect(page.getByText(/^\d+ files? match(es)?$/)).toBeVisible();
  const files = tree(page).locator('[aria-selected]');
  await expect(tree(page).locator('[aria-expanded]')).toHaveCount(0);
  const matches = await files.count();
  expect(matches).toBeGreaterThan(1);
  await files.last().click();
  await expect(openRow(page)).toHaveCount(1);
  await expect(files).toHaveCount(matches);
  await expect(findBox(page)).toHaveValue('src/lib');

  await findBox(page).fill('nothing-like-this');
  await expect(page.getByText('No file or folder matches.')).toBeVisible();
  await expect(tree(page)).toBeHidden();
  await findBox(page).press('ArrowDown');
  await expect(findBox(page)).toBeFocused();
  await findBox(page).press('Escape');
  await expect(findBox(page)).toHaveValue('');
  await expect(openRow(page)).toBeInViewport();
});

test('keeps open folders after a look at another view', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}?bloom=on&view=files`);
  await row(page, 'src').click();
  await expect(row(page, 'src/lib')).toBeVisible();
  await view(page, 'Summary').click();
  await expect(tree(page)).toHaveCount(0);
  await view(page, 'Files').click();
  await expect(row(page, 'src/lib')).toBeVisible();
});

test('draws only the rows in sight of a large repository, and stays quick', async ({
  page,
  request,
}) => {
  await openLarge(page, await analyzeMockRepository(request));
  await expect(page.getByText('7,200 files in 61 folders')).toBeVisible();
  await page.getByRole('button', { name: 'Open all folders' }).click();
  const rows = tree(page).getByRole('treeitem');
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'true');
  expect(await rows.count()).toBeLessThan(80);

  // How long one step of the wheel keeps the page busy, all the way down.
  const percentile75 = await tree(page).evaluate(async (box) => {
    const times: number[] = [];
    for (let step = 1; step <= 40; step += 1) {
      const start = performance.now();
      box.scrollTop = (box.scrollHeight * step) / 40;
      box.dispatchEvent(new Event('scroll'));
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b)[30] ?? Number.POSITIVE_INFINITY;
  });
  expect(percentile75).toBeLessThan(100);
  await expect(row(page, 'packages/part-59/file-119.ts')).toBeInViewport();
  expect(await rows.count()).toBeLessThan(80);

  // The row with the focus stays, however far the list moves.
  await rows.last().focus();
  await page.keyboard.press('Home');
  await expect(row(page, 'packages')).toBeFocused();
  await tree(page).evaluate((box) => {
    box.scrollTop = box.scrollHeight / 2;
  });
  await page.waitForTimeout(100);
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'packages/part-00')).toBeFocused();
  await expect(row(page, 'packages/part-00')).toBeInViewport();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(openRow(page)).toBeFocused();
  await page.keyboard.press('End');
  await expect(row(page, 'packages/part-59/file-119.ts')).toBeFocused();
  await expect(row(page, 'packages/part-59/file-119.ts')).toBeInViewport({ ratio: 1 });
});

test('the flower of an open file fills a phone’s picture, and its petals can be tapped', async ({
  page,
  request,
  isMobile,
}) => {
  test.skip(!isMobile, 'On a wide screen the flower keeps its size');
  const analysis = await analyzeMockRepository(request);
  await openLarge(page, analysis, '&node=file:packages/part-30/file-060.ts');
  const stage = {
    top: await page
      .locator('.bloom-head')
      .evaluate((element) => element.getBoundingClientRect().bottom),
    bottom: await page
      .locator('.bloom-panel')
      .evaluate((element) => element.getBoundingClientRect().top),
    width: await page.evaluate(() => innerWidth),
  };
  expect(stage.bottom).toBeGreaterThan(stage.top);
  // Files without a tie to this one are folded in, and the flower grows to make up for it.
  const spread = async (): Promise<number> => {
    const ys = (await probe(page)).petals.map(({ y }) => y);
    return (Math.max(...ys) - Math.min(...ys)) / (stage.bottom - stage.top);
  };
  await expect.poll(spread).toBeGreaterThan(0.5);
  await page.waitForTimeout(1500);
  const { petals } = await probe(page);
  for (const { x, y } of petals) {
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(stage.width);
    expect(y).toBeGreaterThan(stage.top);
    expect(y).toBeLessThan(stage.bottom);
  }
  const highest = petals.reduce((best, petal) => (petal.y < best.y ? petal : best));
  await page.touchscreen.tap(highest.x, highest.y);
  await expect(openRow(page)).toHaveAttribute('title', pathOf(highest.file));
});

test('the focus stays in the list when a file is closed, or Back opens another', async ({
  page,
  request,
}) => {
  // A folder with a flower of its own, and a file too far down it to be drawn together with its row.
  await openLarge(
    page,
    await analyzeMockRepository(request),
    '&node=file:packages/part-03/file-100.ts',
  );
  await row(page, 'packages/part-03/file-100.ts').focus();
  await page.keyboard.press('Escape');
  await expect(openRow(page)).toHaveCount(0);
  await expect(row(page, 'packages/part-03')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'packages/part-03/file-000.ts')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(openRow(page)).toHaveAttribute('title', 'packages/part-03/file-000.ts');

  await page.goBack();
  await page.goBack();
  await expect(openRow(page)).toHaveAttribute('title', 'packages/part-03/file-100.ts');
  await expect(openRow(page)).toBeFocused();
});

test('a shared link opens the list at its file, and fits the screen', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await openLarge(page, analysis, '&node=file:packages/part-30/file-060.ts&colorBy=type');
  await expect(openRow(page)).toHaveAttribute('title', 'packages/part-30/file-060.ts');
  await expect(openRow(page)).toBeInViewport();
  await expect(openRow(page)).toHaveAttribute('aria-posinset', '61');
  await expect(openRow(page)).toHaveAttribute('aria-setsize', '120');
  const sizes = await page.evaluate(() => {
    const boxOf = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Missing ${selector}`);
      return element.getBoundingClientRect();
    };
    return {
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      night: innerWidth - boxOf('.bloom-head > :last-child').right,
      below: innerHeight - boxOf('.files-tree').bottom,
      high: boxOf('.files-tree').height,
    };
  });
  expect(sizes.wide).toBe(0);
  expect(sizes.night).toBeGreaterThanOrEqual(0);
  expect(sizes.below).toBeGreaterThanOrEqual(0);
  expect(sizes.high).toBeGreaterThan(240);
});

test('today’s site shows its graph for a link to the list', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}?view=files`);
  await expect(page.locator('[data-graph-nodes]')).toBeVisible();
});
