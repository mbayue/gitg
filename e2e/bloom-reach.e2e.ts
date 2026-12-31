import { expect, type Locator, type Page, test } from '@playwright/test';
import type { AnalysisView, StoredGraphBody } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';

/**
 * What a change reaches, and the route between two files, in Bloom (Spec #87,
 * ticket #91): in the one flower of `mock/gitg`, and in a garden from a stub.
 */

interface Probe {
  readonly settled: boolean;
  readonly flowers: readonly { readonly x: number; readonly y: number }[];
  readonly reached: readonly number[];
  readonly routeSegments: number;
}

const picture = (page: Page): Locator => page.locator('canvas[data-bloom-place]');
const title = (page: Page): Locator => page.getByRole('heading', { level: 1 });
const tab = (page: Page): Locator => page.getByRole('tab', { name: /^Blast radius/ });
const panel = (page: Page): Locator => page.getByRole('tabpanel', { name: /^Blast radius/ });
const step = (page: Page, name: string): Locator =>
  panel(page).getByRole('button', { name, exact: true });
const stops = (page: Page): Locator =>
  panel(page).getByRole('list', { name: 'Route' }).getByRole('listitem');
const param = (page: Page, name: string): string | null =>
  new URL(page.url()).searchParams.get(name);

const probe = (page: Page): Promise<Probe> =>
  picture(page).evaluate((canvas) =>
    (canvas as HTMLCanvasElement & { __gitgBloom: { probe: () => Probe } }).__gitgBloom.probe(),
  );
/** How many files stand out in the picture. */
const reached = async (page: Page): Promise<number> => (await probe(page)).reached.length;

const PARTS = 250;
const NEAR = 20;

type Edge = readonly [source: string, target: string];

function graphWith(
  analysis: AnalysisView,
  paths: readonly string[],
  folders: readonly string[],
  imports: readonly Edge[],
  contains: readonly Edge[],
): StoredGraphBody {
  const fileNodes = paths.map((path): StoredGraphBody['graph']['nodes'][number] => ({
    key: `file:${path}`,
    attributes: {
      kind: 'file',
      path,
      label: path.split('/').at(-1) ?? path,
      fileClass: 'source',
      metrics: { path, loc: 120, importCount: 1, exportCount: 1, complexityScore: 0.2 },
    },
  }));
  return {
    analysisId: analysis.id,
    sha: analysis.commitSha,
    truncated: false,
    graph: {
      options: {},
      attributes: {},
      nodes: [
        ...folders.map((path) => ({
          key: `folder:${path}`,
          attributes: { kind: 'folder' as const, path, label: path },
        })),
        ...fileNodes,
      ],
      edges: [
        ...imports.map(([source, target], index) => ({
          key: `i${index}`,
          source,
          target,
          attributes: { type: 'imports' as const },
        })),
        ...contains.map(([source, target]) => ({
          key: `c:${target}`,
          source,
          target,
          attributes: { type: 'contains' as const },
        })),
      ],
    },
  };
}

/**
 * `core/base.ts` is imported by 20 files of `lib`, the rest of `lib` imports
 * those, and each file of `app` imports one of `lib`. Nothing imports `core/alone.ts`.
 */
function layeredGraph(analysis: AnalysisView): StoredGraphBody {
  const lib = Array.from({ length: PARTS }, (_, index) => `lib/part-${index}.ts`);
  const app = Array.from({ length: PARTS }, (_, index) => `app/page-${index}.ts`);
  const paths = ['core/base.ts', 'core/alone.ts', ...lib, ...app];
  return graphWith(
    analysis,
    paths,
    ['core', 'lib', 'app'],
    [
      ...lib.map(
        (path, index): Edge => [
          `file:${path}`,
          `file:${index < NEAR ? 'core/base.ts' : lib[index % NEAR]}`,
        ],
      ),
      ...app.map((path, index): Edge => [`file:${path}`, `file:${lib[index]}`]),
      ['file:core/alone.ts', 'file:core/base.ts'],
    ],
    paths.map((path) => [`folder:${path.split('/')[0]}`, `file:${path}`]),
  );
}

async function openGarden(
  page: Page,
  analysis: AnalysisView,
  query: string,
  graph = layeredGraph(analysis),
): Promise<void> {
  await page.route(`**/api/v1/analyses/${analysis.id}/graph`, (route) =>
    route.fulfill({ json: graph }),
  );
  await page.goto(`/analyses/${analysis.id}?bloom=on${query}`);
  await expect(picture(page)).toBeVisible();
}

test('counts what a change reaches step by step, and every step has a button', async ({
  page,
  request,
}) => {
  await openGarden(page, await analyzeMockRepository(request), '&node=file:core/base.ts');
  await expect(title(page)).toHaveText('base.ts');
  await tab(page).click();
  expect(param(page, 'scope')).toBe('impact');
  await expect(panel(page)).toContainText(
    'A change to base.ts can reach 501 other files, the furthest in 3 steps.',
  );
  // It goes on without a click until everything is reached, over the whole garden.
  await expect(picture(page)).toHaveAttribute('data-bloom-place', '');
  await expect.poll(() => reached(page)).toBe(502);
  await expect(panel(page).getByRole('button', { name: 'Play again' })).toBeEnabled();

  await step(page, '1 step away, 21 files').click();
  await expect.poll(() => reached(page)).toBe(22);
  await expect(panel(page)).toContainText('21 files import it.');
  await step(page, '2 steps away, 250 files').click();
  await expect.poll(() => reached(page)).toBe(272);
  await expect(step(page, '2 steps away, 250 files')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel(page)).toContainText('250 files import a file that is 1 step away.');

  // A flower can be looked into while the file stays open.
  await expect.poll(async () => (await probe(page)).settled).toBe(true);
  const [flower] = (await probe(page)).flowers;
  if (flower === undefined) throw new Error('the garden has no flowers');
  await picture(page).click({ position: { x: flower.x, y: flower.y } });
  await expect(picture(page)).toHaveAttribute('data-bloom-flowers', '1');
  await expect(title(page)).toHaveText('base.ts');
  await panel(page).getByRole('button', { name: 'See everything it reaches' }).click();
  await expect(picture(page)).toHaveAttribute('data-bloom-place', '');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab', { name: 'Code' })).toHaveAttribute('aria-selected', 'true');
  expect(param(page, 'scope')).toBeNull();
  await expect(title(page)).toHaveText('base.ts');
});

test('says and draws the route to a file, and says when there is none', async ({
  page,
  request,
}) => {
  await openGarden(
    page,
    await analyzeMockRepository(request),
    '&node=file:core/base.ts&scope=impact',
  );
  const routeField = panel(page).getByLabel('Route to another file');
  await routeField.fill('missing-destination');
  await expect(panel(page).getByRole('status')).toHaveText('No other file matches.');
  await routeField.fill('page-45.ts');
  await panel(page)
    .getByRole('button', { name: /^page-45\.ts 3 steps/ })
    .click();
  await expect(panel(page)).toContainText('A change to base.ts reaches page-45.ts in 3 steps.');
  await expect(stops(page)).toHaveText([
    /base\.ts.*the change starts here/,
    /part-5\.ts.*imports base\.ts/,
    /part-45\.ts.*imports part-5\.ts/,
    /page-45\.ts.*imports part-45\.ts/,
  ]);
  await expect.poll(() => reached(page)).toBe(4);
  await expect.poll(async () => (await probe(page)).routeSegments).toBe(3);
  expect(param(page, 'trace')).toBe('file:app/page-45.ts');

  // A reload is what somebody else sees with the link.
  await page.reload();
  await expect(stops(page)).toHaveCount(4);

  await page.keyboard.press('Escape');
  await expect(panel(page)).toContainText('can reach 501 other files');
  expect(param(page, 'trace')).toBeNull();
  await page.goBack();
  await expect(stops(page)).toHaveCount(4);

  await stops(page).last().getByRole('button').click();
  await expect(title(page)).toHaveText('page-45.ts');
  await expect(panel(page)).toContainText('reaches no other file here');
  await panel(page).getByLabel('Route to another file').fill('base.ts');
  await page.keyboard.press('Enter');
  await expect(panel(page)).toContainText('No route. A change to page-45.ts cannot reach base.ts');
  await expect(picture(page)).toHaveAccessibleName(/without a route between them/);
  await expect.poll(() => reached(page)).toBe(2);
  await expect.poll(async () => (await probe(page)).routeSegments).toBe(0);
  await panel(page).getByRole('button', { name: 'Show that route' }).click();
  await expect(title(page)).toHaveText('base.ts');
  await expect(stops(page)).toHaveCount(4);
});

test('opens the route of a link shared before Bloom', async ({ page, request }) => {
  await analyzeMockRepository(request);
  await page.goto('/?bloom=on');
  await page.goto(
    '/mock/gitg/graph?node=src/lib/api.ts&scope=impact&trace=src/main.tsx&layout=layers',
  );
  await expect(title(page)).toHaveText('api.ts');
  await expect(stops(page)).toHaveText([/api\.ts/, /App\.tsx/, /main\.tsx/]);
  await expect(panel(page)).toContainText('reaches main.tsx in 2 steps');

  // Today's site shows a route when only its two ends are in the link.
  await page.goto('/mock/gitg/graph?node=src/lib/api.ts&trace=src/main.tsx');
  await expect(stops(page)).toHaveCount(3);

  // A route can also start from a folder.
  await page.goto('/mock/gitg/graph?node=folder:src/lib&scope=impact&trace=src/main.tsx');
  const folder = page.getByRole('region', { name: 'Blast radius' });
  await expect(folder).toContainText('A change in src/lib/ reaches main.tsx in 2 steps.');
  await expect(folder.getByRole('list', { name: 'Route' }).getByRole('listitem')).toHaveCount(3);
});

test('paints routes from a seed and from an imported folder', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  const graph = graphWith(
    analysis,
    ['pkg/init.go', 'pkg/sub/x.go', 'app/main.go'],
    ['pkg', 'pkg/sub'],
    [['file:app/main.go', 'folder:pkg']],
    [
      ['folder:pkg', 'folder:pkg/sub'],
      ['folder:pkg', 'file:pkg/init.go'],
      ['folder:pkg/sub', 'file:pkg/sub/x.go'],
    ],
  );
  await openGarden(page, analysis, '&node=file:pkg/sub/x.go&trace=file:app/main.go', graph);
  await expect(stops(page)).toHaveText([/x\.go/, /main\.go.*imports the folder pkg/]);
  await expect.poll(async () => (await probe(page)).routeSegments).toBe(1);

  await page.goto(`/analyses/${analysis.id}?node=folder:pkg&trace=file:app/main.go`);
  await expect(page.getByRole('region', { name: 'Blast radius' })).toContainText(
    'A change in pkg/ reaches main.go in 1 step.',
  );
  await expect.poll(async () => (await probe(page)).routeSegments).toBe(1);
});

test('keeps each hop in a long spread and lets the user pause it', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  const files = Array.from({ length: 26 }, (_, index) => `chain/file-${index}.ts`);
  const graph = graphWith(
    analysis,
    files,
    [],
    files.slice(1).map((file, index) => [`file:${file}`, `file:${files[index]}`]),
    [],
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openGarden(page, analysis, '&node=file:chain/file-0.ts&scope=impact', graph);
  await expect(step(page, '25 steps away, 1 file')).toHaveAttribute('data-reached', '');
  // Freeze only after navigation and its loading timers have completed.
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(panel(page).getByRole('button', { name: 'Pause spread' })).toBeVisible();
  await expect(step(page, '1 step away, 1 file')).not.toHaveAttribute('data-reached');
  await page.clock.runFor(175);
  await expect(step(page, '1 step away, 1 file')).toHaveAttribute('data-reached', '');
  await expect(step(page, '2 steps away, 1 file')).not.toHaveAttribute('data-reached');
  await panel(page).getByRole('button', { name: 'Pause spread' }).click();
  await page.clock.runFor(700);
  await expect(step(page, '2 steps away, 1 file')).not.toHaveAttribute('data-reached');
  await panel(page).getByRole('button', { name: 'Resume spread' }).click();
  await page.clock.runFor(175);
  await expect(step(page, '2 steps away, 1 file')).toHaveAttribute('data-reached', '');
  await expect(step(page, '3 steps away, 1 file')).not.toHaveAttribute('data-reached');
});

test('shows the finished spread straight away with reduced motion', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openGarden(
    page,
    await analyzeMockRepository(request),
    '&node=file:core/base.ts&scope=impact',
  );
  await expect(panel(page)).toContainText('can reach 501 other files');
  expect(await reached(page)).toBe(502);
  await expect(panel(page).getByRole('button', { name: 'Play again' })).toHaveCount(0);
  await step(page, '1 step away, 21 files').click();
  await expect.poll(() => reached(page)).toBe(22);
  await panel(page).getByRole('button', { name: 'Show every step' }).click();
  await expect.poll(() => reached(page)).toBe(502);
});

test('fits all four tabs and the steps on the screen', async ({ page, request }) => {
  await openGarden(
    page,
    await analyzeMockRepository(request),
    '&node=file:core/base.ts&scope=impact',
  );
  for (const name of [/^Code/, /^Imported by/, /^Imports/, /^Blast radius/]) {
    await expect(page.getByRole('tab', { name })).toBeInViewport({ ratio: 1 });
  }
  await expect(step(page, '3 steps away, 230 files')).toBeInViewport({ ratio: 1 });
  // Under the picture, the first file of the list shows without scrolling.
  await expect(
    panel(page)
      .getByRole('button', { name: /^Route to / })
      .first(),
  ).toBeInViewport({ ratio: 1 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});
