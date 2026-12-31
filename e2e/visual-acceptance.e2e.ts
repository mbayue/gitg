import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { BEFORE_BLOOM } from './helpers';
import {
  completedAnalysis,
  failedAnalysis,
  runningAnalysis,
  stubAnalysis,
  stubUnavailable,
} from './view-fixtures';

test.use(BEFORE_BLOOM);

/**
 * Records the final visual states for review, outside the repository:
 * `$TEMP/m5-final-shots/<project>-<theme>-<state>.png`, full page, for the
 * entry screen, a running analysis, the summary, the failed state and the
 * private-token state, in both themes at both project viewports.
 *
 * The states come from deterministic stored-analysis responses, so the capture
 * never depends on how fast a real analysis finishes.
 */

const running = { ...runningAnalysis(), id: '10000000-0000-4000-8000-000000000001' };
const completed = { ...completedAnalysis(), id: '20000000-0000-4000-8000-000000000002' };
const failed = { ...failedAnalysis(), id: '30000000-0000-4000-8000-000000000003' };
const unavailableId = '40000000-0000-4000-8000-000000000004';

test('captures the acceptance screens outside the repository', async ({ page }, testInfo) => {
  // Ten full-page captures under SwiftShader software rendering exceed the
  // suite's 60 s budget on desktop; the asserts inside still gate each frame.
  test.setTimeout(240_000);
  const directory = join(process.env.TEMP ?? tmpdir(), 'm5-final-shots');
  await mkdir(directory, { recursive: true });

  await stubAnalysis(page, running);
  await stubAnalysis(page, completed);
  await stubAnalysis(page, failed);
  await stubUnavailable(page, unavailableId);

  const screens = [
    { name: 'entry', path: '/', region: 'Analyze a repository' },
    { name: 'progress', path: `/analyses/${running.id}`, region: 'Analysis progress' },
    { name: 'summary', path: `/analyses/${completed.id}?view=summary`, region: 'Analysis summary' },
    { name: 'failed', path: `/analyses/${failed.id}`, region: 'Analysis stopped' },
    {
      name: 'private-token',
      path: `/analyses/${unavailableId}`,
      region: 'Analysis unavailable',
    },
  ] as const;

  for (const theme of ['light', 'dark'] as const) {
    await page.goto('/');
    await page.evaluate((value) => localStorage.setItem('gitg-theme', value), theme);

    for (const screen of screens) {
      await page.goto(screen.path);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('region', { name: screen.region })).toBeVisible();
      // Let the entrance stagger and the count-up finish, so the frame shows the settled screen.
      await page.waitForTimeout(2_000);
      await page.screenshot({
        path: join(directory, `${testInfo.project.name}-${theme}-${screen.name}.png`),
        fullPage: true,
      });
    }
  }
});
