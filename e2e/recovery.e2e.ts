import { createHmac } from 'node:crypto';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from '../server/test-helpers';
import { growButton, repositoryField, title, views } from './helpers';

/**
 * Recovery, errors and private access, end to end against the real API.
 *
 * Lifecycle states the API cannot be asked to produce on demand come from two
 * controlled sources: the test-only `mock/gitg-*` scenarios (a slow download)
 * and rows written directly into the shared test database for failed,
 * cancelled and private scopes. Every private row is written with the same
 * `HMAC(secret, token)` scope the server checks, so the app is talking to the
 * real access rules, never a mocked one. What each message says is tested with
 * stubs in `bloom-home`.
 */

const DATABASE_URL = resolveTestDatabaseUrl();
const HMAC_SECRET = 'e2e-hmac-secret-at-least-32-characters-long';
const PRIVATE_TOKEN = 'ghp_private_fixture_token_value';
const WRONG_TOKEN = 'ghp_wrong_token_value';

interface Fixtures {
  readonly publicRunning: string;
  readonly privateRunning: string;
  readonly privateComplete: string;
  readonly privateExpired: string;
  readonly failed: string;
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
    };
  });
});

test.afterAll(async () => {
  await withClient((client) => client.query("delete from repositories where owner = 'fixture'"));
});

const main = (page: Page): Locator => page.getByRole('main');

/** Enters a token on a message that asks for one. */
async function enterToken(page: Page, token: string): Promise<void> {
  await main(page).getByRole('textbox', { name: 'GitHub token' }).fill(token);
  await main(page).getByRole('button', { name: 'Use token' }).click();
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
    await growButton(page).click();

    const notice = page.getByRole('status').filter({ hasText: 'Reconnecting' });
    await expect(notice).toHaveText(
      'Reconnecting, attempt 1 of 3. The analysis keeps running in the background.',
      { timeout: 10_000 },
    );

    await expect(views(page)).toBeVisible({ timeout: 45_000 });
    expect(eventRequests).toBeGreaterThanOrEqual(2);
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
    await expect(title(page)).toHaveText('Live updates stopped', { timeout: 15_000 });
    expect(abortedReads).toBeGreaterThanOrEqual(1);
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();

    offline = false;
    const readsBeforeRetry = reads;
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(title(page)).toHaveText('Analyzing running');
    await expect(page.getByText('In progress', { exact: true })).toBeVisible();
    await expect.poll(() => reads, { timeout: 5_000 }).toBeGreaterThan(readsBeforeRetry);
  });
});

test('an accepted analysis already marked failed still shows the failure', async ({ page }) => {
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
  await repositoryField(page).fill('mock/gitg-fail-3');
  await growButton(page).click();

  await expect(page).toHaveURL(new RegExp(`/analyses/${fixtures.failed}$`));
  await expect(title(page)).toHaveText('This analysis failed');
  await expect(main(page)).toContainText('took too long');
  await expect(page.getByRole('progressbar')).toHaveCount(0);
});

test.describe('private access', () => {
  test('unknown, expired and private analyses show one identical page, also with a wrong token', async ({
    page,
  }) => {
    const seen: { readonly before: string | null; readonly after: string | null }[] = [];
    for (const analysisId of [
      '00000000-0000-4000-8000-000000000001',
      fixtures.privateExpired,
      fixtures.privateComplete,
    ]) {
      await page.goto(`/analyses/${analysisId}`);
      await expect(title(page)).toHaveText('This result isn’t available');
      const before = await main(page).textContent();

      // The wrong token is sent with the analysis read, and the server refuses it.
      const refused = page.waitForResponse(
        (response) =>
          response.url().includes(`/api/v1/analyses/${analysisId}`) &&
          response.request().headers()['x-github-token'] === WRONG_TOKEN,
      );
      await enterToken(page, WRONG_TOKEN);
      expect((await refused).status()).toBe(404);
      await expect(page.getByRole('alert')).toContainText('can’t open it either');
      seen.push({ before, after: await main(page).textContent() });
    }
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    expect(JSON.stringify(seen)).not.toMatch(/fixture|private-complete|ghp_/);
  });

  test('the right token reopens a private result, and a refresh asks for it again', async ({
    page,
  }) => {
    await page.goto(`/analyses/${fixtures.privateComplete}`);
    await enterToken(page, PRIVATE_TOKEN);

    await expect(title(page)).toHaveText('fixture/private-complete');
    await expect(views(page)).toBeVisible();
    expect(page.url()).not.toContain(PRIVATE_TOKEN);
    const storage = await page.evaluate(() =>
      JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
    );
    expect(storage).not.toContain(PRIVATE_TOKEN);

    // A refresh clears the in-memory token, so the private result asks again.
    await page.reload();
    await expect(title(page)).toHaveText('This result isn’t available');
    await expect(page.getByRole('button', { name: 'Use token' })).toBeVisible();
    await expect(page.getByText('fixture/private-complete')).toHaveCount(0);
  });

  test('changing the token mid-analysis leaves no data from the old credential on screen', async ({
    page,
  }) => {
    const analysisId = fixtures.privateRunning;
    const late = Promise.withResolvers<void>();
    await page.route(`**/api/v1/analyses/${analysisId}`, async (route) => {
      if (route.request().headers()['x-github-token'] === WRONG_TOKEN) {
        // Waits until the test lets it go: the old credential's result must be gone before that.
        await late.promise;
      }
      await route.continue();
    });

    await page.goto(`/analyses/${analysisId}`);
    await enterToken(page, PRIVATE_TOKEN);
    await expect(title(page)).toHaveText('Analyzing private-running');

    await page.getByText('Is it private? Change the token').click();
    await enterToken(page, WRONG_TOKEN);

    // The old credential's repository is gone before the late 404 lands, and the
    // neutral page is the only thing left when it does.
    await expect(page.getByRole('status')).toHaveText('Loading the analysis…');
    await expect(page.getByText('private-running')).toHaveCount(0);
    late.resolve();
    await expect(title(page)).toHaveText('This result isn’t available');
    await expect(page.getByText('private-running')).toHaveCount(0);
  });
});
