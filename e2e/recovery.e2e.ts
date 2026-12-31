import { createHmac } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from '../server/test-helpers';
import { BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * Recovery, errors and private access, end to end against the real API.
 *
 * Lifecycle states the API cannot be asked to produce on demand come from two
 * controlled sources: the test-only `mock/gitg-*` scenarios (a slow download)
 * and rows written directly into the shared test database for failed,
 * cancelled and private scopes. Every private row is written with the same
 * `HMAC(secret, token)` scope the server checks, so the app is talking to the
 * real access rules, never a mocked one.
 */

const DATABASE_URL = resolveTestDatabaseUrl();
const HMAC_SECRET = 'e2e-hmac-secret-at-least-32-characters-long';
const PRIVATE_TOKEN = 'ghp_private_fixture_token_value';
const WRONG_TOKEN = 'ghp_wrong_token_value';
const REPOSITORY_NOT_FOUND = 'https://gitg.xyz/problems/repository-not-found';
const ANALYZE_QUOTA_EXCEEDED = 'https://gitg.xyz/problems/analyze-quota-exceeded';
const ANALYSIS_QUEUE_FULL = 'https://gitg.xyz/problems/analysis-queue-full';
const UPSTREAM_MARKER = 'upstream-secret-body';

interface Fixtures {
  readonly publicRunning: string;
  readonly privateRunning: string;
  readonly privateComplete: string;
  readonly privateExpired: string;
  readonly failed: string;
  readonly cancelled: string;
}

let fixtures: Fixtures;

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

function scopeFor(token: string): string {
  return createHmac('sha256', HMAC_SECRET).update(token).digest('hex');
}

async function insertRepository(client: Client, name: string, isPrivate: boolean): Promise<string> {
  const fullName = `fixture/${name}`;
  const result = await client.query<{ id: string }>(
    `insert into repositories (owner, name, full_name, private, metadata)
     values ('fixture', $1, $2, $3, $4::jsonb)
     returning id`,
    [name, fullName, isPrivate, JSON.stringify({ fullName })],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('the fixture insert returned no row');
  return row.id;
}

interface AnalysisSeed {
  readonly repositoryId: string;
  readonly commitSha: string;
  readonly scope: string;
  readonly status: 'running' | 'completed' | 'failed' | 'cancelled';
  readonly stage: string;
  readonly progress: number;
  readonly errorCode?: string | null;
  readonly expiresAt?: string | null;
  readonly completedAt?: string | null;
}

async function insertAnalysis(client: Client, seed: AnalysisSeed): Promise<string> {
  const result = await client.query<{ id: string }>(
    `insert into analyses
       (repository_id, commit_sha, ref, scope, analyzer_version, status, stage, progress,
        error_code, truncated, counts, packages, dependencies, diagnostics,
        expires_at, completed_at, started_at, updated_at)
     values
       ($1, $2, 'main', $3, 1, $4, $5, $6,
        $7, false,
        '{"files":3,"folders":1,"nodes":2,"edges":1}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
        $8::timestamptz, $9::timestamptz, now(), now())
     returning id`,
    [
      seed.repositoryId,
      seed.commitSha,
      seed.scope,
      seed.status,
      seed.stage,
      seed.progress,
      seed.errorCode ?? null,
      seed.expiresAt ?? null,
      seed.completedAt ?? null,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('the fixture insert returned no row');
  return row.id;
}

test.beforeAll(async () => {
  await withClient(async (client) => {
    // Idempotent: a rerun recreates the same controlled fixtures.
    await client.query("delete from repositories where owner = 'fixture'");
    // The progress fixtures are cached by (repository, commit, scope); clearing
    // only this suite's own scenario repository keeps reruns deterministic.
    await client.query(
      `delete from analyses
        where status in ('completed', 'failed', 'cancelled')
          and repository_id in (
            select id from repositories where owner = 'mock' and name = 'gitg-slow'
          )`,
    );

    const publicRunningRepo = await insertRepository(client, 'running', false);
    const privateRunningRepo = await insertRepository(client, 'private-running', true);
    const privateCompleteRepo = await insertRepository(client, 'private-complete', true);
    const privateExpiredRepo = await insertRepository(client, 'private-expired', true);
    const failedRepo = await insertRepository(client, 'failed', false);
    const cancelledRepo = await insertRepository(client, 'cancelled', false);

    fixtures = {
      publicRunning: await insertAnalysis(client, {
        repositoryId: publicRunningRepo,
        commitSha: 'f'.repeat(40),
        scope: 'public',
        status: 'running',
        stage: 'repository.parsing',
        progress: 35,
      }),
      privateRunning: await insertAnalysis(client, {
        repositoryId: privateRunningRepo,
        commitSha: 'a'.repeat(40),
        scope: scopeFor(PRIVATE_TOKEN),
        status: 'running',
        stage: 'repository.parsing',
        progress: 35,
      }),
      privateComplete: await insertAnalysis(client, {
        repositoryId: privateCompleteRepo,
        commitSha: 'b'.repeat(40),
        scope: scopeFor(PRIVATE_TOKEN),
        status: 'completed',
        stage: 'analysis.completed',
        progress: 100,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        completedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
      privateExpired: await insertAnalysis(client, {
        repositoryId: privateExpiredRepo,
        commitSha: 'c'.repeat(40),
        scope: scopeFor(PRIVATE_TOKEN),
        status: 'completed',
        stage: 'analysis.completed',
        progress: 100,
        expiresAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        completedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      }),
      failed: await insertAnalysis(client, {
        repositoryId: failedRepo,
        commitSha: 'd'.repeat(40),
        scope: 'public',
        status: 'failed',
        stage: 'analysis.failed',
        progress: 100,
        errorCode: 'ANALYSIS_TIMEOUT',
        completedAt: new Date().toISOString(),
      }),
      cancelled: await insertAnalysis(client, {
        repositoryId: cancelledRepo,
        commitSha: 'e'.repeat(40),
        scope: 'public',
        status: 'cancelled',
        stage: 'analysis.cancelled',
        progress: 40,
        completedAt: new Date().toISOString(),
      }),
    };
  });
});

test.afterAll(async () => {
  await withClient((client) => client.query("delete from repositories where owner = 'fixture'"));
});

function problemResponse(
  type: string,
  status: number,
  title: string,
  headers: Record<string, string> = {},
): { status: number; contentType: string; headers: Record<string, string>; body: string } {
  return {
    status,
    contentType: 'application/problem+json',
    headers,
    body: JSON.stringify({
      type,
      title,
      status,
      detail: UPSTREAM_MARKER,
      instance: '/api/v1/repositories/honojs/hono/analyze',
      requestId: 'recovery-fixture',
    }),
  };
}

/** Fills the entry form and presses Analyze. */
async function analyze(page: Page, repository: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Repository' }).fill(repository);
  await page.getByRole('button', { name: 'Analyze' }).click();
}

test.describe('stream recovery', () => {
  test('a dropped stream says it is reconnecting and the analysis still completes', async ({
    page,
  }) => {
    let eventRequests = 0;
    await page.route('**/api/v1/analyses/*/events', async (route) => {
      eventRequests += 1;
      if (eventRequests === 1) {
        await route.abort('failed');
        return;
      }
      await route.continue();
    });

    await page.goto('/?repo=mock/gitg-slow');
    await page.getByRole('button', { name: 'Analyze' }).click();

    const notice = page.getByRole('status').filter({ hasText: 'Reconnecting' });
    await expect(notice).toHaveText(
      'Reconnecting, attempt 1 of 3. The analysis keeps running in the background.',
      { timeout: 10_000 },
    );

    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible({
      timeout: 45_000,
    });
    expect(eventRequests).toBeGreaterThanOrEqual(2);
  });

  test('a stream that never recovers stops and retries by reading the analysis again', async ({
    page,
  }) => {
    // A controlled running row: unlike a real job it cannot finish while the
    // bounded retries run, so the stopped state is deterministic.
    const analysisId = fixtures.publicRunning;

    let refusing = true;
    await page.route('**/api/v1/analyses/*/events', async (route) => {
      if (!refusing) {
        await route.continue();
        return;
      }
      // A 200 that immediately ends after a 50 ms retry hint makes the
      // transport exhaust its bounded attempts quickly and deterministically.
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
        body: 'retry: 50\n\n',
      });
    });

    let storedReads = 0;
    page.on('request', (request_) => {
      if (
        request_.method() === 'GET' &&
        request_.url().endsWith(`/api/v1/analyses/${analysisId}`)
      ) {
        storedReads += 1;
      }
    });

    await page.goto(`/analyses/${analysisId}`);
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Live updates stopped' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByText(/The analysis may still be running in the background/),
    ).toBeVisible();

    const before = storedReads;
    refusing = false;
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(page.getByRole('heading', { name: 'Live updates stopped' })).toBeHidden();
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toBeVisible();
    await expect.poll(() => storedReads, { timeout: 5_000 }).toBeGreaterThan(before);
  });

  test('stops cleanly when both the stream and the stored analysis read fail transiently', async ({
    page,
  }) => {
    const analysisId = fixtures.publicRunning;
    let offline = true;
    let reads = 0;
    let abortedReads = 0;

    await page.route(`**/api/v1/analyses/${analysisId}`, async (route) => {
      reads += 1;
      if (reads === 1 || !offline) {
        await route.continue();
        return;
      }
      abortedReads += 1;
      await route.abort('failed');
    });

    await page.route('**/api/v1/analyses/*/events', async (route) => {
      if (!offline) {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
        body: 'retry: 50\n\n',
      });
    });

    await page.goto(`/analyses/${analysisId}`);
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Live updates stopped' })).toBeVisible({
      timeout: 15_000,
    });
    expect(abortedReads).toBeGreaterThanOrEqual(1);
    await expect(page.getByText('Updates stopped', { exact: true })).toBeVisible();
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();
    await expect(page.locator('.animate-spin')).toHaveCount(0);

    offline = false;
    const readsBeforeRetry = reads;
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(page.getByRole('heading', { name: 'Live updates stopped' })).toBeHidden();
    await expect(page.getByText('Analyzing', { exact: true })).toBeVisible();
    await expect.poll(() => reads, { timeout: 5_000 }).toBeGreaterThan(readsBeforeRetry);
  });
});

test.describe('stopped analyses', () => {
  test('a failed analysis explains itself and offers both next steps', async ({ page }) => {
    await page.goto(`/analyses/${fixtures.failed}`);

    await expect(page.getByRole('heading', { name: 'Analysis failed' })).toBeVisible();
    await expect(page.getByText(/took too long/)).toBeVisible();
    await expect(page.getByText('ANALYSIS_TIMEOUT')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Analyze again' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Change repository' })).toHaveAttribute(
      'href',
      '/',
    );
  });

  test('an accepted analysis already marked failed still shows the failure view', async ({
    page,
  }) => {
    // A 202 can carry a failed status; the screen must read it, not assume a
    // running analysis.
    await page.route('**/api/v1/repositories/*/*/analyze', (route) =>
      route.fulfill({
        status: 202,
        contentType: 'application/json',
        headers: { location: `/api/v1/analyses/${fixtures.failed}` },
        body: JSON.stringify({
          data: { analysisId: fixtures.failed, status: 'failed' },
          meta: { requestId: 'accepted-failed-fixture' },
        }),
      }),
    );

    await page.goto('/');
    await analyze(page, 'mock/gitg-fail-3');

    await expect(page).toHaveURL(new RegExp(`/analyses/${fixtures.failed}$`));
    await expect(page.getByRole('heading', { name: 'Analysis failed' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toHaveCount(0);
  });

  test('a cancelled analysis reads as cancelled, not failed or complete', async ({ page }) => {
    await page.goto(`/analyses/${fixtures.cancelled}`);

    await expect(page.getByRole('heading', { name: 'Analysis cancelled' })).toBeVisible();
    await expect(
      page.getByText('This analysis was cancelled, so no result was saved.'),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Analysis failed' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Analysis summary' })).toHaveCount(0);
  });
});

test.describe('start errors', () => {
  test('a missing or private repository opens the disclosure and focuses the token field', async ({
    page,
  }) => {
    await page.route('**/api/v1/repositories/honojs/hono/analyze', (route) =>
      route.fulfill(problemResponse(REPOSITORY_NOT_FOUND, 404, 'Not Found')),
    );

    await page.goto('/');
    await analyze(page, 'honojs/hono');

    const alert = page.locator('#repository-error');
    await expect(alert).toContainText('was not found');
    await expect(alert).not.toContainText(UPSTREAM_MARKER);
    await expect(page.locator('details').first()).toHaveAttribute('open', '');
    await expect(page.getByRole('textbox', { name: 'GitHub token' })).toBeFocused();
    await expect(page).toHaveURL(/\/$/);
  });

  test('a rate limit counts down from Retry-After and keeps Analyze disabled until it elapses', async ({
    page,
  }) => {
    await page.route('**/api/v1/repositories/honojs/hono/analyze', (route) =>
      route.fulfill(
        problemResponse(ANALYZE_QUOTA_EXCEEDED, 429, 'Analyze Quota Exceeded', {
          'retry-after': '2',
        }),
      ),
    );

    await page.goto('/');
    await analyze(page, 'honojs/hono');

    const message = page.locator('#repository-error');
    await expect(message).toContainText('Try again in 2 seconds');
    await expect(message).not.toContainText(UPSTREAM_MARKER);
    await expect(page.getByRole('button', { name: 'Analyze' })).toBeDisabled();
    await expect(message).toContainText('Try again in 1 second', { timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Analyze' })).toBeEnabled({ timeout: 6_000 });
    await expect(message).toContainText('The wait is over. Try again.');
  });

  test('choosing an example during a rate limit keeps the countdown and Analyze disabled', async ({
    page,
  }) => {
    await page.route('**/api/v1/repositories/honojs/hono/analyze', (route) =>
      route.fulfill(
        problemResponse(ANALYZE_QUOTA_EXCEEDED, 429, 'Analyze Quota Exceeded', {
          'retry-after': '30',
        }),
      ),
    );

    await page.goto('/');
    await analyze(page, 'honojs/hono');
    const message = page.locator('#repository-error');
    await expect(message).toContainText('Try again in');

    await page.getByRole('button', { name: 'colinhacks/zod' }).click();
    await expect(page.getByRole('textbox', { name: 'Repository' })).toHaveValue('colinhacks/zod');
    await expect(message).toContainText('Try again in');
    await expect(page.getByRole('button', { name: 'Analyze' })).toBeDisabled();
  });

  test('a full queue is explained as temporary without raw server text', async ({ page }) => {
    await page.route('**/api/v1/repositories/honojs/hono/analyze', (route) =>
      route.fulfill(
        problemResponse(ANALYSIS_QUEUE_FULL, 503, 'Analysis Queue Full', {
          'retry-after': '30',
        }),
      ),
    );

    await page.goto('/');
    await analyze(page, 'honojs/hono');

    const message = page.locator('#repository-error');
    await expect(message).toContainText('queue is full');
    await expect(message).toContainText('temporary');
    await expect(message).not.toContainText(UPSTREAM_MARKER);
  });
});

test.describe('private access and the neutral unavailable page', () => {
  test('unknown, expired and wrong-token analyses show one identical page', async ({ page }) => {
    await page.goto('/analyses/00000000-0000-4000-8000-000000000001');
    const unknown = page.getByRole('region', { name: 'Analysis unavailable' });
    await expect(unknown.getByRole('heading', { name: 'Analysis unavailable' })).toBeVisible();
    const unknownText = await unknown.textContent();

    await page.goto(`/analyses/${fixtures.privateExpired}`);
    const expired = page.getByRole('region', { name: 'Analysis unavailable' });
    await expect(expired.getByRole('heading', { name: 'Analysis unavailable' })).toBeVisible();
    expect(await expired.textContent()).toBe(unknownText);

    await page.goto(`/analyses/${fixtures.privateComplete}`);
    const wrong = page.getByRole('region', { name: 'Analysis unavailable' });
    await expect(wrong.getByRole('heading', { name: 'Analysis unavailable' })).toBeVisible();
    await wrong.getByRole('textbox', { name: 'GitHub token' }).fill(WRONG_TOKEN);
    // The wrong token is sent with the analysis read, and the server refuses it.
    const refused = page.waitForResponse(
      (response) =>
        response.url().includes(`/api/v1/analyses/${fixtures.privateComplete}`) &&
        response.request().headers()['x-github-token'] === WRONG_TOKEN,
    );
    await wrong.getByRole('button', { name: 'Use token' }).click();
    expect((await refused).status()).toBe(404);
    await expect(wrong.getByRole('button', { name: 'Use token' })).toBeVisible();
    await expect(wrong.getByRole('heading', { name: 'Analysis unavailable' })).toBeVisible();
    expect(await wrong.textContent()).toBe(unknownText);
  });

  test('the right token reopens a private result, and a refresh asks for it again', async ({
    page,
  }) => {
    await page.goto(`/analyses/${fixtures.privateComplete}`);
    const region = page.getByRole('region', { name: 'Analysis unavailable' });
    await region.getByRole('textbox', { name: 'GitHub token' }).fill(PRIVATE_TOKEN);
    await region.getByRole('button', { name: 'Use token' }).click();

    await expect(page.getByRole('main', { name: 'Analysis summary' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'fixture/private-complete' })).toBeVisible();
    expect(page.url()).not.toContain(PRIVATE_TOKEN);
    const storage = await page.evaluate(() =>
      JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
    );
    expect(storage).not.toContain(PRIVATE_TOKEN);

    // A refresh clears the in-memory token, so the private result asks again.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Analysis unavailable' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Use token' })).toBeVisible();
    await expect(page.getByText('fixture/private-complete')).toHaveCount(0);
  });

  test('changing the token mid-analysis leaves no data from the old credential on screen', async ({
    page,
  }) => {
    const analysisId = fixtures.privateRunning;
    let wrongTokenPhase = false;

    await page.route(`**/api/v1/analyses/${analysisId}`, async (route) => {
      const token = route.request().headers()['x-github-token'];
      if (wrongTokenPhase && token === WRONG_TOKEN) {
        // Deliberately late: the old credential's result must not come back.
        await new Promise((resolve) => setTimeout(resolve, 700));
        await route.fulfill(problemResponse(REPOSITORY_NOT_FOUND, 404, 'Not Found'));
        return;
      }
      await route.continue();
    });

    await page.goto(`/analyses/${analysisId}`);
    const unavailable = page.getByRole('region', { name: 'Analysis unavailable' });
    await unavailable.getByRole('textbox', { name: 'GitHub token' }).fill(PRIVATE_TOKEN);
    await unavailable.getByRole('button', { name: 'Use token' }).click();

    const progress = page.getByRole('region', { name: 'Analysis progress' });
    await expect(progress).toBeVisible();
    await expect(progress.getByText('fixture/private-running')).toBeVisible();

    wrongTokenPhase = true;
    await progress.getByText('Change token').click();
    await progress.getByRole('textbox', { name: 'GitHub token' }).fill(WRONG_TOKEN);
    await progress.getByRole('button', { name: 'Use token' }).click();

    // The old credential's repository label is gone before the late 404 lands,
    // and the neutral page is the only thing left when it does.
    await expect(page.getByText('fixture/private-running')).toBeHidden({ timeout: 5_000 });
    await expect(page.getByRole('heading', { name: 'Analysis unavailable' })).toBeVisible();
    await expect(page.getByText('fixture/private-running')).toBeHidden();
  });
});

/** Guards the neutral page's copy: it must never name the repository or leak scope. */
test('the unavailable page never names a repository or shows a token', async ({ page }) => {
  await page.goto(`/analyses/${fixtures.privateComplete}`);

  const text = await page.getByRole('region', { name: 'Analysis unavailable' }).textContent();
  expect(text).not.toContain('fixture/private-complete');
  expect(text).not.toContain(PRIVATE_TOKEN);
});
