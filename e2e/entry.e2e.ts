import { expect, type Locator, type Page, test } from '@playwright/test';
import { BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * The entry screen, driven through the browser against the real API.
 *
 * The start action itself belongs to its own ticket, so these tests pin what
 * the form owns: validation messages, the disabled button, examples, prefill,
 * the `/` shortcut, keyboard-only use, and that nothing is sent until Analyze
 * is pressed and never twice.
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

const repositoryField = (page: Page) => page.getByRole('textbox', { name: 'Repository' });
const revisionField = (page: Page) => page.getByRole('textbox', { name: 'Branch, tag or commit' });
const analyzeButton = (page: Page) => page.getByRole('button', { name: /^(Analyze|Checking…)$/ });

test.describe('entry form', () => {
  test('keeps Analyze disabled for empty and invalid input, with an actionable message', async ({
    page,
  }) => {
    const calls = recordAnalyzeRequests(page);
    await page.goto('/');

    await expect(analyzeButton(page)).toBeDisabled();

    await repositoryField(page).fill('https://gitlab.com/honojs/hono');
    await expect(page.getByRole('alert')).toHaveText(
      'Only github.com repositories are supported. Use owner/repo or a github.com link.',
    );
    await expect(analyzeButton(page)).toBeDisabled();

    await repositoryField(page).fill('https://user:secret@github.com/honojs/hono');
    await expect(page.getByRole('alert')).toHaveText(
      'Remove the username and password from the link. Use the token field under "Branch or private access" instead.',
    );
    await expect(analyzeButton(page)).toBeDisabled();

    await repositoryField(page).fill('https://github.com/honojs/hono/issues');
    await expect(page.getByRole('alert')).toHaveText(
      'Use the repository root link, or a /tree/<branch> link.',
    );
    await expect(analyzeButton(page)).toBeDisabled();

    await repositoryField(page).fill('https://github.com/honojs/hono/tree/feat/one');
    await expect(page.getByRole('alert')).toBeEmpty();
    await expect(analyzeButton(page)).toBeEnabled();

    expect(calls).toEqual([]);
  });

  test('fills the field from an example repository and focuses it', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('button', { name: 'colinhacks/zod' }).click();

    await expect(repositoryField(page)).toHaveValue('colinhacks/zod');
    await expect(repositoryField(page)).toBeFocused();
    await expect(analyzeButton(page)).toBeEnabled();
  });

  test('choosing an example clears a branch that came from an earlier link', async ({ page }) => {
    await page.goto('/?repo=https://github.com/honojs/hono/tree/feat/one');
    await page.getByText('Branch or private access').click();
    await expect(revisionField(page)).toHaveValue('feat/one');

    await page.getByRole('button', { name: 'colinhacks/zod' }).click();

    await expect(repositoryField(page)).toHaveValue('colinhacks/zod');
    await expect(revisionField(page)).toHaveValue('');
  });

  test('prefills from a validated link and starts nothing', async ({ page }) => {
    const calls = recordAnalyzeRequests(page);

    await page.goto('/?repo=https://github.com/honojs/hono/tree/feat/one&ref=v2');

    await expect(repositoryField(page)).toHaveValue('honojs/hono');
    await page.getByText('Branch or private access').click();
    await expect(revisionField(page)).toHaveValue('v2');
    await expect(analyzeButton(page)).toBeEnabled();
    expect(calls).toEqual([]);
  });

  test('takes the Revision from a /tree/ link when no ref is given', async ({ page }) => {
    await page.goto('/?repo=https://github.com/honojs/hono/tree/feat/one');

    await expect(repositoryField(page)).toHaveValue('honojs/hono');
    await page.getByText('Branch or private access').click();
    await expect(revisionField(page)).toHaveValue('feat/one');
  });

  test('ignores a prefilled link that is not a valid repository', async ({ page }) => {
    await page.goto('/?repo=https://gitlab.com/honojs/hono');

    await expect(repositoryField(page)).toHaveValue('');
    await expect(analyzeButton(page)).toBeDisabled();
  });

  test('focuses the repository field when / is pressed outside an input', async ({ page }) => {
    await page.goto('/');
    await page.locator('body').click({ position: { x: 4, y: 4 } });

    await page.keyboard.press('/');

    await expect(repositoryField(page)).toBeFocused();
    // The slash is a shortcut, not text.
    await expect(repositoryField(page)).toHaveValue('');
  });

  test('does not hijack / while typing in a field', async ({ page }) => {
    await page.goto('/');
    await page.getByText('Branch or private access').click();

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
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/v1/repositories/honojs/hono/analyze', async (route) => {
      await held;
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

    // `/` reaches the repository field; typing validates as you go.
    await page.keyboard.press('/');
    await expect(repositoryField(page)).toBeFocused();
    await page.keyboard.type('honojs/hono');
    await expect(analyzeButton(page)).toBeEnabled();

    // Enter submits the form from the field.
    await page.keyboard.press('Enter');
    await expect.poll(() => calls.length).toBe(1);

    // While the request is pending the button is disabled, the token and revision
    // fields are locked, and a second Enter from the field sends nothing.
    await expect(analyzeButton(page)).toBeDisabled();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/api/v1/repositories/honojs/hono/analyze');
    release();
    await expect(analyzeButton(page)).toBeEnabled();
  });

  test('shows a visible focus ring on the field and the Analyze button', async ({ page }) => {
    await page.goto('/');

    await page.keyboard.press('/');
    // A visible focus indicator: an outline or the design system's focus ring.
    const focusIndicator = (locator: Locator) =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          outlined: style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 2,
          ringed: style.boxShadow !== 'none',
        };
      });

    const field = await focusIndicator(repositoryField(page));
    expect(field.outlined || field.ringed).toBe(true);

    await repositoryField(page).fill('honojs/hono');
    await page.keyboard.press('Tab');
    await expect(analyzeButton(page)).toBeFocused();
    const button = await focusIndicator(analyzeButton(page));
    expect(button.outlined || button.ringed).toBe(true);
  });

  test('has no horizontal overflow at this viewport in both themes', async ({ page }) => {
    await page.goto('/');
    await repositoryField(page).fill('https://github.com/honojs/hono/tree/feat/one');
    await page.getByText('Branch or private access').click();

    const overflow = (): Promise<number> =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );

    expect(await overflow()).toBeLessThanOrEqual(0);

    await page.getByRole('button', { name: /^(Light|Dark)/ }).click();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });

  test('sends nothing while typing a token, and the token never reaches the URL or storage', async ({
    page,
  }) => {
    const calls = recordAnalyzeRequests(page);
    await page.goto('/');
    await repositoryField(page).fill('honojs/hono');
    await page.getByText('Branch or private access').click();

    await page.getByRole('textbox', { name: 'GitHub token' }).fill('ghp_entry_secret_value');
    await page.waitForTimeout(300);

    expect(calls).toEqual([]);
    expect(page.url()).not.toContain('ghp_entry_secret_value');
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain(
      'ghp_entry_secret_value',
    );
    expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toContain(
      'ghp_entry_secret_value',
    );
  });
});
