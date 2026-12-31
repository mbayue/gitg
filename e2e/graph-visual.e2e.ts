import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * Gated visual capture for the graph workspace (issue #73). Skipped unless
 * `GRAPH_VISUAL=1`, so the normal suite neither writes nor depends on its
 * output. Screenshots land in `docs/design/m6/screens/` and per-theme
 * measurements JSON in `docs/design/m6/`. Regenerate with:
 *
 *   bunx vite build && GRAPH_VISUAL=1 bunx playwright test e2e/graph-visual.e2e.ts
 *
 * Measurements per state: horizontal overflow, document vs viewport height,
 * graph canvas size, and rail ink/muted contrast against the rail surface.
 * Settle waits are capped (~2.5 s) so the gated run stays fast.
 */

test.skip(process.env.GRAPH_VISUAL !== '1', 'set GRAPH_VISUAL=1 to capture visual screens');

const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

interface Measurement {
  readonly state: string;
  readonly horizontalOverflow: number;
  readonly documentHeight: number;
  readonly viewportHeight: number;
  readonly graphCanvas: { readonly width: number; readonly height: number } | null;
  readonly contrast: {
    /** `null` when the state has no such text on screen. */
    readonly ink: number | null;
    readonly muted: number | null;
  } | null;
}

/** Finite animations get this long to finish before a capture fails loudly. */
const SETTLE_MS = 10_000;
/** The WebGL camera flight and FA2 settle are not DOM animations; give them a beat. */
const CAMERA_SETTLE_MS = 900;

async function settle(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
        .every((a) => a.playState !== 'running'),
    undefined,
    { timeout: SETTLE_MS },
  );
  await page.waitForTimeout(CAMERA_SETTLE_MS);
}

async function measure(page: Page, state: string): Promise<Measurement> {
  return page.evaluate((label) => {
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
    const surfaceFor = (element: Element): [number, number, number] => {
      let node: Element | null = element;
      while (node !== null) {
        const background = getComputedStyle(node).backgroundColor;
        if (background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent') {
          return parse(background).slice(0, 3) as [number, number, number];
        }
        node = node.parentElement;
      }
      return [255, 255, 255];
    };
    const pageBase = parse(getComputedStyle(document.body).backgroundColor).slice(0, 3) as [
      number,
      number,
      number,
    ];
    const inkEl = document.querySelector('h1');
    const mutedEl = document.querySelector('#ask-count');
    const contrastFor = (element: Element | null): number | null => {
      if (element === null) return null;
      const foreground = parse(getComputedStyle(element).color).slice(0, 3) as [
        number,
        number,
        number,
      ];
      return ratio(foreground, composite([...surfaceFor(element), 1], pageBase));
    };
    const canvas = document.querySelector('canvas.sigma-stage');
    return {
      state: label,
      horizontalOverflow:
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
      documentHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight,
      graphCanvas:
        canvas === null
          ? null
          : {
              width: (canvas as HTMLCanvasElement).width,
              height: (canvas as HTMLCanvasElement).height,
            },
      contrast:
        inkEl === null && mutedEl === null
          ? null
          : { ink: contrastFor(inkEl), muted: contrastFor(mutedEl) },
    };
  }, state);
}

test('captures graph workspace screens and measurements', async ({ page, request }, testInfo) => {
  test.setTimeout(600_000);
  const project = testInfo.project.name;
  const screensDir = join('docs/design/m6/screens');
  await mkdir(screensDir, { recursive: true });
  const analysis = await analyzeMockRepository(request);
  const measurements: Record<Theme, Measurement[]> = { light: [], dark: [] };

  const capture = async (
    theme: Theme,
    state: string,
    ready: () => Promise<void>,
  ): Promise<void> => {
    await ready();
    await settle(page);
    await page.screenshot({
      path: join(screensDir, `graph-${project}-${theme}-${state}.png`),
    });
    const m = await measure(page, state);
    measurements[theme].push(m);
    expect(m.horizontalOverflow, `${project}/${theme}/${state} overflow`).toBeLessThanOrEqual(0);
    for (const [kind, value] of Object.entries(m.contrast ?? {})) {
      if (value !== null) {
        expect(value, `${project}/${theme}/${state} ${kind} contrast`).toBeGreaterThanOrEqual(4.5);
      }
    }
  };

  for (const theme of THEMES) {
    await page.goto('/');
    await page.evaluate((value) => localStorage.setItem('gitg-theme', value), theme);
    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator('[data-graph-nodes]')).toBeVisible();
    await page.waitForTimeout(1_500);

    await capture(theme, 'overview', async () => undefined);

    // Inspector via search-and-jump to App.tsx.
    await capture(theme, 'inspector', async () => {
      await page.getByLabel('Search files, packages and folders').fill('App.tsx');
      await page.getByRole('option', { name: /Fly to App\.tsx/ }).click();
      await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-selected-node', /.+/);
      await expect(page.getByRole('region', { name: 'Node inspector' })).toBeVisible();
    });

    await capture(theme, 'complexity-legend', async () => {
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Filters' }).click();
      await page.getByRole('button', { name: 'Color by complexity' }).click();
      await page.getByRole('button', { name: 'Size by complexity' }).click();
      await page.getByRole('button', { name: 'Legend' }).click();
      await expect(page.getByRole('region', { name: 'Graph legend' })).toBeVisible();
    });

    // Ask table answer (fixed starter, zero model calls).
    await capture(theme, 'ask-table', async () => {
      await page.getByRole('tab', { name: 'Ask' }).click();
      if (testInfo.project.use.isMobile) {
        await expect(page.getByRole('region', { name: 'Workspace sheet' })).toHaveAttribute(
          'data-sheet-detent',
          'expanded',
        );
      }
      await page.getByRole('button', { name: 'Which files are the most connected?' }).click();
      await expect(
        page.getByRole('heading', { name: 'Most connected files' }).first(),
      ).toBeVisible();
    });

    // Typed FocusGraph answer (fake model combined program).
    await capture(theme, 'focusgraph', async () => {
      await page.keyboard.press('Escape');
      await page
        .getByLabel('Ask a question about this analysis')
        .fill('Which files are the most connected, and what issues were found during analysis?');
      await page.getByRole('button', { name: 'Ask' }).click();
      await expect(
        page.getByRole('heading', { name: 'Analysis diagnostics' }).first(),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Show on the graph: Most connected files' }).click();
      await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-focused-nodes', /.+/);
    });

    await capture(theme, 'summary', async () => {
      await page.getByRole('link', { name: 'Summary' }).click();
      await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
    });

    if (project === 'mobile') {
      await page.getByRole('link', { name: 'Graph' }).click();
      await expect(page.locator('[data-graph-nodes]')).toBeVisible();
      const sheet = page.getByRole('region', { name: 'Workspace sheet' });
      if ((await sheet.getAttribute('data-sheet-detent')) === 'expanded') {
        await page.getByRole('button', { name: 'Collapse panel' }).click();
      }
      await expect(sheet).toHaveAttribute('data-sheet-detent', 'peek');
      await capture(theme, 'sheet-peek', async () => undefined);
      await page.getByRole('button', { name: 'Expand panel' }).click();
      await expect(sheet).toHaveAttribute('data-sheet-detent', 'expanded');
      await capture(theme, 'sheet-expanded', async () => undefined);
    } else {
      await page.getByRole('link', { name: 'Graph' }).click();
      await expect(page.locator('[data-graph-nodes]')).toBeVisible();
    }
  }

  for (const theme of THEMES) {
    await writeFile(
      join('docs/design/m6', `graph-${project}-${theme}-measurements.json`),
      `${JSON.stringify(measurements[theme], null, 2)}\n`,
    );
  }
});
