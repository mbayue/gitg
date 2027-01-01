import { expect, test } from '@playwright/test';
import { analyzeMockRepository } from './helpers';

/**
 * What surrounds every screen: the page the server sends, its icons and metadata,
 * day and night, and an address that survives a refresh.
 */
test.describe('app shell', () => {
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

  test('the reset of the browser styles does not win over the styles of Bloom', async ({
    page,
  }) => {
    await page.goto('/');
    const head = page.locator('.bloom-head');
    await expect(head).toBeVisible();
    // Styles that load in another order lose their space and their borders, and nothing else fails.
    expect(
      await head.evaluate((bar) => Number.parseFloat(getComputedStyle(bar).paddingLeft)),
    ).toBeGreaterThan(8);
  });

  test('syncs the theme-color meta tag across theme toggles and reloads', async ({ page }) => {
    await page.goto('/');

    const themeColor = page.locator('head meta[name="theme-color"]');
    await expect(themeColor).toHaveAttribute('content', '#ffc9dc');

    await page.getByRole('button', { name: /colours$/ }).click();
    await expect(themeColor).toHaveAttribute('content', '#07261d');

    await page.reload();
    await expect(themeColor).toHaveAttribute('content', '#07261d');
  });

  test('toggles the theme and remembers the choice across a reload', async ({ page }) => {
    await page.goto('/');

    const html = page.locator('html');
    const initial = await html.getAttribute('data-theme');
    expect(initial === 'light' || initial === 'dark').toBe(true);

    await page.getByRole('button', { name: /colours$/ }).click();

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
    // RFC 9457's standard type and status phrase for an unrecognised path.
    expect(await response.json()).toMatchObject({
      status: 404,
      type: 'about:blank',
      title: 'Not Found',
    });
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
});
