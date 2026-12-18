import { expect, type Page, test } from '@playwright/test';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from '../server/test-helpers';

/**
 * Live progress: starting through the form, watching the server's stages, and
 * resuming an open analysis after a refresh without starting it again.
 *
 * `mock/gitg-slow` is the deterministic `mock/gitg` fixture with a short
 * download delay, served only because the e2e server enables the test-only
 * lifecycle scenarios. It gives the screen time to show a real stage.
 */

const STAGES = ['Fetching repository', 'Parsing sources', 'Building graph'];

declare global {
  interface Window {
    __progressLog?: string[];
  }
}

/**
 * A finished analysis is served from cache, so a rerun would open the summary
 * instead of a fresh progress screen. Clearing only this file's own scenario
 * repository (`mock/gitg-slow`) keeps a rerun deterministic without touching
 * rows other suites or a live analysis rely on.
 */
test.beforeAll(async () => {
  const client = new Client({
    connectionString: resolveTestDatabaseUrl(),
  });
  try {
    await client.connect();
    await client.query(
      `DELETE FROM analyses
       WHERE status IN ('completed', 'failed', 'cancelled')
         AND repository_id IN (
           SELECT id FROM repositories WHERE owner = 'mock' AND name = 'gitg-slow'
         )`,
    );
  } catch {
    // A missing database is the harness's problem; the test then reports the
    // cache hit through its own assertions.
  } finally {
    await client.end().catch(() => undefined);
  }
});

/** Records every distinct live-region label the screen shows. */
async function recordStageChanges(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__progressLog = [];
    const record = (): void => {
      const region = document.querySelector('[aria-live="polite"]');
      const text = region?.textContent?.trim() ?? '';
      if (text.length === 0) return;
      const log = window.__progressLog;
      if (log !== undefined && log[log.length - 1] !== text) log.push(text);
    };
    const start = (): void => {
      new MutationObserver(record).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    };
    if (document.body === null) document.addEventListener('DOMContentLoaded', start);
    else start();
  });
}

function stageIndex(label: string): number {
  const name = label.split(' · ')[0] ?? '';
  return STAGES.indexOf(name);
}

test.describe('analysis progress', () => {
  test('starts an analysis and watches the stages reach the completed view', async ({ page }) => {
    await recordStageChanges(page);
    await page.goto('/?repo=mock/gitg-slow');

    await page.getByRole('button', { name: 'Analyze' }).click();

    // The address changes to the analysis and the live screen appears.
    await expect(page).toHaveURL(/\/analyses\/[0-9a-f-]+$/);
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toBeVisible();
    await expect(page.getByText('mock/gitg-slow')).toBeVisible();

    const stages = page.getByRole('listitem');
    await expect(stages).toHaveCount(3);
    for (const [index, stage] of STAGES.entries()) {
      await expect(stages.nth(index)).toContainText(stage);
    }

    // It hands over to the summary view when the stored analysis says completed.
    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible({
      timeout: 45_000,
    });
    await expect(page.getByRole('heading', { name: 'mock/gitg-slow' })).toBeVisible();

    const log = (await page.evaluate(() => window.__progressLog ?? [])) as string[];
    const indexes = log.map(stageIndex).filter((index) => index >= 0);
    expect(indexes.length).toBeGreaterThan(0);
    expect(indexes).toEqual([...indexes].sort((left, right) => left - right));
    expect(indexes[0]).toBe(0);
  });

  test('refreshing mid-analysis resumes without a second start request', async ({ page }) => {
    let starts = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().includes('/analyze')) starts += 1;
    });
    // A Revision the first test never analyzes, so this is never a cache hit.
    await page.goto('/?repo=mock/gitg-slow&ref=develop');
    await page.getByRole('button', { name: 'Analyze' }).click();
    await expect(page.getByRole('region', { name: 'Analysis progress' })).toBeVisible();
    expect(starts).toBe(1);
    const address = page.url();

    const reopened = page.waitForRequest((sent) => /\/analyses\/[^/]+\/events/.test(sent.url()));
    await page.reload();
    await reopened;

    // The same address reads the stored analysis and reopens the stream; it
    // never creates a second analysis.
    expect(page.url()).toBe(address);
    await expect(page.getByRole('region', { name: /Analysis (progress|summary)/ })).toBeVisible();
    await page.waitForTimeout(500);
    expect(starts).toBe(1);
  });

  test('shows the running screen in both themes at this viewport', async ({ page }) => {
    // A fixed running analysis, so the layout check is deterministic and does
    // not depend on how fast the mock fixture finishes.
    const analysisId = '11111111-2222-4333-8444-555555555555';
    await page.route('**/api/v1/analyses/*/events', (route) =>
      route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
        body: [
          'id: 3',
          'event: repository.parsing',
          'data: {"analysisId":"a","timestamp":"t","stage":"repository.parsing","progress":30}',
          '',
          '',
        ].join('\n'),
      }),
    );
    await page.route(`**/api/v1/analyses/${analysisId}`, (route) =>
      route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          data: {
            id: analysisId,
            repository: { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' },
            commitSha: '3f9c1ae5b1a4c9d2e7f8a0b1c2d3e4f5a6b7c8d9',
            ref: 'main',
            status: 'running',
            stage: 'repository.parsing',
            progress: 30,
            errorCode: null,
            truncated: false,
            counts: null,
            packages: null,
            dependencies: null,
            diagnostics: null,
            createdAt: '2026-12-11T00:00:00.000Z',
            updatedAt: '2026-12-11T00:00:01.000Z',
            startedAt: '2026-12-11T00:00:01.000Z',
            completedAt: null,
          },
          meta: { requestId: 'r' },
        }),
      }),
    );

    await page.goto(`/analyses/${analysisId}`);
    const progress = page.getByRole('region', { name: 'Analysis progress' });
    await expect(progress).toBeVisible();
    await expect(progress.getByText('mock/gitg')).toBeVisible();
    await expect(progress.getByText('main @ 3f9c1ae')).toBeVisible();
    await expect(progress.getByRole('listitem')).toHaveCount(3);
    await expect(progress.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '30');
    await expect(progress.getByText('You can leave this page')).toBeVisible();
    await expect(progress.getByText('Private repositories')).toBeVisible();

    for (const theme of ['dark', 'light']) {
      const current = await page.locator('html').getAttribute('data-theme');
      if (current !== theme) await page.getByRole('button', { name: /^(Light|Dark)/ }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});
