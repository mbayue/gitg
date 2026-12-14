import { expect, type Page, test } from '@playwright/test';
import { Client } from 'pg';
import type { AnalysisView } from '@/api/contracts';
import { resolveTestDatabaseUrl } from '../server/test-helpers';
import { analyzeMockRepository, startAnalysis, waitForAnalysis } from './helpers';
import { completedAnalysis, stubAnalysis } from './view-fixtures';

/**
 * The summary screen, end to end against the real API and the stored analysis.
 *
 * The lifecycle fixtures this file needs beyond a normal completed analysis
 * (a truncated snapshot, a parser diagnostic) are written to the analysis row
 * itself, because truncation and diagnostics are properties of the stored
 * result and nothing in the API can be told to produce them for `mock/gitg`.
 * Everything the screen shows still comes from that stored row.
 */

const DATABASE_URL = resolveTestDatabaseUrl();

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Rewrites the stored result so the screen renders a capped snapshot with a diagnostic. */
async function markTruncatedWithDiagnostic(
  analysisId: string,
  indexedFiles: number,
): Promise<void> {
  await withClient((client) =>
    client.query(
      `update analyses
          set truncated = true,
              counts = jsonb_set(coalesce(counts, '{}'::jsonb), '{files}', to_jsonb($2::int)),
              diagnostics = $3::jsonb
        where id = $1`,
      [
        analysisId,
        indexedFiles,
        JSON.stringify([
          {
            path: 'src/legacy/flow-types.js',
            code: 'source_parse_partial',
            message: 'Flow syntax parsed partially',
          },
        ]),
      ],
    ),
  );
}

/** Analyzes `mock/gitg` at an explicit ref, so a fixture cannot leak between tests. */
async function analyzeAt(
  request: Parameters<typeof startAnalysis>[0],
  ref: string,
): Promise<AnalysisView> {
  const { analysisId } = await startAnalysis(request, { ref });
  return waitForAnalysis(request, analysisId);
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** A completed analysis lands on the graph; the summary sits behind the switcher. */
async function openSummary(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Summary' }).click();
  await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
}

test.describe('analysis summary', () => {
  test('shows the repository, revision, SHA and the counts from the stored analysis', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);

    await expect(page.getByRole('heading', { name: analysis.repository.fullName })).toBeVisible();
    await openSummary(page);
    await expect(page.getByText(`${analysis.ref} @ ${shortSha(analysis.commitSha)}`)).toBeVisible();

    // The four counts, read from the same stored analysis the screen read. Each
    // value is checked against its own label, so a swap of two equal numbers fails.
    const counts: ReadonlyArray<readonly [string, number]> = [
      ['Files indexed', analysis.counts?.files ?? 0],
      ['Packages', analysis.packages?.length ?? 0],
      ['Package dependencies', analysis.dependencies?.length ?? 0],
      ['Diagnostics', analysis.diagnostics?.length ?? 0],
    ];
    for (const [label, value] of counts) {
      const term = page.locator('dt', { hasText: new RegExp(`^${label}$`) });
      await expect(term).toBeVisible();
      await expect(term.locator('xpath=following-sibling::dd[1]')).toHaveText(
        value.toLocaleString(),
      );
    }
  });

  test('lists each stored package with its path and dependency count', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);
    await openSummary(page);

    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    for (const [index, pkg] of (analysis.packages ?? []).entries()) {
      const label = pkg.name ?? pkg.manifestPath;
      const dependencyCount = (analysis.dependencies ?? []).filter(
        (dependency) => dependency.manifestPath === pkg.manifestPath,
      ).length;
      const row = table.locator('tbody tr').nth(index);
      // Plain `td` locators: the path cell is hidden on narrow screens and the
      // name cell repeats the path there, so role-based cells would differ by width.
      const cells = row.locator('td');
      await expect(cells.nth(0).locator('span').first()).toHaveText(label);
      await expect(cells.nth(1)).toHaveText(
        pkg.rootPath.length === 0 ? 'Repository root' : pkg.rootPath,
      );
      await expect(cells.nth(2)).toHaveText(pkg.ecosystem);
      await expect(cells.nth(3)).toHaveText(String(dependencyCount));
    }
  });

  test('shows the empty diagnostics state when the analysis has none', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    expect(analysis.diagnostics ?? []).toHaveLength(0);

    await page.goto(`/analyses/${analysis.id}`);
    await openSummary(page);

    await expect(page.getByText('No analysis issues were reported.')).toBeVisible();
  });

  test('warns that limits were reached and shows the indexed file count', async ({
    page,
    request,
  }) => {
    // A distinct revision, so the capped fixture never leaks into the shared
    // `main` analysis the other tests read.
    const analysis = await analyzeAt(request, 'develop');
    await markTruncatedWithDiagnostic(analysis.id, 10_000);
    try {
      await page.goto(`/analyses/${analysis.id}`);
      await openSummary(page);

      // Parser and graph caps also mark a result truncated, so the warning
      // never claims which limit was hit; the count sits with its label.
      await expect(page.getByText(/some analysis limits were reached/i)).toBeVisible();
      const files = page.locator('dt', { hasText: /^Files indexed$/ });
      await expect(files.locator('xpath=following-sibling::dd[1]')).toHaveText('10,000');

      // The seeded diagnostic is rendered with its code, file and message.
      await expect(page.getByText('source_parse_partial')).toBeVisible();
      await expect(page.getByText('src/legacy/flow-types.js')).toBeVisible();
      await expect(page.getByText('Flow syntax parsed partially')).toBeVisible();
    } finally {
      // The edited row is shared test state: remove it so no later run reads it.
      await withClient((client) =>
        client.query('DELETE FROM analyses WHERE id = $1', [analysis.id]),
      );
    }
  });

  test('says the result was already saved when a completed result is opened directly', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);
    await openSummary(page);

    await expect(
      page.getByText('This commit was already analyzed, so the saved result opened right away.'),
    ).toBeVisible();
  });

  test('copies the current address', async ({ page, request, context }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'clipboard permissions are desktop-only here');

    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);
    await openSummary(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });

    await page.getByRole('button', { name: 'Copy link' }).click();

    await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(page.url());
  });

  test('does not overflow horizontally at this viewport in both themes', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.addInitScript(() => localStorage.setItem('gitg-theme', 'light'));
    await page.goto(`/analyses/${analysis.id}`);
    await expect(page.getByRole('heading', { name: analysis.repository.fullName })).toBeVisible();

    const light = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(light).toBeLessThanOrEqual(0);

    await page.getByRole('button', { name: /^(Light|Dark)/ }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const dark = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(dark).toBeLessThanOrEqual(0);
  });

  test('keeps large results inside the card instead of growing the page', async ({
    page,
  }, testInfo) => {
    // react/react reports 941 diagnostics and 54 packages; listed in full they
    // made the page over 100,000 px tall, which flashed blank on fast scrolling.
    const view = {
      ...completedAnalysis(),
      packages: Array.from({ length: 60 }, (_, index) => ({
        ecosystem: 'npm' as const,
        manager: 'bun',
        name: `@fixture/pkg-${index}`,
        rootPath: `packages/pkg-${index}`,
        manifestPath: `packages/pkg-${index}/package.json`,
      })),
      diagnostics: Array.from({ length: 900 }, (_, index) => ({
        path: `packages/app/src/file-${index}.js`,
        code: 'source_parse_partial',
        message: `Parsed with recovery ${index}`,
      })),
    };
    await stubAnalysis(page, view);
    await page.goto(`/analyses/${view.id}`);
    await openSummary(page);

    const list = page.getByRole('list', { name: '900 diagnostics' });
    await expect(list).toBeVisible();
    await expect(list.getByRole('listitem')).toHaveCount(900);
    await expect(page.getByRole('region', { name: '60 packages' })).toBeVisible();

    const heights = await page.evaluate(() => ({
      page: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
    }));
    if (testInfo.project.name === 'desktop') {
      // A tall desktop window fits the whole summary: the page itself never scrolls.
      expect(heights.page).toBeLessThanOrEqual(heights.viewport);
    } else {
      // A phone scrolls the page, but the diagnostics stay in a bounded list.
      expect(heights.page).toBeLessThan(heights.viewport * 12);
    }

    // The last diagnostic and the last package are reachable inside their panels.
    await list.getByText('Parsed with recovery 899').scrollIntoViewIfNeeded();
    await expect(list.getByText('Parsed with recovery 899')).toBeVisible();
    const lastPackage = page.getByRole('cell', { name: '@fixture/pkg-59' });
    await lastPackage.scrollIntoViewIfNeeded();
    await expect(lastPackage).toBeInViewport();
  });
});
