import { expect, type Page, test } from '@playwright/test';
import { growButton, repositoryField } from './helpers';

/**
 * The form on the home page against the real API: what a link fills in, and that
 * nothing is sent until the button is pressed, and then only once. `bloom-home`
 * tests what the form says.
 */

const ANALYZE_URL = /\/api\/v1\/repositories\/[^/]+\/[^/]+\/analyze$/;

/** Records every analyze request the page makes, without altering responses. */
function recordAnalyzeRequests(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && ANALYZE_URL.test(request.url())) calls.push(request.url());
  });
  return calls;
}

const revisionField = (page: Page) => page.getByRole('textbox', { name: 'Branch, tag or commit' });
const openOptions = (page: Page) => page.getByText('Branch or private access').click();

test('a link fills in its branch, and an example clears it again', async ({ page }) => {
  const calls = recordAnalyzeRequests(page);
  await page.goto('/?repo=https://github.com/honojs/hono/tree/feat/one');
  await expect(repositoryField(page)).toHaveValue('honojs/hono');
  await openOptions(page);
  await expect(revisionField(page)).toHaveValue('feat/one');

  await page.getByRole('button', { name: 'colinhacks/zod' }).click();
  await expect(repositoryField(page)).toHaveValue('colinhacks/zod');
  await expect(revisionField(page)).toHaveValue('');

  // A ref in the address wins over the one in the link.
  await page.goto('/?repo=https://github.com/honojs/hono/tree/feat/one&ref=v2');
  await openOptions(page);
  await expect(revisionField(page)).toHaveValue('v2');
  await expect(growButton(page)).toBeEnabled();

  await page.goto('/?repo=https://gitlab.com/honojs/hono');
  await expect(repositoryField(page)).toHaveValue('');
  await expect(growButton(page)).toBeDisabled();
  expect(calls).toEqual([]);
});

test('does not take a / that is typed in a field', async ({ page }) => {
  await page.goto('/');
  await openOptions(page);
  await revisionField(page).fill('a');
  await page.keyboard.press('/');
  await expect(revisionField(page)).toHaveValue('a/');
});

test('works with the keyboard alone and never sends more than one start request', async ({
  page,
}) => {
  const calls = recordAnalyzeRequests(page);
  // Hold the first request until the assertions below are done, so a second
  // press lands while it is in flight however slow the runner is.
  const held = Promise.withResolvers<void>();
  await page.route('**/api/v1/repositories/honojs/hono/analyze', async (route) => {
    await held.promise;
    await route.fulfill({
      status: 404,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'https://gitg.xyz/problems/repository-not-found',
        title: 'Not Found',
        status: 404,
      }),
    });
  });
  await page.goto('/');

  await page.keyboard.press('/');
  await expect(repositoryField(page)).toBeFocused();
  await page.keyboard.type('honojs/hono');
  await expect(growButton(page)).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect.poll(() => calls.length).toBe(1);

  await expect(growButton(page)).toBeDisabled();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('/api/v1/repositories/honojs/hono/analyze');
  held.resolve();
  await expect(growButton(page)).toBeEnabled();
});

test('sends nothing while a token is typed', async ({ page }) => {
  const calls = recordAnalyzeRequests(page);
  await page.goto('/');
  await repositoryField(page).fill('honojs/hono');
  await openOptions(page);
  await page.getByRole('textbox', { name: 'GitHub token' }).fill('ghp_entry_secret_value');
  await page.waitForTimeout(300);
  expect(calls).toEqual([]);
  expect(page.url()).not.toContain('ghp_entry_secret_value');
});
