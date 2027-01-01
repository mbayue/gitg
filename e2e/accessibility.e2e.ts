import { expect, type Page, test } from '@playwright/test';
import { analyzeMockRepository, repositoryField, title } from './helpers';
import {
  completedAnalysis,
  FIXTURE_ANALYSIS_ID,
  failedAnalysis,
  runningAnalysis,
  stubAnalysis,
  stubUnavailable,
} from './view-fixtures';

/**
 * Accessibility checks that need no eyes: every control can be reached with the
 * keyboard and shows that it has the focus, labels and live regions, and the
 * contrast of every text, by day and by night.
 */

interface Focused {
  readonly name: string;
  readonly indicated: boolean;
}

/** Tabs through the screen, recording each stop and whether it is visibly focused. */
async function collectFocus(page: Page, stops: number): Promise<Focused[]> {
  const seen: Focused[] = [];
  for (let step = 0; step < stops; step += 1) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      if (element === null || element === document.body) return null;
      // A box with a button inside shows the focus of its field around both.
      const isOutlined = (one: Element | null): boolean => {
        if (one === null) return false;
        const style = getComputedStyle(one);
        return style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 2;
      };
      const label =
        element.getAttribute('aria-label') ??
        (element instanceof HTMLInputElement
          ? (element.labels?.[0]?.textContent ?? element.placeholder)
          : element.textContent) ??
        '';
      return {
        name: label.replace(/\s+/g, ' ').trim(),
        indicated: isOutlined(element) || isOutlined(element.parentElement),
      };
    });
    if (focused === null) break;
    seen.push(focused);
  }
  return seen;
}

interface Contrast {
  readonly text: string;
  readonly ratio: number;
}

/** The texts on this screen with less contrast than WCAG AA asks for. */
const faintTexts = (page: Page): Promise<readonly Contrast[]> =>
  page.evaluate(() => {
    type Colour = readonly [number, number, number, number];
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    /** Any CSS colour in numbers, also one that is mixed or in another colour space. */
    const parse = (value: string): Colour => {
      if (context === null) throw new Error('there is no canvas');
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = ([r, g, b, a]: Colour, [x, y, z]: Colour): Colour => [
      r * a + x * (1 - a),
      g * a + y * (1 - a),
      b * a + z * (1 - a),
      1,
    ];
    const luminance = ([r, g, b]: Colour): number => {
      const linear = (channel: number): number => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    };
    const backgroundOf = (element: Element | null): Colour => {
      if (element === null) return [255, 255, 255, 1];
      const colour = parse(getComputedStyle(element).backgroundColor);
      return colour[3] === 1 ? colour : over(colour, backgroundOf(element.parentElement));
    };
    const faint: { text: string; ratio: number }[] = [];
    let measured = 0;
    for (const element of document.querySelectorAll('.bloom *')) {
      const text = [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim())
        .join(' ')
        .trim();
      // What is switched off has no required contrast, and hidden text has no colour to see.
      const isVisible = element.checkVisibility({ opacityProperty: true });
      if (text === '' || !isVisible || element.closest(':disabled, .sr-only') !== null) continue;
      measured += 1;
      const background = backgroundOf(element);
      const ink = luminance(over(parse(getComputedStyle(element).color), background));
      const paper = luminance(background);
      const ratio = (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05);
      if (ratio < 4.5) faint.push({ text, ratio });
    }
    if (measured === 0) throw new Error('there is no text to measure');
    return faint;
  });

const SCREENS = [
  {
    name: 'the home page',
    path: '/',
    heading: 'See your repository in bloom',
    controls: ['Repository', 'Analyze', 'Branch or private access', 'facebook/react'],
  },
  {
    name: 'a running analysis',
    path: `/analyses/${FIXTURE_ANALYSIS_ID}`,
    heading: 'Analyzing workspace',
    controls: ['Is it private? Change the token', 'Choose another repository'],
  },
  {
    name: 'a failed analysis',
    path: '/analyses/failed-view',
    heading: 'This analysis failed',
    controls: ['Analyze again', 'Choose another repository'],
  },
  {
    name: 'a missing result',
    path: '/analyses/unavailable-view',
    heading: 'This result isn’t available',
    controls: ['GitHub token', 'Start a new analysis'],
  },
  {
    name: 'an address that is nothing',
    path: '/no-such-page',
    heading: 'Nothing grows here',
    controls: ['Choose a repository'],
  },
  {
    name: 'the summary',
    path: '/analyses/completed-view?view=summary',
    heading: 'fixture/workspace',
    controls: ['Summary', 'Ask', 'Copy link'],
  },
] as const;

test.beforeEach(async ({ page }) => {
  // The live updates of a running analysis keep waiting.
  await stubAnalysis(page, runningAnalysis());
  await page.route(`**/api/v1/analyses/${FIXTURE_ANALYSIS_ID}/events`, () => undefined);
  await stubAnalysis(page, { ...failedAnalysis(), id: 'failed-view' });
  await stubUnavailable(page, 'unavailable-view');
  await stubAnalysis(page, { ...completedAnalysis(), id: 'completed-view' });
  await page.route('**/api/v1/analyses/completed-view/graph', (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
});

for (const { name, path, heading, controls } of SCREENS) {
  test(`${name} can be used with the keyboard alone, and read by day and by night`, async ({
    page,
  }) => {
    await page.goto(path);
    await expect(title(page)).toHaveText(heading);
    // A button that is switched off is skipped, and the examples arrive a little later.
    if (path === '/') {
      await repositoryField(page).fill('honojs/hono');
      await expect(page.getByRole('button', { name: 'facebook/react' })).toBeVisible();
      await page.getByRole('link', { name: 'gitg home' }).focus();
    }
    const focused = await collectFocus(page, 14);
    const names = focused.map((stop) => stop.name);
    for (const control of controls) expect(names).toContain(control);
    expect(focused.filter((stop) => !stop.indicated)).toEqual([]);

    expect(await faintTexts(page)).toEqual([]);
    await page.getByRole('button', { name: /colours$/ }).click();
    await expect.poll(() => faintTexts(page)).toEqual([]);
  });
}

test('the garden and Ask can be used with the keyboard alone, and read by day and by night', async ({
  page,
  request,
}) => {
  const analysis = await analyzeMockRepository(request);
  await page.goto(`/analyses/${analysis.id}`);
  await expect(page.getByLabel('Find a file or folder')).toBeVisible();
  const garden = await collectFocus(page, 14);
  expect(garden.map((stop) => stop.name)).toContain('Find a file or folder');
  expect(garden.filter((stop) => !stop.indicated)).toEqual([]);
  expect(await faintTexts(page)).toEqual([]);

  await page.getByRole('link', { name: 'Ask', exact: true }).click();
  await expect(title(page)).toHaveText('Ask gitg');
  await page.getByRole('button', { name: 'Which files are the most connected?' }).click();
  await expect(page.getByRole('region', { name: 'Most connected files' })).toBeVisible();
  await page.getByRole('link', { name: 'gitg home' }).focus();
  const ask = await collectFocus(page, 30);
  const names = ask.map((stop) => stop.name);
  expect(names).toContain('Ask a question about this analysis');
  expect(names).toContain('How do files group into communities?');
  expect(ask.filter((stop) => !stop.indicated)).toEqual([]);
  expect(await faintTexts(page)).toEqual([]);
  await page.getByRole('button', { name: /colours$/ }).click();
  await expect.poll(() => faintTexts(page)).toEqual([]);
});

test('the form names its fields and says what is wrong', async ({ page }) => {
  await page.goto('/');
  await expect(repositoryField(page)).toHaveAttribute('aria-describedby', 'repository-error');
  await repositoryField(page).fill('https://gitlab.com/o/r');
  await expect(page.getByRole('alert')).toContainText('Only github.com repositories');
  await expect(repositoryField(page)).toHaveAttribute('aria-invalid', 'true');

  await page.getByText('Branch or private access').click();
  await expect(page.getByRole('textbox', { name: 'Branch, tag or commit' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'GitHub token' })).toHaveAccessibleDescription(
    /stays in this tab/,
  );
});

test('progress is a labelled progressbar with a polite live region', async ({ page }) => {
  await page.goto(`/analyses/${FIXTURE_ANALYSIS_ID}`);
  const bar = page.getByRole('progressbar', { name: 'Analysis progress' });
  await expect(bar).toHaveAttribute('aria-valuenow', '30');
  await expect(bar).toHaveAttribute('aria-valuemin', '0');
  await expect(bar).toHaveAttribute('aria-valuemax', '100');
  await expect(page.locator('p[aria-live="polite"][aria-atomic="true"]')).toContainText('30%');
});
