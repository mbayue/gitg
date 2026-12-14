import { expect, test } from '@playwright/test';
import { analyzeMockRepository, startAnalysis } from './helpers';

/**
 * The foundation smoke test: the app shell loads from the real server, the
 * theme toggle works and persists, and a deep link survives a refresh.
 */
test.describe('app shell', () => {
  test('loads the entry screen with the header and the working form', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'Map any repository' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Repository' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Analyze' })).toBeDisabled();
    await expect(page.getByRole('link', { name: 'gitg home' })).toBeVisible();
  });

  test('toggles the theme and remembers the choice across a reload', async ({ page }) => {
    await page.goto('/');

    const html = page.locator('html');
    const initial = await html.getAttribute('data-theme');
    expect(initial === 'light' || initial === 'dark').toBe(true);

    await page.getByRole('button', { name: /^(Light|Dark)/ }).click();

    const toggled = initial === 'dark' ? 'light' : 'dark';
    await expect(html).toHaveAttribute('data-theme', toggled);

    await page.reload();
    await expect(html).toHaveAttribute('data-theme', toggled);
  });

  test('applies the saved theme before first paint, with no flash', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('gitg-theme', 'dark');
    });

    // Sample the root element on every frame from the start of the page. The
    // init script runs before <html> exists, so the first samples come from
    // animation frames, not from the script itself.
    await page.addInitScript(() => {
      const themes: string[] = [];
      (window as unknown as { __themes: string[] }).__themes = themes;
      const sample = (): void => {
        const root = document.documentElement;
        if (root !== null) themes.push(root.dataset.theme ?? 'unset');
        if (themes.length < 30) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });

    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.waitForFunction(
      () => ((window as unknown as { __themes: string[] }).__themes ?? []).length >= 3,
    );

    const seen = await page.evaluate(() => (window as unknown as { __themes: string[] }).__themes);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBe('dark');
    expect(seen.every((value) => value === 'dark')).toBe(true);
  });
  test('serves a deep link and keeps it after a refresh', async ({ page }) => {
    const response = await page.goto('/analyses/2f9a0c1e-1111-4222-8333-444455556666');
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('link', { name: 'gitg home' })).toBeVisible();

    const refreshed = await page.reload();
    expect(refreshed?.status()).toBe(200);
    await expect(page.getByRole('link', { name: 'gitg home' })).toBeVisible();
  });

  test('keeps unknown API paths as problem details', async ({ request }) => {
    const response = await request.get('/api/v1/definitely-not-a-route');

    expect(response.status()).toBe(404);
    expect(response.headers()['content-type']).toBe('application/problem+json');
  });

  test('has no horizontal overflow at this viewport', async ({ page }) => {
    await page.goto('/');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe('theme source of truth', () => {
  test('follows the system setting before any choice is saved', async ({ browser }) => {
    const dark = await browser.newContext({ colorScheme: 'dark' });
    const page = await dark.newPage();
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await dark.close();
  });

  test('renders both palettes from the same CSS variables', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('gitg-theme', 'light'));
    await page.goto('/');
    const light = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        scheme: style.colorScheme,
        accent: style.getPropertyValue('--accent').trim(),
        card: style.getPropertyValue('--card').trim(),
      };
    });

    await page.getByRole('button', { name: /^(Light|Dark)/ }).click();
    const dark = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        scheme: style.colorScheme,
        accent: style.getPropertyValue('--accent').trim(),
        card: style.getPropertyValue('--card').trim(),
      };
    });

    expect(light.scheme).toBe('light');
    expect(dark.scheme).toBe('dark');
    expect(light.accent).not.toBe(dark.accent);
    expect(light.card).not.toBe(dark.card);
  });
});

test.describe('analysis address', () => {
  test('reads a stored analysis and shows its status from the server', async ({
    page,
    request,
  }) => {
    const { analysisId } = await startAnalysis(request);

    await page.goto(`/analyses/${analysisId}`);
    await expect(
      page
        .getByRole('region', { name: 'Analysis progress' })
        .or(page.getByRole('main', { name: 'Analysis summary' })),
    ).toBeVisible();
  });

  test('shows a completed analysis from the stored result', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);

    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    await expect(page.getByRole('heading', { name: analysis.repository.fullName })).toBeVisible();
  });

  test('shows the same neutral page for an unknown analysis id', async ({ page }) => {
    await page.goto('/analyses/00000000-0000-4000-8000-000000000000');

    await expect(page.getByRole('heading', { name: 'Analysis unavailable' })).toBeVisible();
  });
});
