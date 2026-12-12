/**
 * Warm the Ask cache for the one-minute demo, after a deploy or a fresh
 * database:
 *
 *   bun scripts/warm-ask.ts http://localhost:3000
 *
 * The server needs `THESYS_API_KEY` in its own environment (`.env`). This
 * script never reads that key, never touches `.env`, and never prints an
 * Answer program: it only reports status lines. It analyzes the demo
 * repository, waits for the stored analysis, and asks each typed demo question
 * once so a later visitor gets the cached program instantly. The question list
 * lives here and in `docs/design/m5.5/demo.md`; keep them in step.
 */

/** The repository the demo records. */
const DEMO_REPOSITORY = 'colinhacks/zod';

/**
 * The typed questions in `docs/design/m5.5/demo.md`, in demo order. Ten is the
 * hard cap on model calls this script may spend; the cache answers a repeat.
 */
const DEMO_QUESTIONS = [
  'Where do the most files live, and where did parsing go wrong?',
  'Which packages depend on zod, and what does zod contain?',
] as const;

const MAX_MODEL_CALLS = 10;
const POLL_INTERVAL_MS = 1_000;
const ANALYSIS_TIMEOUT_MS = 5 * 60_000;

interface Problem {
  readonly title?: string;
}

interface AnalyzeBody {
  readonly data?: {
    readonly id?: string;
    readonly analysisId?: string;
    readonly status?: string;
  };
}

interface AnalysisBody {
  readonly data?: { readonly status?: string };
}

const argument = process.argv[2];
if (argument === undefined) {
  process.stderr.write(
    'usage: bun scripts/warm-ask.ts <baseUrl>\n' +
      '  e.g. bun scripts/warm-ask.ts http://localhost:3000\n',
  );
  process.exit(1);
}
if (DEMO_QUESTIONS.length > MAX_MODEL_CALLS) {
  process.stderr.write(
    `The demo asks ${DEMO_QUESTIONS.length} questions; this script spends at most ${MAX_MODEL_CALLS} model calls.\n`,
  );
  process.exit(1);
}

const baseUrl = argument.replace(/\/$/, '');

function status(line: string): void {
  process.stdout.write(`${line}\n`);
}

function fail(line: string): never {
  process.stderr.write(`${line}\n`);
  process.exit(1);
}

async function problemTitle(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as Problem;
    return typeof body.title === 'string' ? `: ${body.title}` : '';
  } catch {
    return '';
  }
}

function askForBody(text: string): string {
  return JSON.stringify({ question: text });
}

async function startAnalysis(): Promise<AnalyzeBody['data']> {
  const response = await fetch(`${baseUrl}/api/v1/repositories/${DEMO_REPOSITORY}/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  if (!response.ok) {
    fail(`analyze failed: HTTP ${response.status}${await problemTitle(response)}`);
  }
  return ((await response.json()) as AnalyzeBody).data;
}

async function waitForCompleted(analysisId: string): Promise<void> {
  const deadline = Date.now() + ANALYSIS_TIMEOUT_MS;
  let lastStatus = '';
  while (Date.now() < deadline) {
    const response = await fetch(`${baseUrl}/api/v1/analyses/${analysisId}`);
    if (!response.ok) {
      fail(`analysis ${analysisId}: HTTP ${response.status}${await problemTitle(response)}`);
    }
    const body = (await response.json()) as AnalysisBody;
    const current = body.data?.status ?? 'unknown';
    if (current !== lastStatus) {
      lastStatus = current;
      status(`analysis ${analysisId}: ${current}`);
    }
    if (current === 'completed') return;
    if (current === 'failed' || current === 'cancelled') {
      fail(`analysis ${analysisId}: ${current}`);
    }
    await Bun.sleep(POLL_INTERVAL_MS);
  }
  fail(`analysis ${analysisId}: still ${lastStatus || 'unknown'} after ${ANALYSIS_TIMEOUT_MS} ms`);
}

async function ask(analysisId: string, index: number, question: string): Promise<void> {
  status(`asking ${index + 1}/${DEMO_QUESTIONS.length}: ${question}`);
  const response = await fetch(`${baseUrl}/api/v1/analyses/${analysisId}/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/plain' },
    body: askForBody(question),
  });
  if (!response.ok) {
    fail(
      `answer ${index + 1}/${DEMO_QUESTIONS.length}: HTTP ${response.status}${await problemTitle(response)}`,
    );
  }
  // Read the stream so the server finishes the call and stores the cache entry.
  await response.text();
  status(`answer ${index + 1}/${DEMO_QUESTIONS.length}: cached`);
}

status(`warming ${baseUrl} for ${DEMO_REPOSITORY}`);
const started = await startAnalysis();
if (started === undefined) fail('analyze returned no analysis');
const analysisId = started.analysisId ?? started.id;
if (analysisId === undefined) fail('analyze returned no analysis id');
status(`analysis ${analysisId}: ${started.status ?? 'accepted'}`);
if (started.status !== 'completed') await waitForCompleted(analysisId);

for (const [index, question] of DEMO_QUESTIONS.entries()) {
  await ask(analysisId, index, question);
}

status(
  `done: ${DEMO_QUESTIONS.length} questions cached, at most ${DEMO_QUESTIONS.length}/${MAX_MODEL_CALLS} model calls`,
);
