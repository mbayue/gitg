import { expect, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM, startAnalysis } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * The foundation smoke test: the app shell loads from the real server, the
 * theme toggle works and persists, and a deep link survives a refresh.
 */
test.describe('app shell', () => {
  test('loads the entry screen with the header and the working form', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'Graph any repository' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Repository' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Analyze' })).toBeDisabled();
    await expect(page.getByRole('link', { name: 'gitg home' })).toBeVisible();
  });

  test('provides a first-focusable skip link to main content', async ({ page }) => {
    await page.goto('/');

    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    const box = await skip.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.width ?? 0) > 10 && (box?.height ?? 0) > 10).toBe(true);

    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();
  });

  test('syncs the theme-color meta tag across theme toggles and reloads', async ({ page }) => {
    await page.goto('/');

    const themeColor = page.locator('head meta[name="theme-color"]');
    await expect(themeColor).toHaveAttribute('content', '#ffc9dc');

    await page.getByRole('button', { name: /^(Light|Dark)/ }).click();
    await expect(themeColor).toHaveAttribute('content', '#07261d');

    await page.reload();
    await expect(themeColor).toHaveAttribute('content', '#07261d');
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

  test('serves the SVG, ICO, and Apple touch favicons', async ({ page, request }) => {
    await page.goto('/');

    await expect(
      page.locator('head link[rel="icon"][href="/favicon.ico"][sizes="48x48"]'),
    ).toBeAttached();
    await expect(
      page.locator('head link[rel="icon"][href="/favicon.svg"][type="image/svg+xml"]'),
    ).toBeAttached();
    await expect(
      page.locator('head link[rel="apple-touch-icon"][href="/apple-touch-icon.png"]'),
    ).toBeAttached();
    await expect(
      page.locator('head link[rel="manifest"][href="/site.webmanifest"]'),
    ).toBeAttached();

    const svgResponse = await request.get('/favicon.svg');
    expect(svgResponse.status()).toBe(200);
    expect(svgResponse.headers()['content-type']).toContain('image/svg+xml');
    expect(await svgResponse.text()).toContain('<svg');

    const icoResponse = await request.get('/favicon.ico');
    expect(icoResponse.status()).toBe(200);
    const icoBytes = await icoResponse.body();
    expect(Array.from(icoBytes.subarray(0, 4))).toEqual([0x00, 0x00, 0x01, 0x00]);

    const pngResponse = await request.get('/apple-touch-icon.png');
    expect(pngResponse.status()).toBe(200);
    expect(pngResponse.headers()['content-type']).toContain('image/png');
    const pngBytes = await pngResponse.body();
    expect(Array.from(pngBytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const icon192Response = await request.get('/icon-192.png');
    expect(icon192Response.status()).toBe(200);
    expect(icon192Response.headers()['content-type']).toContain('image/png');
    const icon192Bytes = await icon192Response.body();
    expect(Array.from(icon192Bytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const manifestResponse = await request.get('/site.webmanifest');
    expect(manifestResponse.status()).toBe(200);
    const manifest = (await manifestResponse.json()) as {
      name?: string;
      icons?: unknown[];
    };
    expect(manifest.name).toBe('gitg');
    expect((manifest.icons ?? []).length).toBeGreaterThanOrEqual(3);
  });

  test('publishes SEO meta, robots.txt, og-image, sitemap, and per-route head metadata', async ({
    page,
    request,
  }) => {
    await page.goto('/');

    await expect(page.locator('head meta[name="description"]')).toHaveAttribute(
      'content',
      /repository in bloom/i,
    );
    await expect(page.locator('head meta[property="og:title"]')).toHaveAttribute('content', /gitg/);
    await expect(page.locator('head meta[property="og:image"]')).toHaveAttribute(
      'content',
      'https://gitg.xyz/og-image.png',
    );
    await expect(page.locator('head meta[name="twitter:card"]')).toHaveAttribute(
      'content',
      'summary_large_image',
    );
    await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute(
      'href',
      'https://gitg.xyz/',
    );
    const ldJson = await page.locator('head script[type="application/ld+json"]').textContent();
    expect(ldJson).toContain('"WebApplication"');

    const robotsResponse = await request.get('/robots.txt');
    expect(robotsResponse.status()).toBe(200);
    const robotsText = await robotsResponse.text();
    expect(robotsText).toContain('Disallow: /api/');
    expect(robotsText).not.toContain('Disallow: /analyses/');
    expect(robotsText).toContain('Sitemap: https://gitg.xyz/sitemap.xml');

    const ogResponse = await request.get('/og-image.png');
    expect(ogResponse.status()).toBe(200);
    expect(ogResponse.headers()['content-type']).toContain('image/png');
    const ogBytes = await ogResponse.body();
    expect(Array.from(ogBytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    await analyzeMockRepository(request);

    const sitemapResponse = await request.get('/sitemap.xml');
    expect(sitemapResponse.status()).toBe(200);
    expect(sitemapResponse.headers()['content-type']).toContain('application/xml');
    const sitemapXml = await sitemapResponse.text();
    expect(sitemapXml).toContain('<loc>https://gitg.xyz/</loc>');
    expect(sitemapXml).toContain('<loc>https://gitg.xyz/mock/gitg</loc>');

    // Raw HTML for crawlers has server-injected repo metadata without executing JS.
    const rawHtmlResponse = await request.get('/mock/gitg', {
      headers: { accept: 'text/html' },
    });
    expect(rawHtmlResponse.status()).toBe(200);
    const rawHtml = await rawHtmlResponse.text();
    expect(rawHtml).toContain('<title>mock/gitg — gitg</title>');
    expect(rawHtml).toContain('<meta property="og:title" content="mock/gitg — gitg" />');
    expect(rawHtml).toContain('<link rel="canonical" href="https://gitg.xyz/mock/gitg" />');

    // Client hydration on a cached public repo must never temporarily clobber SSR robots to noindex.
    await page.addInitScript(() => {
      const seenRobots: string[] = [];
      (window as unknown as { __seenRobots: string[] }).__seenRobots = seenRobots;
      const attach = (): boolean => {
        const meta = document.head?.querySelector('meta[name="robots"]');
        if (meta === undefined || meta === null) {
          return false;
        }
        seenRobots.push(meta.getAttribute('content') ?? '');
        const attrObserver = new MutationObserver(() => {
          seenRobots.push(meta.getAttribute('content') ?? '');
        });
        attrObserver.observe(meta, { attributes: true, attributeFilter: ['content'] });
        return true;
      };
      if (!attach()) {
        const treeObserver = new MutationObserver(() => {
          if (attach()) {
            treeObserver.disconnect();
          }
        });
        treeObserver.observe(document, { childList: true, subtree: true });
      }
    });

    await page.goto('/mock/gitg/graph');
    await expect(page).toHaveTitle('mock/gitg graph — gitg');
    await expect(page.locator('head meta[name="robots"]')).toHaveAttribute(
      'content',
      'index, follow',
    );
    const observedRobots = await page.evaluate(
      () => (window as unknown as { __seenRobots: string[] }).__seenRobots,
    );
    expect(observedRobots.length).toBeGreaterThan(0);
    expect(observedRobots.every((value) => !value.includes('noindex'))).toBe(true);
    await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute(
      'href',
      'https://gitg.xyz/mock/gitg',
    );

    const notFoundResponse = await page.goto('/definitely-not-a-page');
    expect(notFoundResponse?.status()).toBe(404);
    await expect(page).toHaveTitle('Page not found — gitg');
    await expect(page.locator('head meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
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
