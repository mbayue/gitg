import { expect, type Locator, type Page, test } from '@playwright/test';
import { analyzeMockRepository, BEFORE_BLOOM } from './helpers';

test.use(BEFORE_BLOOM);

// The lazy workspace chunk (Sigma) parses slowly on first load under
// SwiftShader, so the wait for the workspace after each `page.goto` uses this
// longer timeout instead of failing cold. `expect.configure` returns a new
// `expect`; it does not change the global one.
const expectSlow = expect.configure({ timeout: 30_000 });

/**
 * Ask, end to end, in the docked graph rail (ported from the deleted M5.5
 * `ask.e2e.ts`). Starters and table rows are fixed templates gitg writes
 * itself and cost no model call, so they answer even while Ask is
 * rate-limited or unavailable; only typed questions reach the fake model.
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

function problem(type: string, status: number): string {
  return JSON.stringify({ type, title: 'Ask', status });
}

test.describe('ask rail', () => {
  test('answers a typed question and shows its program provenance', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    const files = analysis.counts?.files ?? 0;

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();

    await page
      .getByLabel('Ask a question about this analysis')
      .fill('How many files were indexed?');
    await page.getByRole('button', { name: 'Ask' }).click();

    const card = rail(page).getByLabel('Answer: How many files were indexed?');
    await expect(card.getByText('AI answer')).toBeVisible();
    await expect(card.getByRole('heading', { name: 'Files indexed' })).toBeVisible();
    await expect(card.getByText(files.toLocaleString(), { exact: true })).toBeVisible();

    await card.getByText('View answer details').click();
    await expect(card.locator('pre')).toContainText('Stat("files")');
  });

  test('answers every fixed starter without a model call', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    await starters(page)
      .getByRole('button', { name: 'Which files are the most connected?' })
      .click();
    await expect(rail(page).getByText('Instant answer').first()).toBeVisible();
    await expect(
      rail(page).getByRole('heading', { name: 'Most connected files' }).first(),
    ).toBeVisible();
    await expect(
      rail(page)
        .getByRole('row', { name: /^Select / })
        .first(),
    ).toBeVisible();

    await starters(page)
      .getByRole('button', { name: 'How do files group into communities?' })
      .click();
    await expect(
      rail(page).getByRole('heading', { name: 'Communities', exact: true }),
    ).toBeVisible();
    await expect(
      rail(page)
        .getByRole('row', { name: /^Focus community / })
        .first(),
    ).toBeVisible();

    await starters(page)
      .getByRole('button', { name: 'What kinds of files are in this repository?' })
      .click();
    await expect(rail(page).getByRole('heading', { name: 'Files by kind' })).toBeVisible();
    await expect(
      rail(page)
        .getByRole('row', { name: /^Focus .* files$/ })
        .first(),
    ).toBeVisible();

    await starters(page)
      .getByRole('button', { name: 'What issues were found during analysis?' })
      .click();
    await expect(rail(page).getByRole('heading', { name: 'Analysis diagnostics' })).toBeVisible();

    await expect(rail(page)).not.toContainText('not staged on a World');
    expect(calls).toEqual([]);
  });

  test('a typed FocusGraph question drives the live graph focus state', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    await page
      .getByLabel('Ask a question about this analysis')
      .fill('Show the blast radius of the biggest hub');
    await page.getByRole('button', { name: 'Ask' }).click();

    await expect(
      rail(page).getByRole('heading', { name: 'Blast radius', exact: true }),
    ).toBeVisible();
    // The stage direction waits for an explicit press (ADR 0011).
    await expect(page.locator('[data-graph-nodes]')).not.toHaveAttribute(
      'data-focused-nodes',
      /.+/,
    );
    await rail(page)
      .getByRole('button', { name: /^Show on the graph: Blast radius of .+$/ })
      .click();
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-focused-nodes', /.+/);
    expect(calls).toHaveLength(1);
  });

  test('a typed multi-component FocusGraph answer focuses the graph, then a row tap answers locally', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    // One typed question whose fake program is FocusGraph + two tables
    // (HubFilesTable + DiagnosticGroups, the `combined` program).
    await page
      .getByLabel('Ask a question about this analysis')
      .fill('Which files are the most connected, and what went wrong during parsing?');
    await page.getByRole('button', { name: 'Ask' }).click();

    await expect(
      rail(page).getByRole('heading', { name: 'Most connected files' }).first(),
    ).toBeVisible();
    await expect(
      rail(page).getByRole('heading', { name: 'Analysis diagnostics' }).first(),
    ).toBeVisible();
    // The stage direction is an action now, not an auto-focus (ADR 0011).
    await expect(page.locator('[data-graph-nodes]')).not.toHaveAttribute(
      'data-focused-nodes',
      /.+/,
    );
    await rail(page)
      .getByRole('button', { name: 'Show on the graph: Most connected files' })
      .click();
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-focused-nodes', /.+/);
    expect(calls).toHaveLength(1);

    // A hub row tap selects/focuses locally and answers the follow-up with
    // no second model call (the row's fixed package-deps/hubs template).
    await rail(page)
      .getByRole('row', { name: /^Select / })
      .first()
      .click();
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-selected-node', /.+/);
    expect(calls).toHaveLength(1);
  });

  test('graph table rows select and focus locally without a model call', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    await starters(page)
      .getByRole('button', { name: 'Which files are the most connected?' })
      .click();
    await expect(rail(page).getByRole('heading', { name: 'Most connected files' })).toBeVisible();
    await rail(page)
      .getByRole('row', { name: /^Select / })
      .first()
      .click();
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-selected-node', /.+/);

    // A file selection switches the starters to file-specific ones (ADR 0011).
    await expect(starters(page).getByRole('button', { name: /^What imports .+\?$/ })).toBeVisible();
    await expect(
      starters(page).getByRole('button', { name: /^What is the blast radius of .+\?$/ }),
    ).toBeVisible();
    expect(calls).toEqual([]);

    // A fresh visit with nothing selected restores the repository-wide starters.
    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    await starters(page)
      .getByRole('button', { name: 'How do files group into communities?' })
      .click();
    await expect(
      rail(page).getByRole('heading', { name: 'Communities', exact: true }),
    ).toBeVisible();
    await rail(page)
      .getByRole('row', { name: /^Focus community / })
      .first()
      .click();
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-focused-nodes', /.+/);

    expect(calls).toEqual([]);
  });

  test('a selected file offers importers and blast radius answers tied to that file', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    await page.getByLabel('Search files, packages and folders').fill('App.tsx');
    await page.getByRole('option', { name: /Fly to App\.tsx/ }).click();
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-selected-node', /.+/);

    await page.getByRole('tab', { name: 'Ask' }).click();
    await expect(rail(page).getByText(/^About App\.tsx$/)).toBeVisible();
    await expect(
      starters(page).getByRole('button', { name: 'What imports App.tsx?' }),
    ).toBeVisible();
    await expect(
      starters(page).getByRole('button', { name: 'What is the blast radius of App.tsx?' }),
    ).toBeVisible();
    await expect(
      starters(page).getByRole('button', { name: 'Which files are the most connected?' }),
    ).toHaveCount(0);

    // Importers answers locally from the stored graph.
    await starters(page).getByRole('button', { name: 'What imports App.tsx?' }).click();
    await expect(rail(page).getByRole('heading', { name: 'Direct importers' })).toBeVisible();
    await expect(
      rail(page)
        .getByRole('row', { name: /^Select / })
        .first(),
    ).toBeVisible();

    // The blast radius answer keeps the file as its target and opens the
    // workspace's Impact view only when its action is pressed (ADR 0011).
    await starters(page)
      .getByRole('button', { name: 'What is the blast radius of App.tsx?' })
      .click();
    const card = rail(page).getByLabel('Answer: What is the blast radius of App.tsx?');
    await expect(card.getByRole('heading', { name: 'Blast radius', exact: true })).toBeVisible();
    await expect(card.getByText(/\d+ direct · \d+ transitive/)).toBeVisible();
    await expect(page).not.toHaveURL(/scope=impact/);
    await card.getByRole('button', { name: 'Open blast radius view' }).click();
    await expect(page).toHaveURL(/scope=impact/);
    await expect(page).toHaveURL(/node=/);
    await expect(page.locator('[data-graph-nodes]')).toHaveAttribute('data-selected-node', /.+/);
    expect(calls).toEqual([]);
  });

  test('a table row answers locally without another model call', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    await page
      .getByLabel('Ask a question about this analysis')
      .fill('Which packages depend on react-dom?');
    await page.getByRole('button', { name: 'Ask' }).click();
    await expect(rail(page).getByRole('heading', { name: 'Dependents' }).first()).toBeVisible();
    expect(calls).toHaveLength(1);

    await rail(page)
      .getByRole('row', { name: /Ask: Which packages depend on/ })
      .first()
      .click();
    await expect(
      rail(page)
        .getByRole('heading', { name: /^Which packages depend on .+\?$/ })
        .last(),
    ).toBeVisible();
    await expect(rail(page).getByText('Instant answer').last()).toBeVisible();
    expect(calls).toHaveLength(1);
  });

  test('shows a character count, refuses empty input and caps the question', async ({
    page,
    request,
  }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    const input = page.getByLabel('Ask a question about this analysis');
    const ask = page.getByRole('button', { name: 'Ask' });
    await expect(page.locator('#ask-count')).toHaveText('0/300');
    await expect(ask).toBeDisabled();
    // The privacy line stays in view and is read with the field.
    await expect(page.locator('#ask-privacy')).toBeVisible();
    await expect(page.locator('#ask-privacy')).toHaveText(
      'Typed questions, the answer you follow up on and a short summary go to an AI provider.',
    );
    await expect(input).toHaveAccessibleDescription(/go to an AI provider\..*0\/300/);

    await input.fill('   ');
    await expect(ask).toBeDisabled();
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

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const input = page.getByLabel('Ask a question about this analysis');
    const link = page.locator('#ask-follow-up');
    await expect(link).toHaveCount(0);

    await input.fill('Which packages depend on react-dom?');
    await page.getByRole('button', { name: 'Ask' }).click();
    await expect(link).toHaveText('Following up on “Which packages depend on react-dom?”');

    await input.fill('only the dev ones');
    await page.getByRole('button', { name: 'Ask' }).click();
    const narrowed = rail(page).getByLabel('Answer: only the dev ones');
    await expect(narrowed.getByRole('heading', { name: 'Development dependencies' })).toBeVisible();
    expect(bodies[0]?.previous).toBeUndefined();
    expect(bodies[1]?.previous?.question).toBe('Which packages depend on react-dom?');
    expect(bodies[1]?.previous?.program).toContain('DependencyTable()');

    await page.getByRole('button', { name: 'Start fresh' }).click();
    await expect(link).toHaveCount(0);
    await expect(input).toBeFocused();
    await input.fill('How many files were indexed?');
    await page.getByRole('button', { name: 'Ask' }).click();
    await expect(rail(page).getByRole('heading', { name: 'Files indexed' })).toBeVisible();
    expect(bodies[2]?.previous).toBeUndefined();
  });

  test('never carries a selected file or a tapped row to the model', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const link = page.locator('#ask-follow-up');

    await starters(page)
      .getByRole('button', { name: 'Which files are the most connected?' })
      .click();
    await expect(link).toHaveText('Following up on “Which files are the most connected?”');
    await rail(page)
      .getByRole('row', { name: /^Select / })
      .first()
      .click();
    await starters(page)
      .getByRole('button', { name: /^What imports / })
      .click();
    await expect(rail(page).getByRole('heading', { name: 'Direct importers' })).toBeVisible();
    await expect(link).toHaveCount(0);

    const sent = page.waitForRequest((candidate) => ASK_PATH.test(candidate.url()));
    await page
      .getByLabel('Ask a question about this analysis')
      .fill('How many files were indexed?');
    await page.getByRole('button', { name: 'Ask' }).click();
    expect((await sent).postDataJSON()).toEqual({ question: 'How many files were indexed?' });
  });

  test('a filter narrows its table without a model call', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    await starters(page)
      .getByRole('button', { name: 'Which files are the most connected?' })
      .click();
    const card = rail(page).getByLabel('Answer: Which files are the most connected?');
    const filter = card.getByRole('group', { name: 'File class' });
    const rows = card.getByRole('row', { name: /^Select / });
    await expect(filter.getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const count = card.getByText(/^(Showing \d+ of )?\d+ files?\.$/);
    const everything = await count.textContent();

    await filter.getByRole('button', { name: 'config', exact: true }).click();
    await expect(filter.getByRole('button', { name: 'config', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(count).not.toHaveText(everything ?? '');
    await expect(rows.first()).toBeVisible();

    await filter.getByRole('button', { name: 'All' }).click();
    await expect(count).toHaveText(everything ?? '');
    expect(calls).toEqual([]);
  });

  test('an answer with nothing to show says so and offers a retry', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    const question = 'Please write prose about this';

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();
    const calls = recordAskRequests(page);

    await page.getByLabel('Ask a question about this analysis').fill(question);
    await page.getByRole('button', { name: 'Ask' }).click();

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

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();

    await page
      .getByLabel('Ask a question about this analysis')
      .fill(`How many packages are there? slow ${test.info().project.name} ${crypto.randomUUID()}`);
    await page.getByRole('button', { name: 'Ask' }).click();
    await expect(rail(page).getByText('Thinking…')).toBeVisible();

    await page.getByRole('button', { name: 'Stop answering' }).click();
    await expect(rail(page).getByText('Answer stopped.')).toBeVisible();
    await page.waitForTimeout(1_200);
    await expect(rail(page).getByRole('heading', { name: 'Files indexed' })).toHaveCount(0);
  });

  test('a mid-stream failure offers a retry for that answer only', async ({ page, request }) => {
    const analysis = await analyzeMockRepository(request);
    const question = `How many files were indexed? fail once ${test.info().project.name} ${crypto.randomUUID()}`;

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();

    await page.getByLabel('Ask a question about this analysis').fill(question);
    await page.getByRole('button', { name: 'Ask' }).click();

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

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();

    await page.getByLabel('Ask a question about this analysis').fill('Please rate limited me');
    await page.getByRole('button', { name: 'Ask' }).click();

    const notice = rail(page).getByRole('alert');
    await expect(notice).toContainText('resets in about 2 minutes');
    await expect(notice).toContainText(/around \d{1,2}:\d{2}/);

    await starters(page)
      .getByRole('button', { name: 'What issues were found during analysis?' })
      .click();
    await expect(rail(page).getByRole('heading', { name: 'Analysis diagnostics' })).toBeVisible();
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

    await page.goto(`/analyses/${analysis.id}?view=graph`);
    await expectSlow(page.locator('[data-graph-nodes]')).toBeVisible();

    await page.getByLabel('Ask a question about this analysis').fill('Is Ask unavailable?');
    await page.getByRole('button', { name: 'Ask' }).click();
    await expect(rail(page).getByRole('alert')).toContainText(
      'Ask is not available right now. You can keep exploring the graph.',
    );

    await starters(page)
      .getByRole('button', { name: 'Which files are the most connected?' })
      .click();
    await expect(rail(page).getByRole('heading', { name: 'Most connected files' })).toBeVisible();
  });

  test('is hidden with a public-only explanation when a GitHub token is in use', async ({
    page,
  }) => {
    await page.goto('/');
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

    await page.getByRole('link', { name: 'Graph' }).click();
    await expect(page.getByRole('region', { name: 'Repository graph' })).toBeVisible();
    await expect(rail(page)).toContainText(
      'Ask gitg is public-only, so it is hidden while a GitHub token is in use. The graph still works.',
    );
    await expect(page.getByLabel('Ask a question about this analysis')).toHaveCount(0);
  });
});
