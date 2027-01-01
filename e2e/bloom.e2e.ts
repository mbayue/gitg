import { expect, type Locator, type Page, test } from '@playwright/test';
import type { AnalysisView, StoredGraphBody } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';

/**
 * Bloom behind its hidden setting (Spec #87, tickets #88 to #90): one flower
 * from the real `mock/gitg` graph, and a garden from a stubbed large one.
 */

interface Probe {
  readonly settled: boolean;
  readonly frames: number;
  readonly frameTimes: readonly number[];
  readonly flowers: readonly { readonly x: number; readonly y: number }[];
  readonly petals: readonly { readonly x: number; readonly y: number; readonly file: number }[];
}

const picture = (page: Page): Locator => page.locator('canvas[data-bloom-place]');
const title = (page: Page): Locator => page.getByRole('heading', { level: 1 });
const findBox = (page: Page): Locator => page.getByLabel('Find a file or folder');

const probe = (page: Page): Promise<Probe> =>
  picture(page).evaluate((canvas) =>
    (canvas as HTMLCanvasElement & { __gitgBloom: { probe: () => Probe } }).__gitgBloom.probe(),
  );

async function settled(page: Page): Promise<Probe> {
  await expect.poll(async () => (await probe(page)).settled).toBe(true);
  return probe(page);
}

/** Share of the canvas that something was drawn on. */
const drawnShare = (page: Page): Promise<number> =>
  picture(page).evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
    if (pixels === undefined) return 0;
    let drawn = 0;
    for (let at = 3; at < pixels.length; at += 4) if ((pixels[at] ?? 0) > 0) drawn += 1;
    return drawn / (pixels.length / 4);
  });

/** Three folders whose files import each other in a row, and one import between two folders. */
function largeGraph(analysis: AnalysisView): StoredGraphBody {
  const nodes: StoredGraphBody['graph']['nodes'] = [];
  const edges: StoredGraphBody['graph']['edges'] = [];
  const link = (from: string, to: string): void => {
    edges.push({
      key: `e${edges.length}`,
      source: `file:${from}`,
      target: `file:${to}`,
      attributes: { type: 'imports' },
    });
  };
  for (const [folder, size] of [
    ['client', 300],
    ['server', 200],
    ['shared', 100],
  ] as const) {
    nodes.push({
      key: `folder:${folder}`,
      attributes: { kind: 'folder', path: folder, label: folder },
    });
    for (let index = 0; index < size; index += 1) {
      const path = `${folder}/part-${index}.ts`;
      nodes.push({
        key: `file:${path}`,
        attributes: {
          kind: 'file',
          path,
          label: `part-${index}.ts`,
          fileClass: 'source',
          metrics: {
            path,
            loc: 20 + ((index * 53) % 700),
            importCount: 1,
            exportCount: 1,
            complexityScore: 0.2,
          },
        },
      });
      if (index > 0) link(path, `${folder}/part-${index - 1}.ts`);
    }
  }
  link('client/part-0.ts', 'shared/part-0.ts');
  return {
    analysisId: analysis.id,
    sha: analysis.commitSha,
    truncated: false,
    graph: { options: {}, attributes: {}, nodes, edges },
  };
}

async function openGarden(page: Page, analysis: AnalysisView, query = ''): Promise<void> {
  await page.route(`**/api/v1/analyses/${analysis.id}/graph`, (route) =>
    route.fulfill({ json: largeGraph(analysis) }),
  );
  await page.goto(`/analyses/${analysis.id}?${query}`);
  await expect(picture(page)).toBeVisible();
}

const nodeParam = (page: Page): string | null => new URL(page.url()).searchParams.get('node');

test.describe('the design before Bloom', () => {
  test('is gone for everyone, who download nothing of it', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    const requested: string[] = [];
    page.on('request', (sent) => requested.push(new URL(sent.url()).pathname));
    await page.goto('/');
    await expect(title(page)).toHaveText(/in bloom/);
    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expect(picture(page)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText('today’s site');
    expect(requested.filter((path) => /graph-workspace|\/inter-/.test(path))).toEqual([]);
  });

  test('is still behind the address, for this browser only, until its code goes', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    const requested: string[] = [];
    page.on('request', (sent) => requested.push(new URL(sent.url()).pathname));
    await page.goto(`/analyses/${analysis.id}?bloom=off`);
    await expect(page.getByText('Files indexed')).toBeVisible();
    expect(requested.filter((path) => /\/screens-|bloom-workspace/.test(path))).toEqual([]);
    await expect(picture(page)).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has('bloom')).toBe(false);
    await page.goto('/');
    await expect(title(page)).not.toHaveText(/in bloom/);

    // It has no file list, so it shows its graph for a link to one.
    await page.goto(`/analyses/${analysis.id}?view=files`);
    await expect(page.locator('[data-graph-nodes]')).toBeVisible();

    await page.goto(`/analyses/${analysis.id}?bloom=on`);
    await expect(picture(page)).toBeVisible();
    // The checks for what is not downloaded look for these names, so the names must be real.
    for (const name of ['graph-workspace-', 'screens-', 'bloom-workspace-']) {
      expect(requested.some((path) => path.startsWith(`/assets/${name}`))).toBe(true);
    }
    await page.goto('/');
    await expect(title(page)).toHaveText(/in bloom/);
  });
});

test.describe('one flower', () => {
  test('opens every file from the list, with its imports, and keeps it in the address', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    await page.goto(`/analyses/${analysis.id}`);
    await expect(title(page)).toHaveText('mock/gitg');
    await expect(picture(page)).toHaveAttribute('data-bloom-flowers', '1');

    const files = page.getByRole('region', { name: 'Files' });
    await files.getByRole('button', { name: /^List all/ }).click();
    const total = analysis.counts?.files ?? 0;
    expect(total).toBeGreaterThan(5);
    await expect(files.getByRole('listitem')).toHaveCount(total);

    await files.getByRole('button', { name: /^App\.tsx/ }).click();
    await expect(title(page)).toHaveText('App.tsx');
    await expect(title(page)).toBeFocused();
    expect(nodeParam(page)).toBe('file:src/App.tsx');
    await page.getByRole('tab', { name: /^Imports \d+$/ }).click();
    const imports = page.getByRole('tabpanel', { name: /^Imports \d+$/ });
    await expect(imports.getByRole('button', { name: /^Button\.tsx/ })).toBeVisible();

    await page.reload();
    await expect(title(page)).toHaveText('App.tsx');
    await page.keyboard.press('Escape');
    await expect(title(page)).toHaveText('mock/gitg');
    expect(nodeParam(page)).toBeNull();
  });

  test('opens the file of the petal that is clicked', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    await page.goto(`/analyses/${analysis.id}`);
    await expect(picture(page)).toBeVisible();
    const { petals } = await settled(page);
    expect(petals.length).toBeGreaterThan(2);
    const petal = petals[1];
    if (petal === undefined) throw new Error('the flower has no second petal');
    await picture(page).click({ position: { x: petal.x, y: petal.y } });
    await expect(page.getByRole('button', { name: 'Back to the whole flower' })).toBeVisible();
    // File ids follow the sorted paths of the snapshot.
    const graph = (await (
      await request.get(`/api/v1/analyses/${analysis.id}/graph`)
    ).json()) as StoredGraphBody;
    const paths = graph.graph.nodes
      .filter((node) => node.attributes.kind === 'file')
      .map((node) => node.attributes.path)
      .sort();
    expect(nodeParam(page)).toBe(`file:${paths[petal.file]}`);
  });

  test('opens the same file and blast radius from a link shared before Bloom', async ({
    page,
    request,
  }) => {
    await analyzeMockRepository(request);
    await page.goto('/');
    await page.goto('/mock/gitg/graph?node=src/lib/api.ts&scope=impact&classes=all');
    await expect(title(page)).toHaveText('api.ts');
    await expect(picture(page)).toHaveAccessibleName(/^The blast radius of src\/lib\/api\.ts/);
    expect(new URL(page.url()).pathname).toBe('/mock/gitg/graph');
  });
});

test.describe('a garden', () => {
  test('goes inside the flower that is clicked, and Back and Escape come out again', async ({
    page,
    request,
  }) => {
    await openGarden(page, await analyzeMockRepository(request));
    await expect(picture(page)).toHaveAttribute('data-bloom-flowers', '3');
    const { flowers } = await settled(page);
    const first = flowers[0];
    if (first === undefined) throw new Error('the garden has no flowers');
    await picture(page).click({ position: first });
    await expect(title(page)).toHaveText('client');
    await expect(picture(page)).toHaveAttribute('data-bloom-place', '0');
    expect(nodeParam(page)).toBe('folder:client');

    await page.goBack();
    await expect(title(page)).toHaveText('mock/gitg');
    await page.goForward();
    await expect(title(page)).toHaveText('client');
    await page.keyboard.press('Escape');
    await expect(title(page)).toHaveText('mock/gitg');
    await expect(picture(page)).toHaveAttribute('data-bloom-place', '');
  });

  test('works with the keyboard alone', async ({ page, request }) => {
    await openGarden(page, await analyzeMockRepository(request));
    await page.getByRole('region', { name: 'Flowers' }).getByRole('button').nth(1).focus();
    await page.keyboard.press('Enter');
    await expect(title(page)).toHaveText('server');
    await page.keyboard.press('/');
    await expect(findBox(page)).toBeFocused();
    await page.keyboard.type('client/part-0.ts');
    await expect(page.getByRole('status')).toHaveText('1 file matches');
    await page.keyboard.press('Enter');
    await expect(title(page)).toBeFocused();
    await expect(title(page)).toHaveText('client/part-0.ts');
    await expect(picture(page)).toHaveAttribute('data-bloom-place', '0');
    await expect(page.getByRole('navigation', { name: 'Trail' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Imported by 1' })).toBeVisible();
    await page.getByRole('tab', { name: 'Imports 1' }).click();
    await page
      .getByRole('tabpanel', { name: 'Imports 1' })
      .getByRole('button', { name: /^shared\/part-0\.ts/ })
      .press('Enter');
    await expect(picture(page)).toHaveAttribute('data-bloom-place', '2');
    await page
      .getByRole('navigation', { name: 'Trail' })
      .getByRole('button', { name: 'shared' })
      .click();
    await expect(title(page)).toHaveText('shared');
    await expect(
      page
        .getByRole('region', { name: 'Connected flowers' })
        .getByRole('button', { name: /^client/ }),
    ).toBeVisible();
    await page
      .getByRole('region', { name: 'Connected flowers' })
      .getByRole('button', { name: /^client/ })
      .click();
    await expect(title(page)).toHaveText('client');
  });

  test('finds files and folders, and says when nothing matches', async ({ page, request }) => {
    await openGarden(page, await analyzeMockRepository(request));
    await findBox(page).fill('shared');
    await expect(page.getByRole('status')).toHaveText('100 files match, and 1 folder');
    await page
      .getByRole('region', { name: 'Matching folders' })
      .getByRole('button', { name: /^shared\// })
      .click();
    await expect(title(page)).toHaveText('shared');
    await expect(findBox(page)).toHaveValue('');
    await findBox(page).fill('nothing-like-this');
    await expect(page.getByRole('status')).toHaveText('No file or folder matches.');
    await page.keyboard.press('Escape');
    await expect(findBox(page)).toHaveValue('');
    await expect(title(page)).toHaveText('shared');
  });

  test('opens a folder from a shared link', async ({ page, request }) => {
    await openGarden(page, await analyzeMockRepository(request), '&node=folder:server');
    await expect(title(page)).toHaveText('server');
    await expect(picture(page)).toHaveAttribute('data-bloom-place', '1');
  });

  test('fits the screen and draws quickly', async ({ page, request }) => {
    await openGarden(page, await analyzeMockRepository(request));
    await settled(page);
    // The flowers grow in, so the picture fills up over a moment.
    await expect.poll(() => drawnShare(page)).toBeGreaterThan(0.03);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    await expect.poll(async () => (await probe(page)).frameTimes.length).toBeGreaterThan(40);
    const times = [...(await probe(page)).frameTimes].sort((a, b) => a - b);
    // About 1 ms here. Drawing every petal on every frame takes over 20 ms.
    expect(times[Math.floor(times.length / 2)]).toBeLessThan(10);
  });

  test('stands still when reduced motion is on', async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openGarden(page, await analyzeMockRepository(request));
    await settled(page);
    expect(await drawnShare(page)).toBeGreaterThan(0.03);
    // A late font redraws once; after that nothing may draw any more.
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(async () => {
        const before = (await probe(page)).frames;
        await page.waitForTimeout(300);
        return (await probe(page)).frames - before;
      })
      .toBe(0);
    await page.getByRole('region', { name: 'Flowers' }).getByRole('button').first().click();
    await expect(title(page)).toHaveText('client');
    const { petals, frames } = await settled(page);
    expect(petals).toHaveLength(300);
    await page.waitForTimeout(300);
    expect((await probe(page)).frames).toBe(frames);
  });
});

test('offers another try when the graph does not load', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  let fail = true;
  await page.route(`**/api/v1/analyses/${analysis.id}/graph`, (route) =>
    fail ? route.fulfill({ status: 503, json: {} }) : route.fallback(),
  );
  await page.goto(`/analyses/${analysis.id}`);
  await expect(page.getByRole('alert')).toHaveText('The garden could not be loaded.');
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(picture(page)).toBeVisible();
});
