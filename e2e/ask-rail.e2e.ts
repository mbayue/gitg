import { expect, type Locator, type Page, test } from '@playwright/test';
import { analyzeMockRepository, title, views } from './helpers';

/**
 * Ask, end to end, beside the flowers. Starters and rows are fixed templates gitg
 * writes itself and cost no model call, so they answer even while Ask is
 * rate-limited or unavailable; only typed questions reach the fake model.
 * `bloom-ask` tests what an answer does to the flowers.
 */

const ASK_PATH = /\/api\/v1\/analyses\/[^/]+\/ask$/;
const ASK_RATE_LIMITED = 'https://gitg.xyz/problems/ask-rate-limited';
const ASK_UNAVAILABLE = 'https://gitg.xyz/problems/ask-unavailable';

function recordAskRequests(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && ASK_PATH.test(request.url())) calls.push(request.url());
  });
  return calls;
}

function rail(page: Page): Locator {
  return page.getByRole('complementary', { name: 'Ask gitg' });
}

function starters(page: Page): Locator {
  return page.getByRole('list', { name: 'Suggested questions' });
}

/** Opens Ask, as a person does, from the address of an analysis. */
async function openAsk(page: Page, analysisId: string): Promise<void> {
  await page.goto(`/analyses/${analysisId}`);
  await views(page).getByRole('link', { name: 'Ask', exact: true }).click();
  await expect(title(page)).toHaveText('Ask gitg');
}

/** What is typed in the box, sent with its button. */
async function ask(page: Page, question: string): Promise<void> {
  await page.getByLabel('Ask a question about this analysis').fill(question);
  await rail(page).getByRole('button', { name: 'Ask', exact: true }).click();
}

function problem(type: string, status: number): string {
  return JSON.stringify({ type, title: 'Ask', status });
}

test.describe('ask', () => {
  test('answers a typed question and shows its program provenance', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    const files = analysis.counts?.files ?? 0;

    await openAsk(page, analysis.id);

    await ask(page, 'How many files were indexed?');

    const card = rail(page).getByLabel('Answer: How many files were indexed?');
    await expect(card.getByText('AI answer')).toBeVisible();
    await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
    await expect(card.getByText(files.toLocaleString(), { exact: true })).toBeVisible();

    await card.getByText('View answer details').click();
    await expect(card.locator('pre')).toContainText('Stat("files")');
  });

  test('answers every fixed starter without a model call', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    await openAsk(page, analysis.id);
    const calls = recordAskRequests(page);

    for (const [question, list] of [
      ['Which files are the most connected?', 'Most connected files'],
      ['How do files group into communities?', 'Communities'],
      ['What kinds of files are in this repository?', 'Files by kind'],
    ] as const) {
      await starters(page).getByRole('button', { name: question }).click();
      const answer = rail(page).getByLabel(`Answer: ${question}`);
      await expect(answer.getByText('Instant answer')).toBeVisible();
      await expect(
        answer.getByRole('region', { name: list, exact: true }).getByRole('button').first(),
      ).toBeVisible();
      // What was asked is not suggested again.
      await expect(starters(page).getByRole('button', { name: question })).toHaveCount(0);
    }
    const issues = 'What issues were found during analysis?';
    await starters(page).getByRole('button', { name: issues }).click();
    await expect(rail(page).getByLabel(`Answer: ${issues}`)).toContainText(/diagnostics|times?/i);
    expect(calls).toEqual([]);
  });

  test('a row answers locally without another model call', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    await openAsk(page, analysis.id);
    const calls = recordAskRequests(page);

    await ask(page, 'Which packages depend on react-dom?');
    await rail(page)
      .getByRole('region', { name: 'Dependencies', exact: true })
      .getByRole('listitem')
      .first()
      .getByRole('button')
      .click();
    const local = rail(page).getByRole('article').last();
    await expect(
      local.getByRole('heading', { name: /^Which packages depend on .+\?$/ }),
    ).toBeVisible();
    await expect(local.getByText('Instant answer')).toBeVisible();
    expect(calls).toHaveLength(1);
  });

  test('shows a character count, refuses empty input and caps the question', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await openAsk(page, analysis.id);
    const calls = recordAskRequests(page);

    const input = page.getByLabel('Ask a question about this analysis');
    const send = rail(page).getByRole('button', { name: 'Ask', exact: true });
    await expect(page.locator('#ask-count')).toHaveText('0/300');
    await expect(send).toBeDisabled();
    // The privacy line stays in view and is read with the field.
    await expect(page.locator('#ask-privacy')).toBeVisible();
    await expect(page.locator('#ask-privacy')).toHaveText(
      'Typed questions, the answer you follow up on and a short summary go to an AI provider.',
    );
    await expect(input).toHaveAccessibleDescription(/go to an AI provider\..*0\/300/);

    await input.fill('   ');
    await expect(send).toBeDisabled();
    await input.press('Enter');
    expect(calls).toEqual([]);

    await input.fill('');
    await page.keyboard.insertText('a'.repeat(305));
    await expect(input).toHaveValue('a'.repeat(300));
    await expect(page.locator('#ask-count')).toHaveText('300/300');
    expect(calls).toEqual([]);
  });

  test('a typed follow-up carries the answer on screen, and can start fresh instead', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);
    const bodies: { question: string; previous?: { question: string; program: string } }[] = [];
    page.on('request', (sent) => {
      if (sent.method() === 'POST' && ASK_PATH.test(sent.url())) bodies.push(sent.postDataJSON());
    });

    await openAsk(page, analysis.id);
    const input = page.getByLabel('Ask a question about this analysis');
    const link = page.locator('#ask-follow-up');
    await expect(link).toHaveCount(0);

    await ask(page, 'Which packages depend on react-dom?');
    await expect(link).toHaveText('Following up on “Which packages depend on react-dom?”');

    await ask(page, 'only the dev ones');
    const narrowed = rail(page).getByLabel('Answer: only the dev ones');
    await expect(narrowed.getByRole('heading', { name: 'Development dependencies' })).toBeVisible();
    expect(bodies[0]?.previous).toBeUndefined();
    expect(bodies[1]?.previous?.question).toBe('Which packages depend on react-dom?');
    expect(bodies[1]?.previous?.program).toContain('DependencyTable()');

    await page.getByRole('button', { name: 'Start fresh' }).click();
    await expect(link).toHaveCount(0);
    await expect(input).toBeFocused();
    await ask(page, 'How many files were indexed?');
    await expect(rail(page).getByRole('heading', { name: 'Files indexed' })).toBeVisible();
    expect(bodies[2]?.previous).toBeUndefined();
  });

  test('never carries a selected file or a tapped row to the model', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await openAsk(page, analysis.id);
    const link = page.locator('#ask-follow-up');

    await starters(page)
      .getByRole('button', { name: 'Which files are the most connected?' })
      .click();
    await expect(link).toHaveText('Following up on “Which files are the most connected?”');
    await rail(page)
      .getByRole('region', { name: 'Most connected files' })
      .getByRole('button')
      .first()
      .click();
    await starters(page)
      .getByRole('button', { name: /^What imports / })
      .click();
    await expect(rail(page).getByRole('region', { name: /^Files that import / })).toBeVisible();
    await expect(link).toHaveCount(0);

    const sent = page.waitForRequest((candidate) => ASK_PATH.test(candidate.url()));
    await ask(page, 'How many files were indexed?');
    expect((await sent).postDataJSON()).toEqual({ question: 'How many files were indexed?' });
  });

  test('an answer with nothing to show says so and offers a retry', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    const question = 'Please write prose about this';

    await openAsk(page, analysis.id);
    const calls = recordAskRequests(page);

    await ask(page, question);

    const card = rail(page).getByLabel(`Answer: ${question}`);
    await expect(card.getByText(/gitg could not turn that into an answer\./)).toBeVisible();
    await expect(card).not.toContainText('Sorry, I would rather');
    // Nothing useful is on screen, so there is nothing to follow up on.
    await expect(page.locator('#ask-follow-up')).toHaveCount(0);

    await card.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => calls.length).toBe(2);
    await expect(card.getByText(/gitg could not turn that into an answer\./)).toBeVisible();
  });

  test('cancel stops a streaming answer in the rail', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await openAsk(page, analysis.id);

    await ask(
      page,
      `How many packages are there? slow ${test.info().project.name} ${crypto.randomUUID()}`,
    );
    await expect(rail(page).getByText('Thinking…')).toBeVisible();

    await page.getByRole('button', { name: 'Stop answering' }).click();
    await expect(rail(page).getByText('Answer stopped.')).toBeVisible();
    await page.waitForTimeout(1_200);
    await expect(rail(page).getByRole('heading', { name: 'Files indexed' })).toHaveCount(0);
  });

  test('a mid-stream failure offers a retry for that answer only', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    const question = `How many files were indexed? fail once ${test.info().project.name} ${crypto.randomUUID()}`;

    await openAsk(page, analysis.id);

    await ask(page, question);

    const card = rail(page).getByLabel(`Answer: ${question}`);
    await expect(card.getByText(/Ask could not finish that answer/)).toBeVisible();
    await card.getByRole('button', { name: 'Try again' }).click();

    await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
    await expect(card.getByText('AI answer')).toBeVisible();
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

    await openAsk(page, analysis.id);

    await ask(page, 'Please rate limited me');

    const notice = rail(page).getByRole('alert');
    await expect(notice).toContainText('resets in about 2 minutes');
    await expect(notice).toContainText(/around \d{1,2}:\d{2}/);

    await starters(page)
      .getByRole('button', { name: 'What issues were found during analysis?' })
      .click();
    await expect(rail(page).getByText('Instant answer')).toBeVisible();
    await expect(rail(page).getByRole('alert')).toHaveCount(0);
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

    await openAsk(page, analysis.id);

    await ask(page, 'Is Ask unavailable?');
    await expect(rail(page).getByRole('alert')).toContainText(
      'Ask is not available right now. You can keep exploring the garden.',
    );

    await starters(page)
      .getByRole('button', { name: 'Which files are the most connected?' })
      .click();
    await expect(rail(page).getByRole('region', { name: 'Most connected files' })).toBeVisible();
  });
});
