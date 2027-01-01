import { expect, type Page, test } from '@playwright/test';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from '../server/test-helpers';
import {
  analyzeMockRepository,
  forgetSlowRepository,
  growButton,
  picture,
  repositoryField,
  title,
  views,
} from './helpers';

/**
 * The whole journey, browser-driven against the real API and the stored
 * analysis. Each test here crosses screens that have their own focused suites;
 * these assertions cover the wiring between them (addresses, start requests,
 * and the hand-over from progress to the flowers) rather than repeating the detail.
 *
 * `mock/gitg-slow` is the `mock/gitg` fixture with a short download delay, which
 * gives the progress screen time to show a real stage.
 */

const ANALYZE_URL = /\/api\/v1\/repositories\/[^/]+\/[^/]+\/analyze$/;
const STAGES = ['Fetching repository', 'Parsing sources', 'Building graph'];

declare global {
  interface Window {
    __progressLog?: string[];
    __documentSentinel?: boolean;
  }
}

// A rerun would open the stored result instead of a fresh progress screen.
test.beforeAll(forgetSlowRepository);

function countStartRequests(page: Page): () => number {
  let starts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && ANALYZE_URL.test(request.url())) starts += 1;
  });
  return () => starts;
}

/** Records every distinct stage the progress screen announces. */
async function recordStageChanges(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__progressLog = [];
    const record = (): void => {
      const text = document.querySelector('p[aria-live="polite"]')?.textContent?.trim() ?? '';
      const log = window.__progressLog;
      if (text !== '' && log !== undefined && log.at(-1) !== text) log.push(text);
    };
    document.addEventListener('DOMContentLoaded', () => {
      new MutationObserver(record).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
  });
}

/**
 * Removes this suite's own `mock/gitg-slow` run once it settles, so a later
 * suite that analyses the same commit never joins a cached result. The job has
 * finished by then, so nothing recreates the row.
 */
async function deleteAnalysis(analysisId: string): Promise<void> {
  const client = new Client({ connectionString: resolveTestDatabaseUrl() });
  await client.connect();
  try {
    await client.query('DELETE FROM analyses WHERE id = $1', [analysisId]);
  } finally {
    await client.end();
  }
}

test.describe('end-to-end journeys', () => {
  test('goes from the form through every stage to the flowers, and survives a refresh', async ({
    page,
  }) => {
    const starts = countStartRequests(page);
    await recordStageChanges(page);
    await page.goto('/');
    await repositoryField(page).fill('mock/gitg-slow');
    await growButton(page).click();

    // The run gets its own address before the result is ready.
    await expect(page).toHaveURL(/\/analyses\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('progressbar', { name: 'Analysis progress' })).toBeVisible();

    await expect(views(page)).toBeVisible({ timeout: 45_000 });
    await expect(picture(page)).toBeVisible();
    await expect(page).toHaveURL('/mock/gitg-slow');
    expect(starts()).toBe(1);

    // A slow browser can skip a short stage, so only the order is certain here. That the
    // server reports every stage is tested in `server/modules/analyses/tests`.
    const log = await page.evaluate(() => window.__progressLog ?? []);
    const order = log
      .map((label) => STAGES.indexOf(label.split(', ')[0] ?? ''))
      .filter((index) => index >= 0);
    expect(order[0]).toBe(0);
    expect(order).toEqual([...order].sort((left, right) => left - right));

    // A refresh at the repository address is the same saved result: nothing starts again.
    await page.reload();
    await expect(page).toHaveURL('/mock/gitg-slow');
    await expect(picture(page)).toBeVisible();
    expect(starts()).toBe(1);
  });

  test('refreshing mid-analysis resumes without a second start request', async ({ page }) => {
    const starts = countStartRequests(page);
    // `develop` is a distinct commit, so this project never joins the main run
    // above; the 2.5 s download leaves time to reload mid-analysis.
    await page.goto('/?repo=mock/gitg-slow&ref=develop');
    await growButton(page).click();

    await expect(title(page)).toHaveText('Analyzing gitg-slow');
    expect(starts()).toBe(1);
    const address = page.url();
    const analysisId = new URL(address).pathname.split('/').at(-1);

    const reopened = page.waitForRequest((sent) => /\/analyses\/[^/]+\/events/.test(sent.url()));
    await page.reload();

    // The reloaded page reads the same stored analysis and reopens its stream.
    await reopened;
    expect(page.url()).toBe(address);
    expect(starts()).toBe(1);

    try {
      await expect(views(page)).toBeVisible({ timeout: 20_000 });
      expect(starts()).toBe(1);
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

    await page.goto(`/analyses/${analysis.id}?view=summary`);
    await expect(title(page)).toHaveText(analysis.repository.fullName);
    await expect(page.getByRole('main')).toContainText('Saved result');
    await expect(page.getByRole('progressbar')).toHaveCount(0);
    expect(eventRequests).toBe(0);
  });

  test('copies the address of what is on the screen', async ({
    page,
    request,
    context,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'clipboard permissions are desktop-only here');
    const analysis = await analyzeMockRepository(request);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(`/analyses/${analysis.id}?view=summary`);
    await page.getByRole('button', { name: 'Copy link' }).click();
    await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  });

  /**
   * In-app links must navigate on the client. A hard navigation reloads the
   * document: the page flashes blank and the in-memory GitHub token is lost.
   */
  test('the ways back to the home page do not reload it', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    for (const [address, link] of [
      [`/analyses/${analysis.id}`, 'gitg home'],
      ['/analyses/00000000-0000-4000-8000-000000000000', 'Start a new analysis'],
    ] as const) {
      await page.goto(address);
      await expect(picture(page)).toBeVisible();
      await page.evaluate(() => {
        window.__documentSentinel = true;
      });
      await page.getByRole('link', { name: link }).click();
      await expect(repositoryField(page)).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/');
      expect(await page.evaluate(() => window.__documentSentinel === true)).toBe(true);
    }
  });
});
