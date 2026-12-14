import { expect, type Page, test } from '@playwright/test';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from '../server/test-helpers';
import { analyzeMockRepository } from './helpers';

/**
 * The whole journey, browser-driven against the real API and the stored
 * analysis. Each test here crosses screens that have their own focused suites;
 * these assertions cover the wiring between them (addresses, start requests,
 * and the hand-over from progress to summary) rather than repeating the detail.
 */

const DATABASE_URL = resolveTestDatabaseUrl();
const ANALYZE_URL = /\/api\/v1\/repositories\/[^/]+\/[^/]+\/analyze$/;

/**
 * `mock/gitg-slow` is served from cache when a completed analysis already
 * exists, which would skip the progress screen. Clear only this suite's own
 * terminal rows so the first journey always watches a real run.
 */
test.beforeAll(async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `DELETE FROM analyses
        WHERE status IN ('completed', 'failed', 'cancelled')
          AND repository_id IN (
            SELECT id FROM repositories WHERE owner = 'mock' AND name = 'gitg-slow'
          )`,
    );
  } finally {
    await client.end();
  }
});

function countStartRequests(page: Page): () => number {
  let starts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && ANALYZE_URL.test(request.url())) starts += 1;
  });
  return () => starts;
}

/**
 * Removes this suite's own `mock/gitg-slow` run once it settles, so a later
 * suite that analyses the same commit never joins a cached result. The job has
 * finished by then, so nothing recreates the row.
 */
async function deleteAnalysis(analysisId: string): Promise<void> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query('DELETE FROM analyses WHERE id = $1', [analysisId]);
  } finally {
    await client.end();
  }
}

test.describe('end-to-end journeys', () => {
  test('validates input, then analyzes through progress to summary and survives a refresh', async ({
    page,
  }) => {
    const starts = countStartRequests(page);
    await page.goto('/');

    const repository = page.getByRole('textbox', { name: 'Repository' });
    const analyze = page.getByRole('button', { name: /^(Analyze|Checking…)$/ });

    await repository.fill('https://gitlab.com/honojs/hono');
    await expect(page.getByRole('alert')).toContainText('Only github.com repositories');
    await expect(analyze).toBeDisabled();
    expect(starts()).toBe(0);

    await repository.fill('mock/gitg-slow');
    await expect(page.getByRole('alert')).toBeEmpty();
    await analyze.click();

    // The run gets its own address before the summary is ready.
    await expect(page).toHaveURL(/\/analyses\/[0-9a-f-]{36}$/);
    const address = page.url();
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Analysis progress' })).toBeVisible();

    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible({
      timeout: 45_000,
    });
    await expect(page.getByTestId('sky')).toHaveCount(1);
    expect(starts()).toBe(1);

    // A refresh at the analysis address is the same saved result: nothing starts again.
    await page.reload();
    expect(page.url()).toBe(address);
    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    expect(starts()).toBe(1);
  });

  test('refreshing mid-analysis resumes without a second start request', async ({ page }) => {
    const starts = countStartRequests(page);
    // `develop` is a distinct commit, so this project never joins the main run
    // above; the 2.5 s download leaves time to reload mid-analysis.
    await page.goto('/?repo=mock/gitg-slow&ref=develop');
    await page.getByRole('button', { name: 'Analyze' }).click();

    await expect(page.getByRole('region', { name: 'Analysis progress' })).toBeVisible();
    expect(starts()).toBe(1);
    const address = page.url();
    const analysisId = new URL(address).pathname.split('/').at(-1);

    await page.reload();

    expect(page.url()).toBe(address);
    // The reloaded page reads the same stored analysis and reopens its stream.
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toBeVisible();
    expect(new URL(page.url()).pathname.split('/').at(-1)).toBe(analysisId);
    expect(starts()).toBe(1);

    // Let the run finish, then drop this one fixture so `progress.e2e.ts` (which
    // uses the same `develop` commit) always starts a fresh analysis.
    try {
      await page
        .getByRole('region', { name: 'Analysis summary' })
        .waitFor({ state: 'visible', timeout: 20_000 });
    } finally {
      if (analysisId !== undefined) await deleteAnalysis(analysisId);
    }
  });

  test('opens a saved result instantly without opening a live stream', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    let eventRequests = 0;
    page.on('request', (sent) => {
      if (sent.url().endsWith(`/api/v1/analyses/${analysis.id}/events`)) eventRequests += 1;
    });

    await page.goto(`/analyses/${analysis.id}`);

    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toHaveCount(0);
    await expect(
      page.getByText('This commit was already analyzed, so the saved result opened right away.'),
    ).toBeVisible();
    expect(eventRequests).toBe(0);
  });

  test('a deep link and its content survive a refresh', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    const first = await page.goto(`/analyses/${analysis.id}`);
    expect(first?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: analysis.repository.fullName })).toBeVisible();

    const refreshed = await page.reload();
    expect(refreshed?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: analysis.repository.fullName })).toBeVisible();
  });

  test('an unknown API path still answers with problem details', async ({ request }) => {
    const response = await request.get('/api/v1/definitely-not-a-route');

    expect(response.status()).toBe(404);
    expect(response.headers()['content-type']).toBe('application/problem+json');
    const body = (await response.json()) as { status: number; type: string; title: string };
    expect(body.status).toBe(404);
    // RFC 9457's standard type and status phrase for an unrecognised path.
    expect(body.type).toBe('about:blank');
    expect(body.title).toBe('Not Found');
  });
});
