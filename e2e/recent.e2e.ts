import type { Locator } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from '../server/test-helpers';
import { BEFORE_BLOOM, startAnalysis, waitForAnalysis } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * The recent list on the entry screen. Data states (newest first, opening a
 * saved result, Show more, private hidden) run against the real API and the
 * `gitg_test` database; loading, empty and error states use controlled
 * responses so they stay deterministic on that shared database.
 */

const DATABASE_URL = resolveTestDatabaseUrl();

/** Matches `RECENT_PAGE_SIZE` in `src/modules/recent/lib/format.ts` without importing React in Playwright. */
const RECENT_PAGE_SIZE = 6;

/** Every fixture owner starts with this, so cleanup only ever touches our rows. */
const SEED_PREFIX = `recent-${process.pid}-`;
const SEED_OWNER = `${SEED_PREFIX}owner`;

interface SeedInput {
  readonly name: string;
  /** Milliseconds from now; later values sort above earlier ones. */
  readonly completedInMs: number;
  readonly commitSha?: string;
  readonly isPrivate?: boolean;
}

/**
 * Writes one repository with a completed analysis the way the analysis service
 * would, so the real list endpoint serves it. A private fixture is the only way
 * to prove the list hides it: the offline mock client only serves public
 * repositories.
 */
async function seedCompleted(client: Client, owner: string, input: SeedInput): Promise<void> {
  const fullName = `${owner}/${input.name}`;
  const repository = await client.query<{ id: string }>(
    `INSERT INTO repositories (owner, name, full_name, private, metadata)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (owner, name) DO UPDATE SET private = EXCLUDED.private
     RETURNING id`,
    [
      owner,
      input.name,
      fullName,
      input.isPrivate ?? false,
      JSON.stringify({
        fullName,
        url: `https://github.com/${fullName}`,
        description: `${fullName} seeded for the recent-list test`,
        defaultBranch: 'main',
        stars: 0,
        forks: 0,
        language: null,
        topics: [],
        license: null,
        createdAt: '2023-01-01T00:00:00Z',
        updatedAt: '2023-01-01T00:00:00Z',
      }),
    ],
  );
  const repositoryId = repository.rows[0]?.id;
  if (repositoryId === undefined) throw new Error('seeding a repository returned no id');

  await client.query(
    `INSERT INTO analyses
       (repository_id, commit_sha, ref, scope, analyzer_version, status, stage, progress, completed_at)
     VALUES ($1, $2, 'main', 'public', 1, 'completed', 'analysis.completed', 100, $3)`,
    [
      repositoryId,
      (input.commitSha ?? 'f'.repeat(40)).slice(0, 40),
      new Date(Date.now() + input.completedInMs),
    ],
  );
}

/** A row locator by its accessible name: the repository name, then its details. */
function row(list: Locator, fullName: string): Locator {
  return list.getByRole('link', { name: new RegExp(`^${fullName}\\s`) });
}

async function cleanup(client: Client): Promise<void> {
  await client.query(`DELETE FROM repositories WHERE owner LIKE $1`, [`${SEED_PREFIX}%`]);
}

test.describe('recently analyzed list', () => {
  test('lists completed analyses newest first and opens one without starting anything', async ({
    page,
  }) => {
    const client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    try {
      const older = `${SEED_PREFIX}older`;
      const newer = `${SEED_PREFIX}newer`;
      await seedCompleted(client, SEED_OWNER, {
        name: older,
        completedInMs: 5 * 60_000,
        commitSha: 'a'.repeat(40),
      });
      await seedCompleted(client, SEED_OWNER, {
        name: newer,
        completedInMs: 10 * 60_000,
        commitSha: 'b'.repeat(40),
      });

      const startRequests: string[] = [];
      page.on('request', (sent) => {
        if (sent.method() === 'POST' && sent.url().includes('/analyze')) {
          startRequests.push(sent.url());
        }
      });

      await page.goto('/');
      const list = page.getByRole('region', { name: 'Recently analyzed' });
      await expect(list).toBeVisible();
      await expect(
        list.getByText('Public repositories with a saved result only.', { exact: false }),
      ).toBeVisible();

      const newerRow = row(list, `${SEED_OWNER}/${newer}`);
      const olderRow = row(list, `${SEED_OWNER}/${older}`);
      await expect(newerRow).toBeVisible();
      await expect(olderRow).toBeVisible();
      await expect(newerRow).toContainText('main · bbbbbbb');

      // Newest first: the server's order is the list's order, read from the DOM.
      const listedOrder = await list
        .getByRole('link')
        .evaluateAll((links) => links.map((link) => link.textContent ?? ''));
      const newerIndex = listedOrder.findIndex((text) => text.startsWith(`${SEED_OWNER}/${newer}`));
      const olderIndex = listedOrder.findIndex((text) => text.startsWith(`${SEED_OWNER}/${older}`));
      expect(newerIndex).toBeGreaterThanOrEqual(0);
      expect(newerIndex).toBeLessThan(olderIndex);

      await newerRow.click();
      await expect(page).toHaveURL(`/${SEED_OWNER}/${newer}`);
      await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
      await expect(page.getByRole('heading', { name: `${SEED_OWNER}/${newer}` })).toBeVisible();

      expect(startRequests).toEqual([]);
    } finally {
      await cleanup(client);
      await client.end();
    }
  });

  test('opens the latest completed mock/gitg analysis from the list', async ({ page, request }) => {
    const { analysisId } = await startAnalysis(request);
    await waitForAnalysis(request, analysisId);

    // Other suites also leave completed mock/gitg analyses behind, so ask the
    // API which one is the latest instead of assuming it is this test's own.
    const listed = await request.get('/api/v1/repositories?limit=100');
    const body = (await listed.json()) as {
      data: {
        owner: string;
        name: string;
        latestAnalysis: { id: string; ref: string; commitSha: string };
      }[];
    };
    const latest = body.data.find((item) => item.owner === 'mock' && item.name === 'gitg');
    expect(latest).toBeDefined();
    if (latest === undefined) return;
    const latestId = latest.latestAnalysis.id;
    const shortSha = latest.latestAnalysis.commitSha.slice(0, 7);

    await page.goto('/');
    const list = page.getByRole('region', { name: 'Recently analyzed' });
    const analysisResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === `/api/v1/analyses/${latestId}` &&
        response.status() === 200,
    );
    await row(list, 'mock/gitg').click();

    await expect(page).toHaveURL((url) => url.pathname === '/mock/gitg');
    await analysisResponse;
    const summary = page.getByRole('region', { name: 'Analysis summary' });
    await expect(summary).toBeVisible();
    await expect(summary).toContainText(shortSha);
  });

  test('shows a loading placeholder while the first page is in flight', async ({ page }) => {
    const gate = Promise.withResolvers<void>();
    await page.route('**/api/v1/repositories?**', async (route) => {
      await gate.promise;
      await route.continue();
    });

    await page.goto('/');
    const list = page.getByRole('region', { name: 'Recently analyzed' });
    const placeholder = list.locator('[aria-busy="true"]');
    await expect(placeholder).toBeVisible();

    gate.resolve();
    await expect(placeholder).toBeHidden();
  });

  test('shows a helpful empty state when nothing has been analyzed', async ({ page }) => {
    await page.route('**/api/v1/repositories?**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [], meta: { requestId: 'empty-fixture', nextCursor: null } }),
      });
    });

    await page.goto('/');
    await expect(page.getByText('No public repository has a saved analysis yet.')).toBeVisible();
  });

  test('shows a retryable error state and recovers on Try again', async ({ page }) => {
    let failing = true;
    await page.route('**/api/v1/repositories?**', async (route) => {
      if (!failing) {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'https://gitg.xyz/problems/unavailable',
          title: 'Service Unavailable',
          status: 503,
          detail: 'upstream-secret-body',
          instance: '/api/v1/repositories',
          requestId: 'error-fixture',
        }),
      });
    });

    await page.goto('/');
    const list = page.getByRole('region', { name: 'Recently analyzed' });
    const alert = list.getByRole('alert');
    await expect(alert).toHaveText('Recent analyses could not be loaded.');
    await expect(alert).not.toContainText('upstream-secret-body');

    failing = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(alert).toBeHidden();
  });

  test('follows the cursor with Show more', async ({ page }) => {
    const client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    const names = Array.from(
      { length: RECENT_PAGE_SIZE + 1 },
      (_, index) => `${SEED_PREFIX}more-${index}`,
    );
    const pageOwner = `${SEED_PREFIX}page`;
    try {
      for (const [index, name] of names.entries()) {
        await seedCompleted(client, pageOwner, {
          name,
          // A day ahead, so no real analysis can displace them from page one.
          completedInMs: 86_400_000 - index * 60_000,
          commitSha: String(index % 10).repeat(40),
        });
      }

      const cursorRequests: string[] = [];
      page.on('request', (sent) => {
        if (sent.url().includes('/api/v1/repositories?') && sent.url().includes('cursor=')) {
          cursorRequests.push(sent.url());
        }
      });

      await page.goto('/');
      const list = page.getByRole('region', { name: 'Recently analyzed' });
      await expect(row(list, `${pageOwner}/${names[0]}`)).toBeVisible();
      await expect(row(list, `${pageOwner}/${names[RECENT_PAGE_SIZE - 1]}`)).toBeVisible();
      const lastRow = row(list, `${pageOwner}/${names[RECENT_PAGE_SIZE]}`);
      await expect(lastRow).toBeHidden();

      await page.getByRole('button', { name: 'Show more' }).click();
      await expect(lastRow).toBeVisible();
      await expect(page.getByRole('button', { name: 'Show more' })).toBeHidden();
      expect(cursorRequests).toHaveLength(1);
    } finally {
      await cleanup(client);
      await client.end();
    }
  });

  test('keeps the loaded rows and says so when a later page fails', async ({ page }) => {
    const client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    const names = Array.from(
      { length: RECENT_PAGE_SIZE + 1 },
      (_, index) => `${SEED_PREFIX}fail-${index}`,
    );
    const pageOwner = `${SEED_PREFIX}failpage`;
    try {
      for (const [index, name] of names.entries()) {
        await seedCompleted(client, pageOwner, {
          name,
          completedInMs: 86_400_000 - index * 60_000,
          commitSha: String(index % 10).repeat(40),
        });
      }

      await page.route('**/api/v1/repositories?*cursor=*', async (route) => {
        await route.fulfill({
          status: 500,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Internal Server Error',
            status: 500,
            detail: 'upstream-secret-body',
            instance: '/api/v1/repositories',
            requestId: 'page-two-fixture',
          }),
        });
      });

      await page.goto('/');
      const list = page.getByRole('region', { name: 'Recently analyzed' });
      await expect(row(list, `${pageOwner}/${names[0]}`)).toBeVisible();

      await page.getByRole('button', { name: 'Show more' }).click();
      await expect(list.getByRole('alert')).toHaveText('Could not load more.');
      // The first page stays on screen and the button can try again.
      await expect(row(list, `${pageOwner}/${names[0]}`)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Show more' })).toBeVisible();
      await expect(list).not.toContainText('upstream-secret-body');
    } finally {
      await cleanup(client);
      await client.end();
    }
  });
  test('never lists a private analysis', async ({ page }) => {
    const client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    const secret = `${SEED_PREFIX}secret`;
    const visible = `${SEED_PREFIX}public`;
    try {
      await seedCompleted(client, SEED_OWNER, {
        name: secret,
        completedInMs: 30 * 60_000,
        isPrivate: true,
      });
      await seedCompleted(client, SEED_OWNER, {
        name: visible,
        completedInMs: 20 * 60_000,
      });

      await page.goto('/');
      const list = page.getByRole('region', { name: 'Recently analyzed' });
      await expect(row(list, `${SEED_OWNER}/${visible}`)).toBeVisible();
      await expect(page.getByText(secret)).toHaveCount(0);
    } finally {
      await cleanup(client);
      await client.end();
    }
  });

  test('is fully keyboard operable', async ({ page }) => {
    const client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    const name = `${SEED_PREFIX}keyboard`;
    try {
      await seedCompleted(client, SEED_OWNER, {
        name,
        completedInMs: 45 * 60_000,
        commitSha: 'c'.repeat(40),
      });

      await page.goto('/');
      const link = row(
        page.getByRole('region', { name: 'Recently analyzed' }),
        `${SEED_OWNER}/${name}`,
      );
      await expect(link).toBeVisible();

      let focused = false;
      for (let step = 0; step < 40 && !focused; step += 1) {
        await page.keyboard.press('Tab');
        focused = await link.evaluate((element) => element === document.activeElement);
      }
      expect(focused).toBe(true);

      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(`/${SEED_OWNER}/${name}`);
      await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    } finally {
      await cleanup(client);
      await client.end();
    }
  });

  test('fits both themes without horizontal overflow', async ({ page }) => {
    const client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    const longName = `${SEED_PREFIX}${'a-very-long-repository-name-'.repeat(3)}`;
    try {
      await seedCompleted(client, SEED_OWNER, {
        name: longName,
        completedInMs: 60_000,
        commitSha: 'd'.repeat(40),
      });
      await seedCompleted(client, SEED_OWNER, {
        name: `${SEED_PREFIX}short`,
        completedInMs: 30_000,
      });

      await page.goto('/');
      await page.evaluate(() => localStorage.setItem('gitg-theme', 'light'));
      await page.reload();
      const list = page.getByRole('region', { name: 'Recently analyzed' });
      await expect(row(list, `${SEED_OWNER}/${longName}`)).toBeVisible();

      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((value) => localStorage.setItem('gitg-theme', value), theme);
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(row(list, `${SEED_OWNER}/${longName}`)).toBeVisible();

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);

        await expect(list.getByRole('link').first()).toHaveCSS('min-height', '44px');
      }
    } finally {
      await cleanup(client);
      await client.end();
    }
  });
});
