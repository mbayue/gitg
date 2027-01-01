import { expect, type Page, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';
import {
  completedAnalysis,
  FIXTURE_ANALYSIS_ID,
  failedAnalysis,
  runningAnalysis,
  stubAnalysis,
  stubUnavailable,
} from './view-fixtures';

test.use(BEFORE_BLOOM);

/**
 * Accessibility and layout checks that need no eyes: focus order and visible
 * focus rings, labels and live regions, reduced motion, horizontal overflow and
 * computed text contrast on the card surface, at both project viewports and in
 * both themes.
 */

interface Focused {
  readonly tag: string;
  readonly name: string;
  readonly indicated: boolean;
}

/** Tabs through the screen, recording each stop and whether it is visibly focused. */
async function collectFocus(page: Page, stops = 16): Promise<Focused[]> {
  // Let the entrance animations finish first: tabbing while controls are still mounting
  // makes the stop order depend on timing, not on the screen.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .filter(
        (animation) =>
          animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY,
      )
      .every((animation) => animation.playState !== 'running'),
  );
  const seen: Focused[] = [];
  for (let step = 0; step < stops; step += 1) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      if (element === null || element === document.body) return null;
      const style = getComputedStyle(element);
      const label =
        element.getAttribute('aria-label') ??
        (element instanceof HTMLInputElement
          ? (element.labels?.[0]?.textContent ?? element.placeholder)
          : element.textContent) ??
        '';
      return {
        tag: element.tagName.toLowerCase(),
        name: label.replace(/\s+/g, ' ').trim(),
        indicated:
          (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 2) ||
          style.boxShadow !== 'none',
      };
    });
    if (focused === null) break;
    seen.push(focused);
  }
  return seen;
}

function expectAllIndicated(focused: readonly Focused[]): void {
  const missing = focused.filter((stop) => !stop.indicated);
  expect(missing, `focus stops without a visible indicator: ${JSON.stringify(missing)}`).toEqual(
    [],
  );
}

function names(focused: readonly Focused[]): string[] {
  return focused.map((stop) => stop.name);
}

/** Runs `run` once per theme, reloading the address between palettes. */
async function eachTheme(
  page: Page,
  path: string,
  run: (theme: 'light' | 'dark') => Promise<void>,
): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await page.goto('/');
    await page.evaluate((value) => localStorage.setItem('gitg-theme', value), theme);
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await run(theme);
  }
}

test.describe('keyboard and focus', () => {
  test('the entry screen reaches every control by keyboard with a visible focus ring', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('textbox', { name: 'Repository' }).fill('honojs/hono');

    const focused = await collectFocus(page, 12);
    expect(names(focused).join(' | ')).toContain('Analyze');
    expectAllIndicated(focused);
  });

  test('the running analysis reaches its back link and token disclosure by keyboard', async ({
    page,
  }) => {
    await stubAnalysis(page, runningAnalysis());
    await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}`);
    await expect(page.getByText('Change token')).toBeVisible();

    const focused = await collectFocus(page, 10);
    expect(names(focused)).toContain('← New analysis');
    expect(names(focused)).toContain('Change token');
    expectAllIndicated(focused);
  });

  test('the summary reaches its copy action by keyboard', async ({ page }) => {
    await stubAnalysis(page, completedAnalysis());
    await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}?view=summary`);
    await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();

    const focused = await collectFocus(page, 10);
    expect(names(focused)).toContain('gitg — New analysis');
    expect(names(focused)).toContain('Copy link');
    expectAllIndicated(focused);
  });

  test('the failed analysis reaches both next steps by keyboard', async ({ page }) => {
    await stubAnalysis(page, failedAnalysis());
    await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}`);
    await expect(page.getByText('Change repository')).toBeVisible();

    const focused = await collectFocus(page, 10);
    expect(names(focused)).toContain('Analyze again');
    expect(names(focused)).toContain('Change repository');
    expectAllIndicated(focused);
  });

  test('the unavailable page reaches the token form and the way back by keyboard', async ({
    page,
  }) => {
    await stubUnavailable(page);
    await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}`);
    await expect(page.getByText('Back to search')).toBeVisible();

    const focused = await collectFocus(page, 10);
    expect(names(focused)).toContain('GitHub token');
    expect(names(focused)).toContain('Back to search');
    expectAllIndicated(focused);
  });

  test('the not-found screen reaches its way back by keyboard', async ({ page }) => {
    await page.goto('/no-such-page');

    const focused = await collectFocus(page, 10);
    expect(names(focused)).toContain('Graph a repository');
    expectAllIndicated(focused);
  });

  test('the graph workspace reaches toolbar and Ask controls by keyboard with visible focus rings', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expect(page.locator('[data-graph-nodes]')).toBeVisible();

    const focused = await collectFocus(page, 10);
    expect(names(focused)).toContain('gitg — New analysis');
    expect(names(focused).join(' | ')).toContain('Search files, packages and folders');
    expectAllIndicated(focused);
  });
});

test.describe('labels and live regions', () => {
  test('the entry form names its fields and announces invalid input as an alert', async ({
    page,
  }) => {
    await page.goto('/');
    const repository = page.getByRole('textbox', { name: 'Repository' });
    await expect(repository).toHaveAttribute('aria-describedby', 'repository-error');

    await repository.fill('https://gitlab.com/o/r');
    await expect(page.getByRole('alert')).toContainText('Only github.com repositories');
    await expect(repository).toHaveAttribute('aria-invalid', 'true');

    await page.getByText('Branch or private access').click();
    await expect(page.getByRole('textbox', { name: 'Branch, tag or commit' })).toBeVisible();
    const token = page.getByRole('textbox', { name: 'GitHub token' });
    await expect(token).toHaveAttribute('aria-describedby', 'token-note');
    await expect(page.locator('#token-note')).toContainText('stays in this tab');
  });

  test('progress is a labelled progressbar with a polite live region', async ({ page }) => {
    await stubAnalysis(page, runningAnalysis());
    await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}`);

    const bar = page.getByRole('progressbar', { name: 'Analysis progress' });
    await expect(bar).toHaveAttribute('aria-valuenow', '30');
    await expect(bar).toHaveAttribute('aria-valuemin', '0');
    await expect(bar).toHaveAttribute('aria-valuemax', '100');

    const live = page.locator('p[aria-live="polite"][aria-atomic="true"]');
    await expect(live).toContainText('30%');
  });

  test('a failed analysis states the outcome without exposing an error code', async ({ page }) => {
    await stubAnalysis(page, failedAnalysis());
    await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}`);

    await expect(page.getByRole('heading', { name: 'Analysis failed' })).toBeVisible();
    await expect(page.getByText('ANALYSIS_TIMEOUT')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Analyze again' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Change repository' })).toBeVisible();
  });
});

test.describe('reduced motion', () => {
  test('the entrance is already at rest and the summary counts are final', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await stubAnalysis(page, completedAnalysis());
    await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}?view=summary`);
    await expect(page.getByRole('heading', { name: 'fixture/workspace' }).first()).toBeVisible();

    const entrance = await page.evaluate(() => {
      const heading = document.querySelector('h1');
      // h1 sits in the card; the entrance wrapper is the card's parent reveal.
      const wrapper = heading?.parentElement?.parentElement ?? null;
      if (wrapper === null) return null;
      const style = getComputedStyle(wrapper);
      return { opacity: style.opacity, transform: style.transform };
    });
    expect(entrance?.opacity).toBe('1');
    expect(['none', 'matrix(1, 0, 0, 1, 0, 0)']).toContain(entrance?.transform);

    const counts = await page
      .locator('dd')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim() ?? ''));
    expect(counts).toEqual(['120', '2', '2', '1']);
  });
});

test.describe('layout and contrast', () => {
  test('every screen fits both themes at this viewport without horizontal overflow', async ({
    page,
  }) => {
    // Twelve screen visits under SwiftShader exceed the 60 s suite budget.
    test.setTimeout(180_000);
    await stubAnalysis(page, runningAnalysis());
    await stubAnalysis(page, { ...completedAnalysis(), id: 'completed-view' });
    await stubAnalysis(page, { ...failedAnalysis(), id: 'failed-view' });
    await stubUnavailable(page, 'unavailable-view');

    const screens = [
      { path: '/', region: 'Analyze a repository' },
      { path: `/analyses/${FIXTURE_ANALYSIS_ID}`, region: 'Analysis progress' },
      { path: '/analyses/completed-view?view=summary', region: 'Analysis summary' },
      { path: '/analyses/failed-view', region: 'Analysis stopped' },
      { path: '/analyses/unavailable-view', region: 'Analysis unavailable' },
      { path: '/no-such-page', region: 'Page not found' },
    ] as const;

    for (const screen of screens) {
      await eachTheme(page, screen.path, async () => {
        await expect(page.getByRole('region', { name: screen.region })).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${screen.path} overflow`).toBeLessThanOrEqual(0);
      });
    }
  });

  test('card text and muted text meet 4.5:1 against the card surface in both themes', async ({
    page,
  }) => {
    await stubAnalysis(page, completedAnalysis());

    for (const theme of ['light', 'dark'] as const) {
      await page.goto('/');
      await page.evaluate((value) => localStorage.setItem('gitg-theme', value), theme);
      await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}?view=summary`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();

      const ratios = await page.evaluate(() => {
        const parse = (value: string): [number, number, number, number] => {
          const numbers = value.match(/[\d.]+/g)?.map(Number) ?? [];
          return [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 1];
        };
        const luminance = ([r, g, b]: [number, number, number]): number => {
          const linear = (channel: number): number => {
            const value = channel / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
        };
        const composite = (
          [r, g, b, a]: [number, number, number, number],
          background: [number, number, number],
        ): [number, number, number] => [
          r * a + background[0] * (1 - a),
          g * a + background[1] * (1 - a),
          b * a + background[2] * (1 - a),
        ];
        const ratio = (
          foreground: [number, number, number],
          background: [number, number, number],
        ): number => {
          const first = luminance(foreground);
          const second = luminance(background);
          return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
        };
        const pageBase = parse(getComputedStyle(document.body).backgroundColor).slice(0, 3) as [
          number,
          number,
          number,
        ];
        const cardFor = (element: Element): string => {
          let node: Element | null = element;
          while (node !== null) {
            const background = getComputedStyle(node).backgroundColor;
            if (background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent')
              return background;
            node = node.parentElement;
          }
          return 'rgb(255, 255, 255)';
        };
        const measure = (element: Element): number => {
          const foreground = parse(getComputedStyle(element).color).slice(0, 3) as [
            number,
            number,
            number,
          ];
          const background = composite(
            parse(cardFor(element)) as [number, number, number, number],
            pageBase,
          );
          return ratio(foreground, background);
        };
        const main =
          document.querySelector('[aria-label="Analysis summary"] h2') ??
          document.querySelector('h1');
        const muted = document.querySelector('dt');
        return {
          main: main === null ? 0 : measure(main),
          muted: muted === null ? 0 : measure(muted),
        };
      });

      expect(ratios.main, `${theme} main text`).toBeGreaterThanOrEqual(4.5);
      expect(ratios.muted, `${theme} muted text`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('workbench panel ink and muted text meet 4.5:1 in both themes on the graph workspace', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await eachTheme(page, `/analyses/${analysis.id}?view=graph`, async (theme) => {
      await expect(page.locator('[data-graph-nodes]')).toBeVisible();
      const ratios = await page.evaluate(() => {
        const parse = (value: string): [number, number, number, number] => {
          const numbers = value.match(/[\d.]+/g)?.map(Number) ?? [];
          return [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 1];
        };
        const luminance = ([r, g, b]: [number, number, number]): number => {
          const linear = (channel: number): number => {
            const value = channel / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
        };
        const composite = (
          [r, g, b, a]: [number, number, number, number],
          background: [number, number, number],
        ): [number, number, number] => [
          r * a + background[0] * (1 - a),
          g * a + background[1] * (1 - a),
          b * a + background[2] * (1 - a),
        ];
        const ratio = (
          foreground: [number, number, number],
          background: [number, number, number],
        ): number => {
          const first = luminance(foreground);
          const second = luminance(background);
          return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
        };
        const pageBase = parse(getComputedStyle(document.body).backgroundColor).slice(0, 3) as [
          number,
          number,
          number,
        ];
        const surfaceFor = (element: Element): string => {
          let node: Element | null = element;
          while (node !== null) {
            const background = getComputedStyle(node).backgroundColor;
            if (background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent')
              return background;
            node = node.parentElement;
          }
          return 'rgb(255, 255, 255)';
        };
        const measure = (element: Element): number => {
          const foreground = parse(getComputedStyle(element).color).slice(0, 3) as [
            number,
            number,
            number,
          ];
          const background = composite(
            parse(surfaceFor(element)) as [number, number, number, number],
            pageBase,
          );
          return ratio(foreground, background);
        };
        const heading = document.querySelector('h1');
        const counter = document.querySelector('#ask-count');
        return {
          heading: heading === null ? 0 : measure(heading),
          counter: counter === null ? 0 : measure(counter),
        };
      });

      expect(ratios.heading, `${theme} workbench ink`).toBeGreaterThanOrEqual(4.5);
      expect(ratios.counter, `${theme} workbench muted`).toBeGreaterThanOrEqual(4.5);
    });
  });
});
