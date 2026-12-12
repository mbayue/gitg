import { expect, type Locator, type Page, test } from '@playwright/test';
import type { AnalysisView } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';

/**
 * Ask, end to end, against the real API and the fake model the e2e server
 * injects. Every answer's numbers come from the same stored analysis the
 * summary read, because the component — not the model — reads them.
 *
 * The suite runs at both project viewports and in both themes. The theme is set
 * before the app boots, so no test ever reads an answer in the wrong palette.
 */

const ASK_PATH = /\/api\/v1\/analyses\/[^/]+\/ask$/;
const ASK_RATE_LIMITED = 'https://gitg.xyz/problems/ask-rate-limited';
const ASK_UNAVAILABLE = 'https://gitg.xyz/problems/ask-unavailable';

type Theme = 'light' | 'dark';

interface RecordedAsk {
  readonly url: string;
}

function recordAskRequests(page: Page): RecordedAsk[] {
  const calls: RecordedAsk[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && ASK_PATH.test(request.url())) {
      calls.push({ url: request.url() });
    }
  });
  return calls;
}

async function openAsk(page: Page, theme: Theme): Promise<Locator> {
  await page.getByRole('button', { name: 'Ask gitg' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ask gitg' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  return dialog;
}

function problem(type: string, status: number): string {
  return JSON.stringify({ type, title: 'Ask', status });
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`ask gitg (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      // Set the palette before the first paint, exactly as a returning visitor
      // would have it stored.
      await page.addInitScript((value: string) => localStorage.setItem('gitg-theme', value), theme);
    });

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

      // The answer streams in; the fake model writes Heading("Files indexed")
      // and Stat("files"), whose value comes from the stored analysis.
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
      await expect(dialog.getByText(files.toLocaleString(), { exact: true })).toBeVisible();

      // The built page must not request the dev-only OpenUI devtools CDN (spike note).
      expect(externalRequests).toEqual([]);
    });

    test('answers every starter with a rich component or the count', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      const files = analysis.counts?.files ?? 0;

      await page.goto(`/analyses/${analysis.id}`);
      let dialog = await openAsk(page, theme);
      const bar = page.getByRole('button', { name: 'Ask gitg' });

      const starters = [
        {
          question: 'How are dependencies split by ecosystem?',
          assert: async (): Promise<void> => {
            await expect(
              dialog.getByRole('figure', { name: /^Dependencies by ecosystem:/ }),
            ).toBeVisible();
            await expect(
              dialog.getByRole('heading', { name: 'Dependencies by ecosystem' }),
            ).toBeVisible();
          },
        },
        {
          question: 'Which dependencies are shared by the most packages?',
          assert: async (): Promise<void> => {
            await expect(
              dialog.getByRole('region', { name: 'Dependencies shared by the most packages' }),
            ).toBeVisible();
          },
        },
        {
          question: 'What went wrong during parsing?',
          assert: async (): Promise<void> => {
            await expect(
              dialog.getByRole('heading', { name: 'Parsing diagnostics' }),
            ).toBeVisible();
            await expect(
              dialog.getByText('No diagnostics were reported for this analysis.'),
            ).toBeVisible();
          },
        },
        {
          question: 'Which packages exist?',
          assert: async (): Promise<void> => {
            await expect(
              dialog.getByRole('region', { name: 'Packages', exact: true }),
            ).toBeVisible();
            await expect(dialog.getByRole('cell', { name: /gitg-mock/ }).first()).toBeVisible();
          },
        },
        {
          question: 'How many files were indexed?',
          assert: async (): Promise<void> => {
            await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
            await expect(dialog.getByText(files.toLocaleString(), { exact: true })).toBeVisible();
          },
        },
      ] as const;

      for (const starter of starters) {
        // A fresh panel each time: starters disappear once an answer exists, and
        // closing must not leave an answer or request behind.
        await dialog.getByRole('button', { name: starter.question }).click();
        await starter.assert();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(bar).toBeFocused();
        await bar.click();
        dialog = page.getByRole('dialog', { name: 'Ask gitg' });
        await expect(dialog).toBeVisible();
      }
    });

    test('tapping a table row asks a new question, and a follow-up chip asks another', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);

      await page.goto(`/analyses/${analysis.id}`);
      const dialog = await openAsk(page, theme);

      // Starter: the shared-dependency ranking, then tap one dependency row.
      await dialog
        .getByRole('button', { name: 'Which dependencies are shared by the most packages?' })
        .click();
      await expect(
        dialog.getByRole('region', { name: 'Dependencies shared by the most packages' }),
      ).toBeVisible();

      await dialog.getByRole('row', { name: 'Ask: Which packages depend on pydantic?' }).click();
      await expect(dialog.getByRole('heading', { name: 'Dependents' })).toBeVisible();
      await expect(dialog.getByRole('region', { name: 'Dependencies', exact: true })).toBeVisible();
      await expect(
        dialog
          .getByRole('region', { name: 'Dependencies', exact: true })
          .getByRole('cell', { name: 'pydantic' }),
      ).toBeVisible();

      // A follow-up chip is another independent question, not a continuation.
      await dialog.getByRole('button', { name: 'Which packages exist?' }).click();
      await expect(dialog.getByRole('region', { name: 'Packages', exact: true })).toBeVisible();
      await expect(dialog.getByRole('cell', { name: /gitg-mock/ }).first()).toBeVisible();
    });

    test('closes the panel with Escape and returns focus to the bar', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);

      await page.goto(`/analyses/${analysis.id}`);
      const bar = page.getByRole('button', { name: 'Ask gitg' });
      await bar.click();

      const dialog = page.getByRole('dialog', { name: 'Ask gitg' });
      await expect(dialog).toBeVisible();

      await page.keyboard.press('Escape');

      await expect(dialog).toBeHidden();
      await expect(bar).toBeFocused();
      await expect(page.getByRole('heading', { name: analysis.repository.fullName })).toBeVisible();
    });

    test('sends nothing when the page opens or is refreshed', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      const calls = recordAskRequests(page);

      await page.goto(`/analyses/${analysis.id}`);
      await expect(page.getByRole('button', { name: 'Ask gitg' })).toBeVisible();
      await page.reload();
      await expect(page.getByRole('button', { name: 'Ask gitg' })).toBeVisible();

      expect(calls).toEqual([]);
    });

    test('shows a character count, refuses empty input and caps the question', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);
      const calls = recordAskRequests(page);

      await page.goto(`/analyses/${analysis.id}`);
      const dialog = await openAsk(page, theme);
      const input = dialog.getByLabel('Your question');
      const send = dialog.getByRole('button', { name: 'Send' });

      await expect(input).toBeFocused();
      await expect(dialog.locator('#ask-count')).toHaveText('0/300');
      await expect(send).toBeDisabled();

      await input.fill('   ');
      await expect(send).toBeDisabled();
      await input.press('Enter');
      expect(calls).toEqual([]);

      await input.fill('');
      await page.keyboard.insertText('a'.repeat(305));
      await expect(input).toHaveValue('a'.repeat(300));
      await expect(dialog.locator('#ask-count')).toHaveText('300/300');
      expect(calls).toEqual([]);
    });

    test('cancel stops a streaming answer in the feed', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);

      await page.goto(`/analyses/${analysis.id}`);
      const dialog = await openAsk(page, theme);
      await dialog.getByLabel('Your question').fill('How many packages are there? slow');
      await dialog.getByRole('button', { name: 'Send' }).click();

      await expect(dialog.getByText('Thinking…')).toBeVisible();
      await dialog.getByRole('button', { name: /^Stop answering/ }).click();

      await expect(dialog.getByText('Answer stopped.')).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^Stop answering/ })).toHaveCount(0);
      // Nothing keeps arriving after the stop.
      await page.waitForTimeout(800);
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toHaveCount(0);
    });

    test('a mid-stream failure offers a retry for that answer only', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      // The fake fails once per distinct prompt, so each project and theme gets its own.
      const question = `How many files were indexed? fail once ${test.info().project.name} ${theme}`;

      await page.goto(`/analyses/${analysis.id}`);
      const dialog = await openAsk(page, theme);
      await dialog.getByLabel('Your question').fill(question);
      await dialog.getByRole('button', { name: 'Send' }).click();

      const alert = dialog.getByRole('alert');
      await expect(alert).toContainText('Ask could not finish that answer');
      await expect(dialog.getByText(question, { exact: true })).toHaveCount(1);

      await alert.getByRole('button', { name: 'Try again' }).click();

      await expect(alert).toHaveCount(0);
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
      await expect(dialog.getByText(question, { exact: true })).toHaveCount(1);
    });

    test('rate-limited shows the reset time while cached starters keep working', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);

      await page.route(ASK_PATH, async (route) => {
        const body = route.request().postDataJSON() as { question?: string };
        if (body.question?.includes('rate limited') === true) {
          await route.fulfill({
            status: 429,
            contentType: 'application/problem+json',
            headers: { 'retry-after': '120' },
            body: problem(ASK_RATE_LIMITED, 429),
          });
          return;
        }
        await route.continue();
      });

      await page.goto(`/analyses/${analysis.id}`);
      const dialog = await openAsk(page, theme);
      const starter = dialog.getByRole('button', { name: 'How many files were indexed?' });
      await starter.click();
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toHaveCount(1);

      await dialog.getByLabel('Your question').fill('Please rate limited me');
      await dialog.getByRole('button', { name: 'Send' }).click();

      const notice = dialog.getByRole('alert');
      await expect(notice).toContainText('resets in about 2 minutes');
      await expect(notice).toContainText(/around \d{1,2}:\d{2}/);
      await expect(dialog.getByText('Please rate limited me')).toHaveCount(0);

      // The starter list stays available, and the cached answer still arrives.
      await expect(starter).toBeVisible();
      await starter.click();
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toHaveCount(2);
      await expect(notice).toHaveCount(0);
    });

    test('unavailable shows a calm message while cached starters keep working', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);

      await page.route(ASK_PATH, async (route) => {
        const body = route.request().postDataJSON() as { question?: string };
        if (body.question?.includes('unavailable') === true) {
          await route.fulfill({
            status: 503,
            contentType: 'application/problem+json',
            body: problem(ASK_UNAVAILABLE, 503),
          });
          return;
        }
        await route.continue();
      });

      await page.goto(`/analyses/${analysis.id}`);
      const dialog = await openAsk(page, theme);
      const starter = dialog.getByRole('button', { name: 'How many files were indexed?' });
      await starter.click();
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toHaveCount(1);

      await dialog.getByLabel('Your question').fill('Is Ask unavailable?');
      await dialog.getByRole('button', { name: 'Send' }).click();

      await expect(dialog.getByRole('status')).toContainText(
        'Ask is not available on this server right now. The rest of the summary still works.',
      );
      await expect(dialog.getByRole('button', { name: 'Try again' })).toHaveCount(0);

      await expect(starter).toBeVisible();
      await starter.click();
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toHaveCount(2);
    });

    test('is hidden with a public-only explanation when a GitHub token is in use', async ({
      page,
    }) => {
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.getByRole('textbox', { name: 'Repository' }).fill('mock/gitg');
      await page.getByText('Branch or private access').click();
      await page.getByRole('textbox', { name: 'GitHub token' }).fill('ghp_ask_hidden_token');
      await page.getByRole('button', { name: /^(Analyze|Checking…)$/ }).click();

      await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible({
        timeout: 45_000,
      });
      await expect(
        page.getByText('Ask gitg is public-only, so it is hidden while a GitHub token is in use.'),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Ask gitg' })).toHaveCount(0);
    });

    test('docks beside the summary on desktop and fills the phone sheet', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);
      await page.goto(`/analyses/${analysis.id}`);
      const dialog = await openAsk(page, theme);

      const viewport = page.viewportSize();
      expect(viewport).not.toBeNull();
      const dialogBox = await dialog.boundingBox();
      expect(dialogBox).not.toBeNull();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);

      if ((viewport?.width ?? 0) >= 1024 && (viewport?.height ?? 0) >= 760) {
        // The h1 is the card's first child, so its parent is the summary card.
        const card = page
          .getByRole('heading', { name: analysis.repository.fullName })
          .locator('xpath=..');
        const cardBox = await card.boundingBox();
        expect(cardBox).not.toBeNull();
        // The column sits past the summary card instead of covering it.
        expect((dialogBox?.x ?? 0) + 1).toBeGreaterThanOrEqual(
          (cardBox?.x ?? 0) + (cardBox?.width ?? 0),
        );
        // The one-screen layout still fits the window.
        const pageFits = await page.evaluate(
          () => document.documentElement.scrollHeight <= window.innerHeight + 1,
        );
        expect(pageFits).toBe(true);

        // The Path column gives way beside the panel instead of breaking paths
        // mid-word, and the package table does not scroll horizontally either.
        await expect(page.getByRole('columnheader', { name: 'Path' })).toHaveCount(0);
        const packages = page.getByRole('region', { name: /^\d+ packages$/ });
        const squeeze = await packages.evaluate(
          (element) => element.scrollWidth - element.clientWidth,
        );
        expect(squeeze).toBeLessThanOrEqual(0);
      } else {
        expect(dialogBox?.height ?? 0).toBeGreaterThanOrEqual((viewport?.height ?? 0) - 1);
      }
    });

    test('reaches Ask, asks and closes with the keyboard, and announces the answer', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);
      await page.goto(`/analyses/${analysis.id}`);

      const bar = page.getByRole('button', { name: 'Ask gitg' });
      await bar.focus();
      await page.keyboard.press('Enter');

      const dialog = page.getByRole('dialog', { name: 'Ask gitg' });
      const input = dialog.getByLabel('Your question');
      await expect(input).toBeFocused();
      await page.keyboard.type('How many files were indexed?');
      await page.keyboard.press('Enter');

      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
      await expect(page.locator('#ask-announcer')).toContainText(
        'Answer ready for “How many files were indexed?”.',
      );

      // The follow-up chip is reachable and activatable from the keyboard too.
      const chip = dialog.getByRole('button', { name: 'What went wrong during parsing?' });
      await chip.focus();
      await page.keyboard.press('Enter');
      await expect(dialog.getByRole('heading', { name: 'Parsing diagnostics' })).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(bar).toBeFocused();
    });

    test('respects reduced motion and still shows the answer', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`/analyses/${analysis.id}`);
      const dialog = await openAsk(page, theme);

      const animation = await dialog.evaluate((element) => getComputedStyle(element).animationName);
      expect(animation).toBe('none');

      await dialog.getByRole('button', { name: 'How many files were indexed?' }).click();
      await expect(dialog.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
    });
  });
}
