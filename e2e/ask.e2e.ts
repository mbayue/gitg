import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';
import type { AnalysisView, WorldIsland, WorldView } from '@/api/contracts';
import { analyzeMockRepository } from './helpers';
import { FOLDER_WORLD } from './world-fixtures';

/**
 * Ask, end to end, inside the World. Every starter, Island tap and follow-up
 * is a fixed template gitg writes itself; only a typed question reaches the
 * model (the fake one the e2e server injects). Every number still comes from
 * the stored analysis, because the component reads it.
 */

const ASK_PATH = /\/api\/v1\/analyses\/[^/]+\/ask$/;
const ASK_RATE_LIMITED = 'https://gitg.xyz/problems/ask-rate-limited';
const ASK_UNAVAILABLE = 'https://gitg.xyz/problems/ask-unavailable';

type Theme = 'light' | 'dark';

function recordAskRequests(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && ASK_PATH.test(request.url())) calls.push(request.url());
  });
  return calls;
}

async function openWorld(page: Page, theme: Theme): Promise<Locator> {
  await page.getByRole('button', { name: 'Ask gitg' }).click();
  const world = page.getByRole('region', { name: 'Repository world' });
  await expect(world).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  return world;
}

function answerCard(page: Page): Locator {
  return page.getByRole('region', { name: 'Answer' });
}

function nextQuestions(page: Page): Locator {
  return page.getByRole('region', { name: 'Next questions' });
}

function problem(type: string, status: number): string {
  return JSON.stringify({ type, title: 'Ask', status });
}

/** The success envelope `GET /analyses/:id/world` returns; its shape is route-tested there. */
interface WorldBody {
  readonly data: WorldView;
}

/** The World the screen draws, read from the same route the app reads. */
async function readWorld(request: APIRequestContext, analysisId: string): Promise<WorldView> {
  const response = await request.get(`/api/v1/analyses/${analysisId}/world`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as WorldBody;
  return body.data;
}

function largestIsland(world: WorldView): WorldIsland {
  const island = [...world.islands].sort(
    (left, right) => right.files - left.files || left.key.localeCompare(right.key),
  )[0];
  if (island === undefined) throw new Error('the fixture World has no islands');
  return island;
}

/**
 * What `BridgeTable` says for the named Island, from the World data: every
 * bridge into it in a package World is one package; in a folder World each
 * bridge is one import link.
 */
function bridgeCountText(world: WorldView, count: number): string {
  if (count === 0) return 'No bridges connect this island.';
  if (world.level === 'packages') return `${count} ${count === 1 ? 'package' : 'packages'}.`;
  return `${count} ${count === 1 ? 'bridge' : 'bridges'}.`;
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`ask gitg in the world (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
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
      await openWorld(page, theme);

      const card = answerCard(page);
      await page.getByLabel('Your question').fill('How many files were indexed?');
      await page.getByRole('button', { name: 'Send' }).click();

      await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
      await expect(card.getByText(files.toLocaleString(), { exact: true })).toBeVisible();
      expect(externalRequests).toEqual([]);
    });

    test('answers every fixed folder starter without a model call', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      const world = await readWorld(request, analysis.id);
      const largest = largestIsland(world);
      const islandQuestion = `What does ${largest.label} contain?`;

      await page.goto(`/analyses/${analysis.id}`);
      await openWorld(page, theme);
      const calls = recordAskRequests(page);
      const starters = nextQuestions(page);
      const card = answerCard(page);

      await starters.getByRole('button', { name: 'Where do the most files live?' }).click();
      await expect(
        card.getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
      ).toBeVisible();
      await expect(
        card.getByText(
          `${world.islands.length.toLocaleString()} ${
            world.islands.length === 1 ? 'island' : 'islands'
          }.`,
        ),
      ).toBeVisible();
      await expect(card.getByText(largest.label, { exact: true })).toBeVisible();

      await starters.getByRole('button', { name: 'Which folders import each other most?' }).click();
      await expect(
        card.getByRole('heading', { level: 3, name: 'Bridges between islands', exact: true }),
      ).toBeVisible();
      await expect(
        card.getByText(
          world.bridges.length === 0
            ? 'No bridges join these islands.'
            : bridgeCountText(world, world.bridges.length),
        ),
      ).toBeVisible();

      await starters.getByRole('button', { name: 'What went wrong during parsing?' }).click();
      await expect(
        card.getByRole('heading', { level: 3, name: 'Parsing diagnostics', exact: true }),
      ).toBeVisible();

      await starters.getByRole('button', { name: islandQuestion }).click();
      await expect(
        card.getByRole('heading', { level: 2, name: islandQuestion, exact: true }),
      ).toBeVisible();
      await expect(
        card.getByRole('heading', { level: 3, name: 'Inside the island', exact: true }),
      ).toBeVisible();

      expect(calls).toEqual([]);
    });

    test('a table row asks a new typed question without losing the World', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);
      await page.goto(`/analyses/${analysis.id}`);
      await openWorld(page, theme);
      const card = answerCard(page);
      const calls = recordAskRequests(page);

      await page.getByRole('button', { name: /repository root: ask what it depends on/ }).click();
      await expect(card.getByRole('heading', { name: 'Declared dependencies' })).toBeVisible();
      await card.getByRole('row', { name: 'Ask: Which packages depend on react?' }).click();

      await expect(card.getByRole('heading', { name: 'Dependents' })).toBeVisible();
      expect(calls).toHaveLength(1);
      await expect(page.getByRole('region', { name: 'Repository world' })).toBeVisible();
    });

    test('a typed question combines Focus, Haze and two cards', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      await page.route(`**/api/v1/analyses/${analysis.id}/world`, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: FOLDER_WORLD }),
        }),
      );
      await page.goto(`/analyses/${analysis.id}`);
      await openWorld(page, theme);
      const calls = recordAskRequests(page);
      const card = answerCard(page);

      // The demo's first typed question: one program that focuses the largest
      // Islands, hazes the rest and pins two cards.
      await page
        .getByLabel('Your question')
        .fill('Where do the most files live, and where did parsing go wrong?');
      await page.getByRole('button', { name: 'Send' }).click();

      await expect(card.getByRole('heading', { level: 3, name: 'Largest islands' })).toBeVisible();
      await expect(
        card.getByRole('heading', { level: 3, name: 'Parsing diagnostics' }),
      ).toBeVisible();
      await expect(page.locator('.world-label-glow:visible')).toHaveCount(3);
      await expect(page.locator('.world-badge:visible')).toHaveText([
        '2 issues',
        '47 files',
        '40 files',
      ]);
      await expect(card.locator('tbody tr')).toHaveCount(FOLDER_WORLD.islands.length);
      expect(calls).toHaveLength(1);
    });

    test('shows a character count, refuses empty input and caps the question', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);
      const calls = recordAskRequests(page);
      await page.goto(`/analyses/${analysis.id}`);
      await openWorld(page, theme);

      const input = page.getByLabel('Your question');
      const send = page.getByRole('button', { name: 'Send' });
      await expect(input).toBeFocused();
      await expect(page.locator('#world-ask-count')).toHaveText('0/300');
      await expect(send).toBeDisabled();

      await input.fill('   ');
      await expect(send).toBeDisabled();
      await input.press('Enter');
      expect(calls).toEqual([]);

      await input.fill('');
      await page.keyboard.insertText('a'.repeat(305));
      await expect(input).toHaveValue('a'.repeat(300));
      await expect(page.locator('#world-ask-count')).toHaveText('300/300');
      expect(calls).toEqual([]);
    });

    test('cancel stops a streaming answer in the card', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      await page.goto(`/analyses/${analysis.id}`);
      await openWorld(page, theme);
      const card = answerCard(page);

      await page.getByLabel('Your question').fill('How many packages are there? slow');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(card.getByText('Thinking…')).toBeVisible();

      await card.getByRole('button', { name: /^Stop answering/ }).click();
      await expect(card.getByText('Answer stopped.')).toBeVisible();
      await page.waitForTimeout(800);
      await expect(card.getByRole('heading', { name: 'Files indexed' })).toHaveCount(0);
    });

    test('a mid-stream failure offers a retry for that answer only', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      const question = `How many files were indexed? fail once ${test.info().project.name} ${theme} ${crypto.randomUUID()}`;
      await page.goto(`/analyses/${analysis.id}`);
      await openWorld(page, theme);
      const card = answerCard(page);

      await page.getByLabel('Your question').fill(question);
      await page.getByRole('button', { name: 'Send' }).click();

      const alert = card.getByRole('alert');
      await expect(alert).toContainText('Ask could not finish that answer');
      await alert.getByRole('button', { name: 'Try again' }).click();

      await expect(alert).toHaveCount(0);
      await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
      await expect(page.getByRole('button', { name: `v1${question}` })).toHaveCount(1);
    });

    test('rate-limited shows the reset time while the fixed starters keep working', async ({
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
      await openWorld(page, theme);
      const card = answerCard(page);

      await page.getByLabel('Your question').fill('Please rate limited me');
      await page.getByRole('button', { name: 'Send' }).click();

      const notice = card.getByRole('alert');
      await expect(notice).toContainText('resets in about 2 minutes');
      await expect(notice).toContainText(/around \d{1,2}:\d{2}/);

      await nextQuestions(page)
        .getByRole('button', { name: 'What went wrong during parsing?' })
        .click();
      await expect(card.getByRole('heading', { name: 'Parsing diagnostics' })).toBeVisible();
      await expect(card.getByRole('alert')).toHaveCount(0);
    });

    test('unavailable shows a calm message while the fixed starters keep working', async ({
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
      await openWorld(page, theme);
      const card = answerCard(page);

      await page.getByLabel('Your question').fill('Is Ask unavailable?');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(card.getByRole('alert')).toContainText(
        'Ask is not available on this server right now. The rest of the summary still works.',
      );

      await nextQuestions(page)
        .getByRole('button', { name: 'Where do the most files live?' })
        .click();
      await expect(
        card.getByRole('heading', { level: 3, name: 'Largest islands', exact: true }),
      ).toBeVisible();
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

    test('lays the World out without horizontal scrolling at either viewport', async ({
      page,
      request,
    }) => {
      const analysis = await analyzeMockRepository(request);
      await page.goto(`/analyses/${analysis.id}`);
      await openWorld(page, theme);

      const viewport = page.viewportSize();
      expect(viewport).not.toBeNull();
      const layout = await page.evaluate(() => {
        const overflow =
          document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const card = document
          .querySelector('section[aria-label="Answer"]')
          ?.getBoundingClientRect();
        const form = document.querySelector('form')?.getBoundingClientRect();
        const labels = [...document.querySelectorAll('.world-label')].map((label) => {
          const box = label.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
        });
        return {
          overflow,
          card:
            card === undefined
              ? null
              : { left: card.left, top: card.top, right: card.right, bottom: card.bottom },
          form:
            form === undefined
              ? null
              : { left: form.left, top: form.top, right: form.right, bottom: form.bottom },
          labels,
        };
      });

      expect(layout.overflow).toBeLessThanOrEqual(0);
      expect(layout.card).not.toBeNull();
      expect(layout.form).not.toBeNull();
      if (layout.card !== null && layout.form !== null) {
        const separate =
          layout.card.bottom <= layout.form.top + 1 ||
          layout.card.right <= layout.form.left + 1 ||
          layout.card.left >= layout.form.right - 1;
        expect(separate).toBe(true);
      }
      for (const label of layout.labels) {
        expect(label.left).toBeGreaterThanOrEqual(-1);
        expect(label.right).toBeLessThanOrEqual((viewport?.width ?? 0) + 1);
      }
    });

    test('reaches the World, asks and leaves with the keyboard', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      await page.goto(`/analyses/${analysis.id}`);

      const bar = page.getByRole('button', { name: 'Ask gitg' });
      await bar.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('region', { name: 'Repository world' })).toBeVisible();

      const card = answerCard(page);
      await expect(page.getByLabel('Your question')).toBeFocused();
      await page.keyboard.type('How many files were indexed?');
      await page.keyboard.press('Enter');
      await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(page.getByRole('region', { name: 'Analysis summary' })).toBeVisible();
      await expect(bar).toBeFocused();
    });

    test('respects reduced motion and still shows the answer', async ({ page, request }) => {
      const analysis = await analyzeMockRepository(request);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`/analyses/${analysis.id}`);
      await openWorld(page, theme);

      const duration = await page
        .getByTestId('world')
        .evaluate((canvas) => getComputedStyle(canvas).transitionDuration);
      expect(duration).toBe('0s');

      const card = answerCard(page);
      await page.getByLabel('Your question').fill('How many files were indexed?');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
    });
  });
}
