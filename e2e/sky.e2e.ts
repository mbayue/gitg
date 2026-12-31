import { expect, type Page, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * The animated sky behind the app shell: decoration that runs at a coarse pixel
 * grid and about 20 fps, pauses while the tab is hidden, and draws one still
 * frame when the visitor prefers reduced motion.
 *
 * Everything is observed through the canvas the visitor sees: a frame's pixels
 * are sampled and compared, so "animating" and "frozen" are real differences in
 * what was painted, not a hook's counter.
 */

/** A cheap digest of the painted frame. */
async function skyDigest(page: Page): Promise<{ digest: number; painted: number }> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="sky"]');
    if (canvas === null) return { digest: 0, painted: 0 };
    const context = canvas.getContext('2d');
    if (context === null) return { digest: 0, painted: 0 };
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let digest = 0;
    let painted = 0;
    for (let index = 0; index < data.length; index += 4) {
      if ((data[index + 3] ?? 0) === 0) continue;
      painted += 1;
      digest = (digest * 31 + (data[index] ?? 0) + (data[index + 1] ?? 0) * 3) % 2147483647;
    }
    return { digest, painted };
  });
}

async function setDocumentHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test.describe('animated sky', () => {
  test('sits behind the content, hidden from assistive technology', async ({ page }) => {
    await page.goto('/');

    const sky = page.getByTestId('sky');
    await expect(sky).toHaveAttribute('aria-hidden', 'true');
    await expect(sky).toBeAttached();

    const shape = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="sky"]');
      const style = canvas === null ? null : getComputedStyle(canvas);
      const content = document.querySelector('main');
      const contentLayer = content === null ? Number.NaN : Number(getComputedStyle(content).zIndex);
      return {
        gridWidth: canvas?.width ?? 0,
        viewportWidth: window.innerWidth,
        behindContent: style?.zIndex === '0' && Number(style.zIndex) < contentLayer,
        pointerEvents: style?.pointerEvents ?? '',
      };
    });

    // Coarse pixel grid: the backing canvas is far smaller than the viewport.
    expect(shape.gridWidth).toBeGreaterThan(0);
    expect(shape.gridWidth).toBeLessThan(shape.viewportWidth / 4);
    expect(shape.behindContent).toBe(true);
    expect(shape.pointerEvents).toBe('none');
  });

  test('keeps painting new frames while the tab is visible', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Graph any repository' })).toBeVisible();

    const first = await skyDigest(page);
    await page.waitForTimeout(400);
    const later = await skyDigest(page);

    expect(first.painted).toBeGreaterThan(0);
    expect(later.digest).not.toBe(first.digest);
  });

  test('pauses while the page is hidden and resumes on return', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Graph any repository' })).toBeVisible();

    await setDocumentHidden(page, true);
    const hiddenAt = await skyDigest(page);
    await page.waitForTimeout(400);
    const stillHidden = await skyDigest(page);
    expect(stillHidden.digest).toBe(hiddenAt.digest);

    await setDocumentHidden(page, false);
    await page.waitForTimeout(400);
    expect((await skyDigest(page)).digest).not.toBe(hiddenAt.digest);
  });

  test('uses a coarser grid on a phone', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'phone viewport only');

    await page.goto('/');
    const { gridWidth, viewportWidth } = await page.evaluate(() => ({
      gridWidth: document.querySelector<HTMLCanvasElement>('[data-testid="sky"]')?.width ?? 0,
      viewportWidth: window.innerWidth,
    }));

    expect(gridWidth).toBe(Math.ceil(viewportWidth / 8));
  });

  test('draws one still frame and no entrance motion under reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Graph any repository' })).toBeVisible();

    const first = await skyDigest(page);
    await page.waitForTimeout(400);
    const later = await skyDigest(page);

    expect(first.painted).toBeGreaterThan(0);
    expect(later.digest).toBe(first.digest);

    // The entrance is a plain element: fully opaque, no transform offset.
    // Every element from the heading up to <main> is at rest, including the
    // entrance wrapper around the heading.
    const entrance = await page.evaluate(() => {
      const found: Array<{ opacity: string; transform: string }> = [];
      for (
        let node: HTMLElement | null = document.querySelector('h1');
        node !== null && node.tagName !== 'MAIN';
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        found.push({ opacity: style.opacity, transform: style.transform });
      }
      return found;
    });
    expect(entrance.length).toBeGreaterThan(1);
    for (const state of entrance) {
      expect(state.opacity).toBe('1');
      expect(['none', 'matrix(1, 0, 0, 1, 0, 0)']).toContain(state.transform);
    }
  });

  test('honours reduced motion from the very first engine frame without starting RAF', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      let skyInits = 0;
      let skyDrawsInRaf = 0;
      let inRaf = false;
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function patched(
        this: HTMLCanvasElement,
        type: string,
        ...args: unknown[]
      ) {
        const ctx = origGetContext.apply(this, [type, ...args] as never);
        if (type === '2d' && this.dataset?.testid === 'sky') {
          skyInits += 1;
        }
        return ctx;
      } as typeof HTMLCanvasElement.prototype.getContext;

      const origPut = CanvasRenderingContext2D.prototype.putImageData;
      CanvasRenderingContext2D.prototype.putImageData = function patchedPut(
        this: CanvasRenderingContext2D,
        ...args: unknown[]
      ) {
        if (this.canvas?.dataset?.testid === 'sky' && inRaf) skyDrawsInRaf += 1;
        return origPut.apply(this, args as never);
      } as typeof CanvasRenderingContext2D.prototype.putImageData;

      const origRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) =>
        origRaf((ts) => {
          inRaf = true;
          try {
            callback(ts);
          } finally {
            inRaf = false;
          }
        });

      (
        window as unknown as { __skyProbe: () => { skyInits: number; skyDrawsInRaf: number } }
      ).__skyProbe = () => ({ skyInits, skyDrawsInRaf });
    });

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Graph any repository' })).toBeVisible();
    await page.waitForTimeout(300);

    const probe = await page.evaluate(() =>
      (
        window as unknown as { __skyProbe: () => { skyInits: number; skyDrawsInRaf: number } }
      ).__skyProbe(),
    );
    expect(probe.skyInits).toBe(1);
    expect(probe.skyDrawsInRaf).toBe(0);
  });

  test('renders opaque cards so the sky horizon seam never bleeds through', async ({
    page,
    request,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Graph any repository' })).toBeVisible();

    const entryLightBg = await page.evaluate(() => {
      const card = document.querySelector('form > div');
      return card === null ? '' : getComputedStyle(card).backgroundColor;
    });
    expect(entryLightBg).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);

    await page.getByRole('button', { name: /^(Light|Dark)/ }).click();
    const entryDarkBg = await page.evaluate(() => {
      const card = document.querySelector('form > div');
      return card === null ? '' : getComputedStyle(card).backgroundColor;
    });
    expect(entryDarkBg).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);

    // Reset back to light mode and verify the summary card surface too.
    await page.getByRole('button', { name: /^(Light|Dark)/ }).click();
    const analysis = await analyzeMockRepository(request);
    await page.goto(`/analyses/${analysis.id}`);
    const summarySection = page.locator('.wb-summary > section').first();
    await expect(summarySection).toBeVisible({ timeout: 20_000 });

    const summaryLightBg = await summarySection.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    expect(summaryLightBg).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);

    await page.getByRole('button', { name: /^(Light|Dark)/ }).click();
    const summaryDarkBg = await summarySection.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    expect(summaryDarkBg).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);
  });

  test('adds no progress semantics: the lift is decoration only', async ({ page }) => {
    await page.goto('/');

    await expect(page.locator('[role="progressbar"]')).toHaveCount(0);
    await expect(page.locator('[aria-valuenow]')).toHaveCount(0);
  });
});
