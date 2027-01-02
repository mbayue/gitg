import { expect, type Locator, type Page, test } from '@playwright/test';
import type { AnalysisView, StoredGraphBody } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';

/**
 * What each flower is, and what the colours of its petals mean (Spec #87,
 * ticket #92), in a stubbed monorepo of two packages.
 */

interface Probe {
  readonly settled: boolean;
  readonly flowers: readonly { readonly x: number; readonly y: number }[];
}

const picture = (page: Page): Locator => page.locator('canvas[data-bloom-place]');
const title = (page: Page): Locator => page.getByRole('heading', { level: 1 });
const planting = (page: Page): Locator => page.getByRole('combobox', { name: 'Each flower is' });
const colours = (page: Page): Locator => page.getByRole('combobox', { name: 'Petal colours' });
async function choose(menu: Locator, option: string): Promise<void> {
  await menu.click();
  await menu.page().getByRole('option', { name: option, exact: true }).click();
}
const legend = (page: Page, name: string): Locator => page.getByRole('region', { name });
const flowerRow = (page: Page, name: RegExp): Locator =>
  page.getByRole('region', { name: 'Flowers' }).getByRole('button', { name });
const view = (page: Page, name: string): Locator =>
  page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name });
const param = (page: Page, name: string): string | null =>
  new URL(page.url()).searchParams.get(name);
const markColor = (mark: Locator): Promise<string> =>
  mark.locator('.bloom-petal').evaluate((element) => getComputedStyle(element).backgroundColor);

const probe = (page: Page): Promise<Probe> =>
  picture(page).evaluate((canvas) =>
    (canvas as HTMLCanvasElement & { __gitgBloom: { probe: () => Probe } }).__gitgBloom.probe(),
  );

const SIZE = 30;

/** In each package every file imports the one before it, and every third file is a test. */
function monorepo(analysis: AnalysisView): StoredGraphBody {
  const packages = ['packages/app', 'packages/core'];
  const pathOf = (folder: string, index: number): string =>
    `${folder}/${index % 3 === 2 ? `part-${index}.test.ts` : `part-${index}.ts`}`;
  const files = packages.flatMap((folder, community) =>
    Array.from({ length: SIZE }, (_, index) => {
      const path = pathOf(folder, index);
      return {
        key: `file:${path}`,
        attributes: {
          kind: 'file' as const,
          path,
          label: path.split('/').at(-1) ?? path,
          fileClass: index % 3 === 2 ? 'test' : 'source',
          // Half of each package is in each `Community`.
          community: (community + (index < SIZE / 2 ? 0 : 1)) % 2,
          metrics: {
            path,
            loc: 20 + index * 9,
            importCount: 1,
            exportCount: 1,
            complexityScore: index === 0 ? 0.42 : 0.01,
          },
        },
      };
    }),
  );
  const readme = {
    key: 'file:README.md',
    attributes: { kind: 'file' as const, path: 'README.md', label: 'README.md', fileClass: 'doc' },
  };
  return {
    analysisId: analysis.id,
    sha: analysis.commitSha,
    truncated: false,
    graph: {
      options: {},
      attributes: {},
      nodes: [
        ...packages.map((path) => ({
          key: `package:${path}`,
          attributes: { kind: 'package' as const, path, label: `@mock/${path.split('/')[1]}` },
        })),
        ...files,
        readme,
      ],
      edges: packages.flatMap((folder) =>
        Array.from({ length: SIZE - 1 }, (_, index) => ({
          key: `${folder}:${index}`,
          source: `file:${pathOf(folder, index + 1)}`,
          target: `file:${pathOf(folder, index)}`,
          attributes: { type: 'imports' as const },
        })),
      ),
    },
  };
}

async function open(page: Page, analysis: AnalysisView, query = ''): Promise<void> {
  await page.route(`**/api/v1/analyses/${analysis.id}/graph`, (route) =>
    route.fulfill({ json: monorepo(analysis) }),
  );
  await page.goto(`/analyses/${analysis.id}?${query}`);
  await expect(picture(page)).toBeVisible();
}

test('plants by package or community, and the address keeps it', async ({ page, request }) => {
  await open(page, await analyzeMockRepository(request));
  // Small enough for one flower until a person wants a garden.
  await expect(planting(page)).toHaveText('The repository');
  await expect(page.getByRole('region', { name: 'Files' })).toBeVisible();

  await planting(page).focus();
  await choose(planting(page), 'A package');
  await expect(page.getByText('Each flower is a package.')).toBeVisible();
  await expect(flowerRow(page, /@mock\/app 30 files/)).toBeVisible();
  await expect(flowerRow(page, /@mock\/core 30 files/)).toBeVisible();
  await expect(flowerRow(page, /Outside any package 1 file/)).toBeVisible();
  expect(param(page, 'plant')).toBe('package');
  await expect.poll(async () => (await probe(page)).flowers.length).toBe(3);
  await expect(planting(page)).toBeFocused();

  await flowerRow(page, /@mock\/app/).click();
  await expect(title(page)).toHaveText('@mock/app');
  await page.reload();
  await expect(title(page)).toHaveText('@mock/app');
  await page.getByRole('button', { name: 'Back to the garden' }).click();

  await choose(planting(page), 'A community');
  await expect(page.getByText(/^61 files.*Each flower is a community/)).toBeVisible();
  await expect(flowerRow(page, /^Around .* 30 files/)).toHaveCount(2);
  expect(param(page, 'plant')).toBe('community');

  await page.goBack();
  await expect(planting(page)).toHaveText('A package');
  await choose(planting(page), 'The repository');
  await expect(page.getByRole('region', { name: 'Files' })).toBeVisible();
  expect(param(page, 'plant')).toBeNull();
});

test('a menu works with the keyboard, and closes without doing anything else', async ({
  page,
  request,
}) => {
  await open(page, await analyzeMockRepository(request), '&plant=package');
  await flowerRow(page, /@mock\/app/).click();
  await expect(title(page)).toHaveText('@mock/app');
  const options = page.getByRole('listbox', { name: 'Petal colours' });
  await colours(page).focus();
  await page.keyboard.press('Enter');
  const byFlower = options.getByRole('option', { name: 'By flower' });
  await expect(byFlower).toHaveAttribute('aria-selected', 'true');
  // The list takes focus a moment after it shows, and keys before that miss it.
  await expect(byFlower).toBeFocused();
  // Escape is for the menu first. The flower stays open.
  await page.keyboard.press('Escape');
  await expect(options).toBeHidden();
  await expect(title(page)).toHaveText('@mock/app');
  await expect(colours(page)).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(byFlower).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(options.getByRole('option', { name: 'By file type' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(colours(page)).toHaveText('By file type');
  await expect(colours(page)).toBeFocused();
  expect(param(page, 'colorBy')).toBe('type');
});

test('colours by type or complexity, says what the colours mean, and says both in words', async ({
  page,
  request,
}) => {
  await open(page, await analyzeMockRepository(request));
  await expect(legend(page, 'File type')).toHaveCount(0);

  await choose(colours(page), 'By file type');
  const types = legend(page, 'File type').getByRole('listitem');
  await expect(types).toHaveText([/^Source/, /^Test/, /^Doc/]);
  await page.goto(page.url().replace('colorBy=type', 'colorBy=type&plant=package'));
  await flowerRow(page, /@mock\/core/).click();
  // No document is in sight there, not even next door.
  await expect(types).toHaveText([/^Source/, /^Test/]);
  await page.getByRole('button', { name: 'Back to the garden' }).click();
  expect(param(page, 'colorBy')).toBe('type');
  const testColor = await markColor(types.nth(1));
  expect(await markColor(types.nth(0))).not.toBe(testColor);

  await page.getByLabel('Find a file or folder').fill('app/part-2.test');
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText('app/part-2.test.ts');
  await expect(page.getByText('38 lines, test, complexity 1 of 100')).toBeVisible();
  expect(await markColor(title(page))).toBe(testColor);
  await expect(types).toHaveCount(3);

  await page.reload();
  await expect(title(page)).toHaveText('app/part-2.test.ts');
  await expect(types).toHaveCount(3);
  await page.keyboard.press('Escape');

  await choose(colours(page), 'By complexity');
  const steps = legend(page, 'Complexity, out of 100').getByRole('listitem');
  await expect(steps).toHaveText(['0 to 2', '35 or more']);
  await page.getByRole('button', { name: 'Back to the garden' }).click();
  await expect(steps).toHaveText(['0 to 2', '35 or more', 'Not measured']);
  await page.getByLabel('Find a file or folder').fill('README');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Doc, complexity not measured')).toBeVisible();
  await page.keyboard.press('Escape');

  await choose(colours(page), 'By flower');
  await expect(steps).toHaveCount(0);
  expect(param(page, 'colorBy')).toBeNull();
});

test('keeps planting and colours in every view, and in a shared link', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await open(page, analysis, '&plant=community&colorBy=complexity');
  await expect(planting(page)).toHaveText('A community');
  await expect(colours(page)).toHaveText('By complexity');
  const steps = legend(page, 'Complexity, out of 100');
  for (const name of ['Summary', 'Ask', 'Garden']) {
    await view(page, name).click();
    await expect(view(page, name)).toHaveAttribute('aria-current', 'page');
    await expect(steps).toBeVisible();
    expect(param(page, 'plant')).toBe('community');
    expect(param(page, 'colorBy')).toBe('complexity');
  }
  await expect(planting(page)).toHaveText('A community');
});

test('opens the colours of a link shared before Bloom', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await open(page, analysis, '&colorBy=complexity&sizeBy=complexity');
  await expect(colours(page)).toHaveText('By complexity');
  await open(page, analysis, '&colorBy=community&plant=nonsense');
  await expect(colours(page)).toHaveText('By flower');
  await expect(planting(page)).toHaveText('The repository');
});

test('leaves room for the legend on every screen', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  for (const query of ['', '&view=summary', '&node=file:README.md']) {
    await open(page, analysis, `&plant=package&colorBy=type${query}`);
    await expect.poll(async () => (await probe(page)).settled).toBe(true);
    const boxOf = async (selector: string) => {
      const box = await page.locator(selector).boundingBox();
      if (box === null) throw new Error(`${selector} is not on the page`);
      return { ...box, right: box.x + box.width, bottom: box.y + box.height };
    };
    const [area, words, panel] = await Promise.all(
      ['.bloom-area', '.bloom-legend', '.bloom-panel'].map(boxOf),
    );
    if (!area || !words || !panel) throw new Error('expected three boxes');
    expect(area.bottom).toBeLessThanOrEqual(words.y + 1);
    expect(words.y >= panel.bottom || words.bottom <= panel.y + 1 || words.x >= panel.right).toBe(
      true,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    // The menus stand between the flowers and the legend, and only in the garden.
    if (query === '') {
      for (const menu of [planting(page), colours(page)]) {
        const box = await menu.boundingBox();
        if (box === null) throw new Error('a menu is not on the page');
        expect(box.y).toBeGreaterThanOrEqual(area.bottom - 1);
        expect(box.y + box.height).toBeLessThanOrEqual(words.y + 1);
      }
    } else await expect(colours(page)).toHaveCount(0);
  }
});

const lights = (page: Page): Locator => page.getByRole('group', { name: 'Light up' });
const lit = (page: Page, sentence: string): Locator =>
  page.getByRole('status').filter({ hasText: sentence });

test('lights up one file type, and the address keeps it', async ({ page, request }) => {
  await open(page, await analyzeMockRepository(request), '&plant=package');
  await expect(lights(page)).toHaveCount(0);

  await choose(colours(page), 'By file type');
  const all = lights(page).getByRole('button', { name: 'All types' });
  const tests = lights(page).getByRole('button', { name: 'Test' });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  // Only the types that this repository has.
  await expect(lights(page).getByRole('button')).toHaveText(['All types', 'Source', 'Test', 'Doc']);

  await tests.click();
  await expect(tests).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await expect(lit(page, '20 files lit up, in 2 flowers.')).toBeVisible();
  await expect(flowerRow(page, /@mock\/app 10 files/)).toBeVisible();
  await expect(flowerRow(page, /Outside any package/)).toHaveCount(0);
  expect(param(page, 'classes')).toBe('test');

  // It stays on inside a flower and after a reload.
  await flowerRow(page, /@mock\/app/).click();
  await expect(lit(page, '10 files lit up.')).toBeVisible();
  const rows = page.getByRole('region', { name: 'Files' }).getByRole('button');
  await expect(rows.first()).toHaveAccessibleName(/\.test\.ts/);
  await page.reload();
  await expect(lit(page, '10 files lit up.')).toBeVisible();

  await lights(page).getByRole('button', { name: 'Doc' }).click();
  await expect(lit(page, 'No files of this type here.')).toBeVisible();

  await all.click();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('No files of this type here.')).toHaveCount(0);
  expect(param(page, 'classes')).toBeNull();

  // Complexity colours can light up one type too; the colours of flowers let go of it.
  await tests.click();
  await expect(lit(page, '10 files lit up.')).toBeVisible();
  await choose(colours(page), 'By complexity');
  await expect(legend(page, 'Complexity, out of 100')).toBeVisible();
  await expect(tests).toHaveAttribute('aria-pressed', 'true');
  await expect(lit(page, '10 files lit up.')).toBeVisible();
  await all.click();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(colours(page)).toHaveText('By complexity');
  await tests.click();
  await expect(tests).toHaveAttribute('aria-pressed', 'true');
  await choose(colours(page), 'By flower');
  await expect(lights(page)).toHaveCount(0);
  expect(param(page, 'classes')).toBeNull();
});

test('a link from before Bloom still lights up its file types', async ({ page, request }) => {
  await open(page, await analyzeMockRepository(request), '&classes=test,doc');
  await expect(colours(page)).toHaveText('By file type');
  await expect(lit(page, '21 files lit up.')).toBeVisible();
  for (const name of ['Test', 'Doc']) {
    await expect(lights(page).getByRole('button', { name })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  await page.goto(`${new URL(page.url()).pathname}?classes=test&colorBy=complexity`);
  await expect(colours(page)).toHaveText('By complexity');
  await expect(lit(page, '20 files lit up.')).toBeVisible();
  await page.goto(`${new URL(page.url()).pathname}?classes=nonsense`);
  await expect(picture(page)).toBeVisible();
  await expect(colours(page)).toHaveText('By flower');
});

test('a link to a type that is not here can be cleared, also with only one type', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  const body = monorepo(analysis);
  const nodes = body.graph.nodes.map((node) =>
    node.attributes.kind === 'file'
      ? { ...node, attributes: { ...node.attributes, fileClass: 'source' } }
      : node,
  );
  await page.route(`**/api/v1/analyses/${analysis.id}/graph`, (route) =>
    route.fulfill({ json: { ...body, graph: { ...body.graph, nodes } } }),
  );
  await page.goto(`/analyses/${analysis.id}?classes=test`);
  await expect(lit(page, 'No files of this type here.')).toBeVisible();
  await expect(lights(page).getByRole('button')).toHaveText(['All types', 'Source']);

  const all = lights(page).getByRole('button', { name: 'All types' });
  await all.click();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toBeFocused();
  await expect(page.getByText('No files of this type here.')).toHaveCount(0);
  expect(param(page, 'classes')).toBeNull();
});
