import { expect, type Locator, type Page, test } from '@playwright/test';
import type { StoredGraphBody } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';
import { completedAnalysis, stubAnalysis } from './view-fixtures';

/** Summary and Ask in Bloom (Spec #87, ticket #96), beside the flower of the `mock/gitg` graph. */

const ASK_PATH = /\/api\/v1\/analyses\/[^/]+\/ask$/;

const picture = (page: Page): Locator => page.locator('canvas[data-bloom-place]');
const title = (page: Page): Locator => page.getByRole('heading', { level: 1 });
const rail = (page: Page): Locator => page.getByRole('complementary', { name: 'Ask gitg' });
const view = (page: Page, name: string): Locator =>
  page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name, exact: true });
const litUp = (page: Page): Locator =>
  page.getByRole('region', { name: 'Lit up' }).getByRole('status');

/** The files whose petals and seeds stand out in the picture. */
const litFiles = (page: Page): Promise<readonly number[]> =>
  picture(page).evaluate((canvas) =>
    [
      ...(
        canvas as HTMLCanvasElement & {
          __gitgBloom: { probe: () => { reached: readonly number[] } };
        }
      ).__gitgBloom.probe().reached,
    ].sort((a, b) => a - b),
  );

test('the Summary has every stored fact, and leads into the flower', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.route(`**/api/v1/analyses/${analysis.id}`, (route) =>
    route.fulfill({
      json: {
        data: {
          ...analysis,
          truncated: true,
          diagnostics: [
            { path: 'src/App.tsx', code: 'source_parse_partial', message: 'Parsed partially' },
            { path: null, code: 'source_parse_partial', message: 'Something was skipped' },
          ],
        },
        meta: { requestId: 'e2e' },
      },
    }),
  );
  await page.goto(`/analyses/${analysis.id}?view=summary`);
  await expect(title(page)).toHaveText('mock/gitg');
  await expect(view(page, 'Summary')).toHaveAttribute('aria-current', 'page');
  await expect(view(page, 'Garden')).not.toHaveAttribute('aria-current', 'page');

  const main = page.getByRole('main');
  await expect(main).toContainText(`${analysis.ref} at commit ${analysis.commitSha.slice(0, 7)}`);
  await expect(main).toContainText(/Completed .+ · saved result/);
  await expect(main).toContainText('some analysis limits were reached');
  const facts = page.getByRole('region', { name: 'Repository metrics' });
  for (const [label, value] of [
    ['Files indexed', analysis.counts?.files],
    ['Packages', analysis.packages?.length],
    ['Package dependencies', analysis.dependencies?.length],
    ['Diagnostics', 2],
  ] as const) {
    const term = facts.locator('dt', { hasText: new RegExp(`^${label}$`) });
    await expect(term.locator('xpath=following-sibling::dd[1]')).toHaveText(String(value));
  }
  for (const label of ['Local imports', 'Largest blast radius'] as const) {
    const term = facts.locator('dt', { hasText: new RegExp(`^${label}$`) });
    await expect(term.locator('xpath=following-sibling::dd[1]')).toHaveText(/^\d[\d,]*$/);
  }

  const packages = page.getByRole('region', { name: 'Packages' });
  const packageItems = packages.getByRole('listitem');
  for (const { name, manifestPath, rootPath, ecosystem } of (analysis.packages ?? []).slice(0, 6)) {
    const label = name ?? manifestPath;
    const path = rootPath === '' ? 'Repository root' : rootPath;
    await expect(packageItems.filter({ hasText: `${label}${path} · ${ecosystem}` })).toHaveCount(1);
  }
  const diagnostics = page.getByRole('region', { name: 'Diagnostics' });
  await expect(diagnostics).toContainText('Whole repository');
  await expect(diagnostics).toContainText('Something was skipped');
  await expect(page.getByRole('region', { name: 'Longest import chain' })).toBeVisible();

  await page
    .getByRole('region', { name: 'Communities' })
    .getByRole('listitem')
    .first()
    .getByRole('button')
    .click();
  await expect(litUp(page)).toHaveText(/^Around .+: \d+ files? lit up\.$/);
  await page.keyboard.press('Escape');
  await expect(litUp(page)).toHaveText('');

  const files = page.getByRole('region', { name: 'Key files' });
  await files.getByRole('button', { name: 'Blast radius' }).click();
  await files.getByRole('listitem').first().getByRole('button').click();
  await expect(page.getByRole('tab', { name: /^Blast radius/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.goBack();
  await expect(view(page, 'Summary')).toHaveAttribute('aria-current', 'page');
  await diagnostics.getByRole('button', { name: 'src/App.tsx' }).click();
  await expect(title(page)).toHaveText('App.tsx');
});

/** How far the words beside the flowers stick out sideways; the page itself hides it. */
const sticksOut = (page: Page): Promise<number> =>
  page.getByRole('main').evaluate((panel) => panel.scrollWidth - panel.clientWidth);

const LONG_NAME = 'averylongnamewithoutanyplacetobreak'.repeat(5);

test('a large Summary starts short, opens in steps, and fits with long names', async ({ page }) => {
  const view = {
    ...completedAnalysis(),
    packages: Array.from({ length: 60 }, (_, index) => ({
      ecosystem: 'npm',
      manager: 'bun',
      name: `@fixture/${LONG_NAME}-${index}`,
      rootPath: `packages/${LONG_NAME}-${index}`,
      manifestPath: `packages/${LONG_NAME}-${index}/package.json`,
    })),
    diagnostics: Array.from({ length: 900 }, (_, index) => ({
      path: `packages/${LONG_NAME}/file-${index}.js`,
      code: 'source_parse_partial',
      message: `Parsed ${LONG_NAME} ${index}`,
    })),
  };
  await stubAnalysis(page, view);
  await page.goto(`/analyses/${view.id}?view=summary`);
  const packages = page.getByRole('region', { name: 'Packages' });
  const diagnostics = page.getByRole('region', { name: 'Diagnostics' });
  await expect(packages.getByRole('listitem')).toHaveCount(6);
  await expect(diagnostics.getByRole('listitem')).toHaveCount(4);
  expect(await sticksOut(page)).toBe(0);

  await packages.getByRole('button', { name: 'List all 60 packages' }).click();
  await expect(packages.getByRole('listitem')).toHaveCount(60);
  await diagnostics.getByRole('button', { name: 'Show more of 900' }).click();
  await expect(diagnostics.getByRole('listitem')).toHaveCount(104);
  expect(await sticksOut(page)).toBe(0);
});

test('a stage direction lights up its petals when applied, and says so', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  // What is typed in the garden's find box must not decide what is lit in Ask.
  await page.getByLabel('Find a file or folder').fill('App');
  await expect(page.getByRole('region', { name: 'Matching files' })).toBeVisible();
  await view(page, 'Ask').click();
  await expect(title(page)).toHaveText('Ask gitg');
  await expect(title(page)).toBeFocused();
  await page
    .getByRole('list', { name: 'Suggested questions' })
    .getByRole('button', { name: 'Which files are the most connected?' })
    .click();
  const apply = rail(page).getByRole('button', { name: 'Light up: Most connected files' });
  await expect(apply).toBeVisible();
  // The stage direction waits for an explicit press (ADR 0011).
  expect(await litFiles(page)).toEqual([]);
  await apply.click();

  // The ten files with the most imports; file ids follow the sorted paths.
  const { graph } = (await (
    await request.get(`/api/v1/analyses/${analysis.id}/graph`)
  ).json()) as StoredGraphBody;
  const nodes = graph.nodes.filter((node) => node.attributes.kind === 'file');
  const paths = nodes.map((node) => node.attributes.path).sort();
  const links = ({ attributes }: (typeof nodes)[number]): number =>
    (attributes.importsIn ?? 0) + (attributes.importsOut ?? 0);
  const expected = [...nodes]
    .sort(
      (a, b) =>
        links(b) - links(a) ||
        (b.attributes.importsIn ?? 0) - (a.attributes.importsIn ?? 0) ||
        (a.key < b.key ? -1 : 1),
    )
    .slice(0, 10)
    .map((node) => paths.indexOf(node.attributes.path))
    .sort((a, b) => a - b);
  await expect.poll(() => litFiles(page)).toEqual(expected);
  await expect(litUp(page)).toHaveText(`Most connected files: ${expected.length} files lit up.`);
  await expect(picture(page)).toHaveAccessibleName(/^Most connected files: \d+ files lit up/);

  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(title(page)).toBeFocused();
  await expect.poll(() => litFiles(page)).toEqual([]);
  await expect(litUp(page)).toHaveText('');

  // A row shows its file beside the answer, and the answer is still there after a look at it.
  const row = rail(page)
    .getByRole('region', { name: 'Most connected files' })
    .getByRole('listitem')
    .first()
    .getByRole('button');
  await expect(row).toHaveText(/\d+ imports$/);
  const path = await row.locator('.bloom-row-name').evaluate((name) => {
    const under = name.querySelector('.bloom-row-under')?.textContent;
    return under ?? name.textContent ?? '';
  });
  await row.click();
  await expect(picture(page)).toHaveAccessibleName(new RegExp(`^${path} as a `));
  await expect(title(page)).toHaveText('Ask gitg');
  await view(page, 'Garden').click();
  await expect(title(page)).toHaveText(path.split('/').at(-1) ?? '');
  await view(page, 'Ask').click();
  await expect(
    rail(page).getByRole('heading', { name: 'Which files are the most connected?' }),
  ).toBeVisible();
});

test('a question stays out of the address, and takes no file with it', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}?view=graph&node=file:src/App.tsx`);
  await expect(title(page)).toHaveText('App.tsx');
  await view(page, 'Ask').click();
  await expect(rail(page)).toContainText(/About (src\/)?App\.tsx/);
  await page
    .getByRole('list', { name: 'Suggested questions' })
    .getByRole('button', { name: /^What imports / })
    .click();
  await expect(rail(page).getByRole('region', { name: /^Files that import / })).toContainText(
    /\d+ files? imports? .*App\.tsx\./,
  );
  const before = page.url();

  const question = 'Show the blast radius of the biggest hub';
  const sent = page.waitForRequest((candidate) => ASK_PATH.test(candidate.url()));
  await page.getByLabel('Ask a question about this analysis').fill(question);
  await rail(page).getByRole('button', { name: 'Ask', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ question });
  await rail(page)
    .getByRole('button', { name: /^Light up: Blast radius of / })
    .click();
  await expect(litUp(page)).toHaveText(/^Blast radius of .+: \d+ files? lit up\.$/);
  expect(page.url()).toBe(before);

  await rail(page).getByRole('button', { name: 'Watch it spread' }).click();
  await expect(page.getByRole('tab', { name: /^Blast radius/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('has no Ask while a GitHub token is in use', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Repository' }).fill('mock/gitg');
  await page.getByText('Branch or private access').click();
  await page.getByRole('textbox', { name: 'GitHub token' }).fill('ghp_ask_hidden_token');
  await page.getByRole('button', { name: /^(Grow it|Checking…)$/ }).click();
  await expect(picture(page)).toBeVisible({ timeout: 45_000 });
  await view(page, 'Ask').click();
  await expect(rail(page)).toContainText(
    'Ask gitg is public-only, so it is hidden while a GitHub token is in use. The garden still works.',
  );
  await expect(page.getByLabel('Ask a question about this analysis')).toHaveCount(0);
});

test('every list in an answer is made of rows that lead on', async ({ page, request }) => {
  const analysis = await analyzeMockRepository(request);
  await page.route(ASK_PATH, (route) =>
    route.fulfill({
      contentType: 'text/plain; charset=utf-8',
      body: [
        'root = Stack([a, b, c, d, e, f])',
        'a = CommunityTable()',
        'b = FileKindBreakdown()',
        'c = PackageTable()',
        'd = TopDependencies()',
        'e = DependencyBreakdown("kind")',
        'f = FollowUps([{kind: "hubs"}])',
      ].join('\n'),
    }),
  );
  await page.goto(`/analyses/${analysis.id}`);
  await view(page, 'Ask').click();
  await page.getByLabel('Ask a question about this analysis').fill('What is in here?');
  await rail(page).getByRole('button', { name: 'Ask', exact: true }).click();

  const rowsOf = (name: string): Locator =>
    rail(page).getByRole('region', { name, exact: true }).getByRole('button');
  await rowsOf('Communities').first().click();
  await expect(litUp(page)).toHaveText(/^Around .+: \d+ files? lit up\.$/);
  await rowsOf('Files by kind').first().click();
  await expect(litUp(page)).toHaveText(/^[A-Z]\w+: \d+ files? lit up\.$/);
  await expect(
    rail(page).getByRole('region', { name: 'Dependencies by dependency kind' }),
  ).toContainText(/\d+, \d+%/);
  await expect(rail(page).getByRole('table')).toHaveCount(0);

  await rowsOf('Ask next').click();
  await expect(rail(page).getByRole('region', { name: 'Most connected files' })).toBeVisible();
  await rowsOf('Packages').first().click();
  await expect(
    rail(page).getByRole('heading', { name: /^What does .+ depend on\?$/ }),
  ).toBeVisible();
});

test('a list in an answer follows its filter, and says whose dependency each row is', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  const dependency = (root: string, name: string, kind: string) => ({
    packageRootPath: root,
    manifestPath: `${root}/package.json`,
    name,
    kind,
    ecosystem: 'npm',
    requirement: '^1.0.0',
  });
  const kinds = ['peer', 'prod', 'prod', 'prod'];
  await page.route(`**/api/v1/analyses/${analysis.id}`, (route) =>
    route.fulfill({
      json: {
        data: {
          ...analysis,
          dependencies: [
            ...kinds.map((kind, index) => dependency(`packages/${index}`, 'react', kind)),
            dependency('packages/0', LONG_NAME, 'dev'),
          ],
        },
        meta: { requestId: 'e2e' },
      },
    }),
  );
  let program = [
    'root = Stack([pick, rows])',
    '$kind = ""',
    'pick = FilterBy("dependency-kind", $kind)',
    'rows = DependencyTable("react", $kind)',
  ].join('\n');
  await page.route(ASK_PATH, (route) =>
    route.fulfill({ contentType: 'text/plain; charset=utf-8', body: program }),
  );
  await page.goto(`/analyses/${analysis.id}`);
  await view(page, 'Ask').click();
  const ask = async (question: string): Promise<Locator> => {
    await page.getByLabel('Ask a question about this analysis').fill(question);
    await rail(page).getByRole('button', { name: 'Ask', exact: true }).click();
    const answer = rail(page).getByRole('article', { name: `Answer: ${question}` });
    await expect(answer.getByText('View answer details')).toBeVisible();
    return answer;
  };

  // No row, then one row, must not leave "All" with one row.
  const filtered = await ask('Who uses react?');
  await expect(filtered.getByRole('listitem')).toHaveCount(4);
  for (const [choice, rows] of [
    ['Development', 0],
    ['Peer', 1],
    ['All', 4],
  ] as const) {
    await filtered.getByRole('button', { name: choice, exact: true }).click();
    await expect(filtered.getByRole('listitem')).toHaveCount(rows);
  }

  // The first row has one owner; the ones behind the button have others.
  program = 'root = Stack([rows])\nrows = DependencyTable(null, null, null, null, 1)';
  const short = await ask('What is declared?');
  await expect(short.getByRole('listitem')).toHaveCount(1);
  await short.getByRole('button', { name: 'Show all 5' }).click();
  await expect(short.getByRole('listitem').filter({ hasText: 'packages/2 · npm' })).toHaveCount(1);
  await expect(short.getByText(LONG_NAME)).toBeVisible();
  expect(await sticksOut(page)).toBe(0);
});
