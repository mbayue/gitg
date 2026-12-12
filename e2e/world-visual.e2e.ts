import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { analyzeMockRepository } from './helpers';
import { PACKAGE_WORLD } from './world-fixtures';

/**
 * Opt-in capture of the World for the visual audit:
 *
 *   WORLD_VISUAL=1 bunx playwright test e2e/world-visual.e2e.ts
 *
 * Writes one screenshot per project, theme and state into
 * `docs/design/m5.5/world/`, plus a measurements file with bounding boxes,
 * overlap and overflow checks, so the audit never depends on eyeballing.
 */

const ENABLED = process.env.WORLD_VISUAL === '1';
const OUTPUT = join(process.cwd(), 'docs', 'design', 'm5.5', 'world');
const THEMES = ['light', 'dark'] as const;

type Box = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

interface Measurements {
  readonly project: string;
  readonly theme: string;
  readonly state: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly overflowX: number;
  readonly pageHeight: number;
  readonly transitionDuration: string;
  readonly answer: Box | null;
  readonly askForm: Box | null;
  readonly history: Box | null;
  readonly canvas: Box | null;
  readonly labels: ReadonlyArray<{ readonly label: string } & Box>;
  readonly cardOverlapsAskForm: boolean;
  readonly labelOverlapsCard: boolean;
  readonly smallestTapTarget: number | null;
  readonly firstFrameDifference: number | null;
}

async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== 'running'),
  );
  await page.waitForTimeout(250);
}

async function measure(
  page: Page,
  project: string,
  theme: string,
  state: string,
): Promise<Measurements> {
  const measured = await page.evaluate(() => {
    const round = (value: number): number => Math.round(value * 10) / 10;
    const boxOf = (element: Element | null): Box | null => {
      if (element === null) return null;
      const box = element.getBoundingClientRect();
      return {
        x: round(box.x),
        y: round(box.y),
        width: round(box.width),
        height: round(box.height),
      };
    };
    const answer = document.querySelector('section[aria-label="Answer"]');
    const askForm = document.querySelector('form');
    const history = document.querySelector('nav[aria-label="Answer history"]');
    const canvas = document.querySelector('canvas[data-testid="world"]');
    const labels = [...document.querySelectorAll('.world-label')]
      .filter((label) => (label as HTMLElement).offsetParent !== null)
      .map((label) => ({
        label: (label.textContent ?? '').trim(),
        ...(boxOf(label) ?? { x: 0, y: 0, width: 0, height: 0 }),
      }));
    const taps = [
      ...document.querySelectorAll(
        'section[aria-label="Repository world"] button, section[aria-label="Repository world"] summary',
      ),
    ]
      .map((button) => button.getBoundingClientRect().height)
      .filter((height) => height > 0);
    const canvasBox = canvas?.getBoundingClientRect();
    let firstFrameDifference: number | null = null;
    if (canvas instanceof HTMLCanvasElement) {
      const context = canvas.getContext('2d');
      const pixels = context?.getImageData(
        0,
        0,
        Math.min(8, canvas.width),
        Math.min(8, canvas.height),
      );
      if (pixels !== undefined) {
        firstFrameDifference = [...pixels.data].reduce((sum, value) => sum + value, 0) > 0 ? 1 : 0;
      }
    }
    const answerBox = boxOf(answer);
    const formBox = boxOf(askForm);
    const overlaps = (
      left: { x: number; y: number; width: number; height: number } | null,
      right: { x: number; y: number; width: number; height: number } | null,
    ): boolean =>
      left !== null &&
      right !== null &&
      left.x < right.x + right.width &&
      right.x < left.x + left.width &&
      left.y < right.y + right.height &&
      right.y < left.y + left.height;
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      pageHeight: document.documentElement.scrollHeight,
      transitionDuration: canvas === null ? 'none' : getComputedStyle(canvas).transitionDuration,
      answer: answerBox,
      askForm: formBox,
      history: boxOf(history),
      canvas: canvasBox === undefined ? null : boxOf(canvas),
      labels,
      cardOverlapsAskForm: overlaps(answerBox, formBox),
      labelOverlapsCard: labels.some((label) => overlaps(label, answerBox)),
      smallestTapTarget: taps.length === 0 ? null : Math.round(Math.min(...taps)),
      firstFrameDifference,
    };
  });
  return { project, theme, state, ...measured };
}

async function capture(
  page: Page,
  project: string,
  theme: string,
  state: string,
  measurements: Measurements[],
): Promise<void> {
  await settle(page);
  await page.screenshot({ path: join(OUTPUT, `world-${project}-${theme}-${state}.png`) });
  measurements.push(await measure(page, project, theme, state));
}

for (const theme of THEMES) {
  test.describe(`world visual capture (${theme})`, () => {
    test.skip(!ENABLED, 'set WORLD_VISUAL=1 to write the audit screenshots');

    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value: string) => localStorage.setItem('gitg-theme', value), theme);
      await mkdir(OUTPUT, { recursive: true });
    });

    test('captures the summary, the World, an Island answer and a typed answer', async ({
      page,
      request,
    }, testInfo) => {
      const project = testInfo.project.name;
      const analysis = await analyzeMockRepository(request);
      const measurements: Measurements[] = [];

      await page.goto(`/analyses/${analysis.id}`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
      await capture(page, project, theme, 'summary', measurements);

      await page.getByRole('button', { name: 'Ask gitg' }).click();
      await expect(page.getByRole('region', { name: 'Repository world' })).toBeVisible();
      await expect(
        page.getByRole('button', { name: /repository root: ask what it depends on/ }),
      ).toBeVisible();
      await capture(page, project, theme, 'world-summary', measurements);

      await page.getByRole('button', { name: /repository root: ask what it depends on/ }).click();
      const card = page.getByRole('region', { name: 'Answer' });
      await expect(card.getByRole('heading', { name: 'Declared dependencies' })).toBeVisible();
      await capture(page, project, theme, 'world-island', measurements);

      // Largest Islands: gitg-written badges, and the rest of the World dimmed.
      await page
        .getByRole('region', { name: 'Next questions' })
        .getByRole('button', { name: 'Where do the most files live?' })
        .click();
      await expect(
        card.getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
      ).toBeVisible();
      await capture(page, project, theme, 'world-largest', measurements);

      await page.getByLabel('Your question').fill('How many files were indexed?');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
      await capture(page, project, theme, 'world-typed', measurements);

      await writeFile(
        join(OUTPUT, `world-${project}-${theme}-measurements.json`),
        `${JSON.stringify(measurements, null, 2)}\n`,
        'utf8',
      );
    });

    test('captures a package World and the most depended-on answer', async ({
      page,
      request,
    }, testInfo) => {
      const project = testInfo.project.name;
      const analysis = await analyzeMockRepository(request);
      const measurements: Measurements[] = [];
      await page.route(`**/api/v1/analyses/${analysis.id}/world`, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: PACKAGE_WORLD }),
        }),
      );

      await page.goto(`/analyses/${analysis.id}`);
      await page.getByRole('button', { name: 'Ask gitg' }).click();
      await expect(page.getByRole('region', { name: 'Repository world' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Who depends on @scope/core?' })).toBeVisible();
      await capture(page, project, theme, 'world-package', measurements);

      await page.getByRole('button', { name: 'Who depends on @scope/core?' }).click();
      const card = page.getByRole('region', { name: 'Answer' });
      await expect(
        card.getByRole('heading', { level: 2, name: 'Who depends on @scope/core?', exact: true }),
      ).toBeVisible();
      await capture(page, project, theme, 'world-package-answer', measurements);

      await writeFile(
        join(OUTPUT, `world-${project}-${theme}-package-measurements.json`),
        `${JSON.stringify(measurements, null, 2)}\n`,
        'utf8',
      );
    });
  });
}
