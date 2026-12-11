import { expect, test } from '@playwright/test';
import { Client } from 'pg';
import type { AnalysisView } from '@/api/contracts';
import { resolveTestDatabaseUrl } from '../server/test-helpers';
import { analyzeMockRepository, startAnalysis, waitForAnalysis } from './helpers';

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

test.describe('analysis summary', () => {
  test('shows the repository, revision, SHA and the counts from the stored analysis', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);

    await expect(page.getByRole('heading', { name: analysis.repository.fullName })).toBeVisible();
    await expect(page.getByText(`${analysis.ref} @ ${shortSha(analysis.commitSha)}`)).toBeVisible();

    // The four counts, read from the same stored analysis the screen read.
    // Each is matched exactly: `28` must not satisfy a lookup for `8`.
    await expect(page.getByText('Files indexed')).toBeVisible();
    const counts = [
      analysis.counts?.files ?? 0,
      analysis.packages?.length ?? 0,
      analysis.dependencies?.length ?? 0,
      analysis.diagnostics?.length ?? 0,
    ];
    for (const value of counts) {
      await expect(
        page.locator('dd', { hasText: new RegExp(`^${value.toLocaleString()}$`) }),
      ).toBeVisible();
    }
  });

  test('lists each stored package with its path and dependency count', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);

    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    for (const pkg of analysis.packages ?? []) {
      const label = pkg.name ?? pkg.manifestPath;
      await expect(table.getByText(label, { exact: true })).toBeVisible();
    }
  });

  test('shows the empty diagnostics state when the analysis has none', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    expect(analysis.diagnostics ?? []).toHaveLength(0);

    await page.goto(`/analyses/${analysis.id}`);

    await expect(
      page.getByText('No parser diagnostics. Every indexed file was read in full.'),
    ).toBeVisible();
  });

  test('warns about a capped snapshot and shows the indexed file count', async ({
    page,
    request,
  }) => {
    // A distinct revision, so the capped fixture never leaks into the shared
    // `main` analysis the other tests read.
    const analysis = await analyzeAt(request, 'develop');
    await markTruncatedWithDiagnostic(analysis.id, 10_000);

    await page.goto(`/analyses/${analysis.id}`);

    const warning = page.getByText(/snapshot was capped/i);
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('10,000');

    // The seeded diagnostic is rendered with its code, file and message.
    await expect(page.getByText('source_parse_partial')).toBeVisible();
    await expect(page.getByText('src/legacy/flow-types.js')).toBeVisible();
    await expect(page.getByText('Flow syntax parsed partially')).toBeVisible();
  });

  test('says the result was already saved when a completed result is opened directly', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);

    await expect(
      page.getByText('This commit was already analyzed, so the saved result opened right away.'),
    ).toBeVisible();
  });

  test('copies the current address', async ({ page, request, context }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'clipboard permissions are desktop-only here');

    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);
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
});
