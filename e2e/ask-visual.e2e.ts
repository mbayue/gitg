import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { analyzeMockRepository } from './helpers';

/**
 * Opt-in capture of the Ask surfaces for the M5.5 visual audit:
 *
 *   ASK_VISUAL=1 bunx playwright test e2e/ask-visual.e2e.ts
 *
 * With `ASK_VISUAL=1` it writes the screenshots the audit doc cites into
 * `docs/design/m5.5/screens/` plus one measurements file per project and theme.
 * Without it the file skips, so the normal e2e run neither writes nor depends
 * on these files.
 */

const ENABLED = process.env.ASK_VISUAL === '1';
const ROOT = process.env.ASK_VISUAL_OUTPUT ?? join(process.cwd(), 'docs', 'design', 'm5.5');
const SCREENS = join(ROOT, 'screens');

type Theme = 'light' | 'dark';

interface Measurements {
  readonly state: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly overflowX: number;
  readonly pageHeight: number;
  readonly dialog: { readonly width: number; readonly height: number } | null;
  readonly summaryCard: { readonly x: number; readonly width: number } | null;
  readonly packagesSqueeze: number | null;
  readonly visibleTableHeaders: ReadonlyArray<{ readonly text: string; readonly width: number }>;
  readonly smallestTapTarget: number | null;
  readonly smallestRowTarget: number | null;
}

async function settleAnimations(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== 'running'),
  );
  await page.waitForTimeout(250);
}

async function settled(dialog: Locator): Promise<void> {
  await expect(dialog.getByRole('button', { name: /^Stop answering/ })).toHaveCount(0);
}

async function measure(page: Page, state: string): Promise<Measurements> {
  return page.evaluate((label) => {
    const round = (value: number): number => Math.round(value * 10) / 10;
    const dialog = document.querySelector('[role="dialog"]');
    const heading = document.querySelector('h1');
    const card = heading?.parentElement ?? null;
    const packages = [...document.querySelectorAll('section[aria-label]')].find((section) =>
      /^\d+ packages$/.test(section.getAttribute('aria-label') ?? ''),
    );
    const visibleHeaders = [...document.querySelectorAll('table th')]
      .filter((header) => header.getBoundingClientRect().width > 0)
      .map((header) => ({
        text: (header.textContent ?? '').trim(),
        width: round(header.getBoundingClientRect().width),
      }));
    const taps = [...document.querySelectorAll('[role="dialog"] button')]
      .map((button) => button.getBoundingClientRect().height)
      .filter((height) => height > 0);
    const rows = [...document.querySelectorAll('[role="dialog"] tbody tr')]
      .map((row) => row.getBoundingClientRect().height)
      .filter((height) => height > 0);
    const dialogBox = dialog?.getBoundingClientRect() ?? null;
    const cardBox = card?.getBoundingClientRect() ?? null;
    return {
      state: label,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      pageHeight: document.documentElement.scrollHeight,
      dialog:
        dialogBox === null
          ? null
          : { width: round(dialogBox.width), height: round(dialogBox.height) },
      summaryCard: cardBox === null ? null : { x: round(cardBox.x), width: round(cardBox.width) },
      packagesSqueeze: packages === undefined ? null : packages.scrollWidth - packages.clientWidth,
      visibleTableHeaders: visibleHeaders,
      smallestTapTarget: taps.length === 0 ? null : round(Math.min(...taps)),
      smallestRowTarget: rows.length === 0 ? null : round(Math.min(...rows)),
    };
  }, state);
}

async function capture(
  page: Page,
  testInfo: { project: { name: string } },
  theme: Theme,
  state: string,
  measurements: Measurements[],
): Promise<void> {
  await settleAnimations(page);
  await page.screenshot({
    path: join(SCREENS, `ask-${testInfo.project.name}-${theme}-${state}.png`),
  });
  measurements.push(await measure(page, state));
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`ask visual capture (${theme})`, () => {
    test.skip(!ENABLED, 'set ASK_VISUAL=1 to write the audit screenshots');

    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value: string) => localStorage.setItem('gitg-theme', value), theme);
      await mkdir(SCREENS, { recursive: true });
    });

    test('captures every Ask component', async ({ page, request }, testInfo) => {
      const analysis = await analyzeMockRepository(request);
      await page.goto(`/analyses/${analysis.id}`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const open = async (): Promise<Locator> => {
        await page.getByRole('button', { name: 'Ask gitg' }).click();
        const dialog = page.getByRole('dialog', { name: 'Ask gitg' });
        await expect(dialog).toBeVisible();
        return dialog;
      };
      const close = async (): Promise<void> => {
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Ask gitg' })).toBeHidden();
      };

      const measurements: Measurements[] = [];
      let dialog = await open();
      await capture(page, testInfo, theme, 'open', measurements);

      await dialog
        .getByRole('button', { name: 'How are dependencies split by ecosystem?' })
        .click();
      await expect(
        dialog.getByRole('figure', { name: /^Dependencies by ecosystem:/ }),
      ).toBeVisible();
      await settled(dialog);
      await capture(page, testInfo, theme, 'breakdown', measurements);

      await close();
      dialog = await open();
      await dialog
        .getByRole('button', { name: 'Which dependencies are shared by the most packages?' })
        .click();
      await expect(
        dialog.getByRole('region', { name: 'Dependencies shared by the most packages' }),
      ).toBeVisible();
      await settled(dialog);
      await capture(page, testInfo, theme, 'shared', measurements);

      await dialog.getByRole('row', { name: 'Ask: Which packages depend on pydantic?' }).click();
      await expect(dialog.getByRole('heading', { name: 'Dependents' })).toBeVisible();
      await settled(dialog);
      await capture(page, testInfo, theme, 'dependents', measurements);

      await close();
      dialog = await open();
      await dialog.getByLabel('Your question').fill('How many files were indexed?');
      await dialog.getByRole('button', { name: 'Send' }).click();
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
      await settled(dialog);
      await capture(page, testInfo, theme, 'typed', measurements);

      await dialog.getByRole('button', { name: 'What went wrong during parsing?' }).click();
      await expect(dialog.getByRole('heading', { name: 'Parsing diagnostics' })).toBeVisible();
      await settled(dialog);
      await capture(page, testInfo, theme, 'followup', measurements);

      await close();
      dialog = await open();
      await dialog.getByRole('button', { name: 'Which packages exist?' }).click();
      await expect(dialog.getByRole('region', { name: 'Packages', exact: true })).toBeVisible();
      await settled(dialog);
      await capture(page, testInfo, theme, 'packages', measurements);

      await writeFile(
        join(ROOT, `ask-${testInfo.project.name}-${theme}-measurements.json`),
        `${JSON.stringify(measurements, null, 2)}\n`,
        'utf8',
      );
    });
  });
}
