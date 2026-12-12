import { describe, expect, it } from 'bun:test';
import { type App, createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { ApiProblemError } from '@server/lib/http/problem';
import { type CreateLoggerOptions, createLogger } from '@server/lib/logger';
import { MemoryRateLimitStore } from '@server/middleware/rate-limit';
import type { AnalysisView } from '@server/modules/analyses';
import {
  type AskCache,
  type AskDailyCap,
  type AskQuotaGate,
  type AskService,
  createAskQuotaGate,
  createAskService,
  createDailyCap,
  createMemoryAskCache,
} from '@server/modules/ask';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import type { Logger } from 'pino';

const ANALYSIS_ID = '11111111-2222-4333-8444-555555555555';
const PROGRAM = 'root = Stack([total])\ntotal = Stat("files")';

const ENV = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://gitg:gitg@localhost:5432/gitg_test',
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'silent',
  RATE_LIMIT_MAX: '10000',
});

function analysis(overrides: Partial<AnalysisView> = {}): AnalysisView {
  return {
    id: ANALYSIS_ID,
    repository: { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' },
    commitSha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
    ref: 'main',
    status: 'completed',
    stage: 'analysis.completed',
    progress: 100,
    errorCode: null,
    truncated: false,
    counts: { files: 28, folders: 20, nodes: 49, edges: 57 },
    packages: [
      {
        ecosystem: 'npm',
        manager: 'pnpm',
        name: 'secret-package-name',
        rootPath: '',
        manifestPath: 'package.json',
      },
    ],
    dependencies: [
      {
        ecosystem: 'npm',
        name: 'react-dom',
        kind: 'prod',
        manifestPath: 'package.json',
        packageRootPath: '',
      },
    ],
    diagnostics: [
      { path: 'src/secret-file.ts', code: 'source_parse_partial', message: 'secret message' },
    ],
    createdAt: '2026-12-11T14:35:00.000Z',
    updatedAt: '2026-12-11T14:36:03.788Z',
    startedAt: '2026-12-11T14:35:10.000Z',
    completedAt: '2026-12-11T14:36:03.788Z',
    ...overrides,
  };
}

function fakeModel(program: string = PROGRAM, chunkDelayInMs = 0): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    modelId: 'fake-answer',
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'answer' },
          ...program.split(/(?<=\n)/).map((delta) => ({
            type: 'text-delta' as const,
            id: 'answer',
            delta,
          })),
          { type: 'text-end', id: 'answer' },
          {
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
              totalTokens: 6,
            },
          },
        ],
        chunkDelayInMs,
      }),
      warnings: [],
    }),
  });
}

function failingModel(error: unknown): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    modelId: 'fake-answer',
    doStream: async () => {
      throw error;
    },
  });
}

function silentLogger(options: CreateLoggerOptions = {}): Logger {
  return createLogger({ level: 'silent', ...options });
}

function makeService(options: {
  readonly model?: MockLanguageModelV3;
  readonly view?: AnalysisView | null;
  readonly logger?: Logger;
  readonly quota?: AskQuotaGate;
  readonly dailyCap?: AskDailyCap;
  readonly cache?: AskCache;
  readonly now?: () => number;
  readonly onRead?: (analysisId: string) => void;
}): AskService {
  return createAskService({
    readAnalysis: async (id) => {
      options.onRead?.(id);
      const view = options.view === undefined ? analysis() : options.view;
      if (view === null) {
        throw new ApiProblemError(404, 'The repository was not found.', {
          type: 'https://gitg.xyz/problems/repository-not-found',
          title: 'Repository Not Found',
        });
      }
      return view;
    },
    ...(options.model !== undefined ? { model: options.model } : {}),
    logger: options.logger ?? silentLogger(),
    ...(options.quota !== undefined ? { quota: options.quota } : {}),
    ...(options.dailyCap !== undefined ? { dailyCap: options.dailyCap } : {}),
    ...(options.cache !== undefined ? { cache: options.cache } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
}

function makeApp(service: AskService, logger: Logger = silentLogger()): App {
  return createApp({
    env: ENV,
    logger,
    checkHealth: async () => ({ ok: true, database: 'ok', pgvector: true }),
    askService: service,
  });
}

function askRequest(
  question: string,
  analysisId: string = ANALYSIS_ID,
  headers: Record<string, string> = {},
): Request {
  return new Request(`http://localhost/api/v1/analyses/${analysisId}/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ question }),
  });
}

async function appOf(service: AskService): Promise<App> {
  const app = makeApp(service);
  await app.modules;
  return app;
}

describe('POST /analyses/:id/ask', () => {
  it('streams the Answer program the fake model writes', async () => {
    const model = fakeModel();
    const app = await appOf(makeService({ model }));

    const response = await app.handle(askRequest('How many files were indexed?'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe(PROGRAM);
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('answers a private or unknown analysis with the neutral 404 before any model call', async () => {
    const model = fakeModel();
    const reads: string[] = [];
    const app = await appOf(makeService({ model, view: null, onRead: (id) => reads.push(id) }));

    const response = await app.handle(askRequest('How many files were indexed?'));

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(reads).toEqual([ANALYSIS_ID]);
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it('refuses an incomplete analysis before any model call', async () => {
    const model = fakeModel();
    const app = await appOf(makeService({ model, view: analysis({ status: 'running' }) }));

    const response = await app.handle(askRequest('How many files were indexed?'));

    expect(response.status).toBe(404);
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it('rejects an empty or overlong question', async () => {
    const app = await appOf(makeService({ model: fakeModel() }));

    expect((await app.handle(askRequest('   '))).status).toBe(400);
    expect((await app.handle(askRequest('a'.repeat(301)))).status).toBe(400);
  });

  it('answers an identical question from the cache without a second provider call', async () => {
    const model = fakeModel();
    const app = await appOf(makeService({ model }));

    const first = await app.handle(askRequest('How many files were indexed?'));
    const second = await app.handle(askRequest('How many  files were   indexed?'));

    expect(await first.text()).toBe(PROGRAM);
    expect(await second.text()).toBe(PROGRAM);
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('shares one provider call between identical questions in flight', async () => {
    const model = fakeModel(PROGRAM, 20);
    const app = await appOf(makeService({ model }));

    const [first, second] = await Promise.all([
      app.handle(askRequest('How many files were indexed?')),
      app.handle(askRequest('How many files were indexed?')),
    ]);

    expect(await first.text()).toBe(PROGRAM);
    expect(await second.text()).toBe(PROGRAM);
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('does not spend quota on a cache hit', async () => {
    const quotaStore = new MemoryRateLimitStore();
    const quota = createAskQuotaGate({
      minute: {
        trustProxy: false,
        check: (key) => {
          const bucket = quotaStore.consume(key, Date.now(), 60_000);
          return {
            allowed: bucket.count <= 2,
            limit: 2,
            remaining: 2,
            resetAt: bucket.resetAt,
            secondsToReset: 60,
            retryAfterSeconds: bucket.count > 2 ? 60 : 0,
          };
        },
        reset: () => quotaStore.reset(),
      },
      hour: {
        trustProxy: false,
        check: () => ({
          allowed: true,
          limit: 100,
          remaining: 100,
          resetAt: Date.now() + 3_600_000,
          secondsToReset: 3600,
          retryAfterSeconds: 0,
        }),
        reset: () => undefined,
      },
    });
    const model = fakeModel();
    const app = await appOf(makeService({ model, quota }));

    expect(await (await app.handle(askRequest('How many files were indexed?'))).text()).toBe(
      PROGRAM,
    );
    expect(await (await app.handle(askRequest('How many files were indexed?'))).text()).toBe(
      PROGRAM,
    );
    expect(await (await app.handle(askRequest('How many packages are there?'))).text()).toBe(
      PROGRAM,
    );
    expect((await app.handle(askRequest('How many dependencies are declared?'))).status).toBe(429);
  });

  it('maps the spent global daily cap to a 429 with a reset time', async () => {
    const now = Date.parse('2026-12-12T10:00:00.000Z');
    const app = await appOf(
      makeService({ model: fakeModel(), dailyCap: createDailyCap({ max: 1, now: () => now }) }),
    );

    expect((await app.handle(askRequest('How many files were indexed?'))).status).toBe(200);
    const limited = await app.handle(askRequest('How many packages are there?'));

    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('answers 503 when Ask is not configured and nothing is cached', async () => {
    const app = await appOf(makeService({}));

    const response = await app.handle(askRequest('How many files were indexed?'));

    expect(response.status).toBe(503);
  });

  it('still answers a cached question when Ask is not configured', async () => {
    const cache = createMemoryAskCache();
    const configured = await appOf(makeService({ model: fakeModel(), cache }));
    expect(await (await configured.handle(askRequest('How many files were indexed?'))).text()).toBe(
      PROGRAM,
    );

    // The same in-memory cache outlives the model: a starter that was already
    // answered keeps working, while a new question gets the calm 503.
    const unconfigured = await appOf(makeService({ cache }));
    const cached = await unconfigured.handle(askRequest('How many files were indexed?'));
    expect(cached.status).toBe(200);
    expect(await cached.text()).toBe(PROGRAM);
    expect((await unconfigured.handle(askRequest('How many packages are there?'))).status).toBe(
      503,
    );
  });

  it('maps provider refusals to our own problems without echoing their text', async () => {
    const sentinel = 'sk-th-sentinel-value-never-echo';
    const mappings: ReadonlyArray<readonly [unknown, number]> = [
      [{ status: 429, type: 'promotion_blocked', message: sentinel }, 429],
      [{ status: 401, type: 'invalid_api_key', message: sentinel }, 503],
      [{ status: 500, type: 'internal_server_error', message: sentinel }, 502],
      [new Error(`upstream failed with ${sentinel}`), 502],
    ];

    for (const [error, expectedStatus] of mappings) {
      const app = await appOf(makeService({ model: failingModel(error) }));
      const response = await app.handle(askRequest(`How many files? ${expectedStatus}`));
      const body = await response.text();

      expect(response.status).toBe(expectedStatus);
      expect(body).not.toContain(sentinel);
    }
  });

  it('sends only the question and the fixed digest vocabulary to the model', async () => {
    const model = fakeModel();
    const app = await appOf(makeService({ model }));

    await app.handle(askRequest('How many files were indexed?'));

    const call = model.doStreamCalls[0];
    expect(call).toBeDefined();
    const prompt = JSON.stringify(call?.prompt);
    expect(prompt).toContain('How many files were indexed?');
    expect(prompt).toContain('mock/gitg');
    expect(prompt).toContain('npm');
    expect(prompt).toContain('prod');
    expect(prompt).toContain('source_parse_partial');
    // Repository text never reaches the prompt.
    expect(prompt).not.toContain('react-dom');
    expect(prompt).not.toContain('secret-package-name');
    expect(prompt).not.toContain('src/secret-file.ts');
    expect(prompt).not.toContain('secret message');
    // The committed library spec is the system prompt.
    expect(prompt).toContain(']]>openui:config');
    expect(prompt).toContain('Stat');
  });

  it('never forwards a caller GitHub token to the analysis lookup', async () => {
    const reads: string[] = [];
    const app = await appOf(makeService({ model: fakeModel(), onRead: (id) => reads.push(id) }));

    const response = await app.handle(
      askRequest('How many files were indexed?', ANALYSIS_ID, {
        'x-github-token': 'ghp_private_token',
      }),
    );

    expect(response.status).toBe(200);
    expect(reads).toEqual([ANALYSIS_ID]);
  });
});
