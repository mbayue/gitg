import { expect, test } from '@playwright/test';
import type { AnalysisView } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';

/**
 * Ask, end to end, against the real API and the fake model the e2e server
 * injects. The answer's number must equal the summary's, because the component
 * reads the same stored analysis.
 */
test.describe('ask gitg', () => {
  test('asks a typed question and shows a Stat equal to the summary count', async ({
    page,
    request,
  }) => {
    const analysis: AnalysisView = await analyzeMockRepository(request);
    const files = analysis.counts?.files ?? 0;

    const configuredBase = test.info().project.use.baseURL;
    const appOrigin = configuredBase === undefined ? null : new URL(configuredBase).origin;
    const externalRequests: string[] = [];
    page.on('request', (outgoing) => {
      if (appOrigin !== null && new URL(outgoing.url()).origin !== appOrigin) {
        externalRequests.push(outgoing.url());
      }
    });

    await page.goto(`/analyses/${analysis.id}`);

    await expect(page.getByRole('button', { name: 'Ask gitg' })).toBeVisible();
    await page.getByRole('button', { name: 'Ask gitg' }).click();

    const dialog = page.getByRole('dialog', { name: 'Ask gitg' });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText('Your question and a short summary go to an AI provider.'),
    ).toBeVisible();

    await dialog.getByLabel('Your question').fill('How many files were indexed?');
    await dialog.getByRole('button', { name: 'Send' }).click();

    // The answer streams in; the fixed model writes Heading("Files indexed")
    // and Stat("files"), whose value comes from the stored analysis.
    await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
    await expect(dialog.getByText(files.toLocaleString(), { exact: true })).toBeVisible();

    // The built page must not request the dev-only OpenUI devtools CDN (spike note).
    expect(externalRequests).toEqual([]);
  });

  test('answers a starter question without typing', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);
    await page.getByRole('button', { name: 'Ask gitg' }).click();

    const dialog = page.getByRole('dialog', { name: 'Ask gitg' });
    await dialog.getByRole('button', { name: 'How many files were indexed?' }).click();

    await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
  });

  test('closes the panel with Escape and leaves the summary in place', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}`);
    await page.getByRole('button', { name: 'Ask gitg' }).click();

    const dialog = page.getByRole('dialog', { name: 'Ask gitg' });
    await expect(dialog).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: analysis.repository.fullName })).toBeVisible();
  });
});
