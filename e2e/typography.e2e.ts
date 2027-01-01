import { expect, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

/**
 * Tailwind reads `text-[var(--x)]` as a colour, so a type-scale token used that
 * way silently never sets a size. These checks pin the rendered sizes and the
 * validation colour so a regression shows up as a failing test, not a screenshot.
 */
test.describe('type scale', () => {
  test('renders the summary title from fluid clamp and counts at the display size', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    await page.goto(`/analyses/${analysis.id}`);
    await expect(page.getByText('Files indexed')).toBeVisible();

    const sizes = await page.evaluate(() => {
      const px = (element: Element | null): number =>
        element === null ? 0 : Number.parseFloat(getComputedStyle(element).fontSize);
      return {
        title: px(document.querySelector('h1')),
        count: px(document.querySelector('dd')),
        label: px(document.querySelector('dt')),
      };
    });

    const viewportWidth = page.viewportSize()?.width ?? 0;
    expect(sizes.title).toBeCloseTo(Math.min(48, Math.max(36, viewportWidth * 0.04)), 0);
    expect(sizes.count).toBe(28);
    expect(sizes.label).toBe(13);
  });

  test('shows a validation message in the danger colour', async ({ page }) => {
    await page.goto('/');
    await page.locator('#repository').fill('https://gitlab.com/o/r');
    const alert = page.getByRole('alert').first();
    await expect(alert).toContainText('github.com');

    const colours = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--danger)';
      document.body.append(probe);
      const danger = getComputedStyle(probe).color;
      probe.remove();
      const message = document.querySelector('[role="alert"]');
      return { danger, message: message === null ? '' : getComputedStyle(message).color };
    });

    expect(colours.message).toBe(colours.danger);
  });
});
