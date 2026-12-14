import { describe, expect, it } from 'bun:test';
import { type App, createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { ApiProblemError } from '@server/lib/http/problem';
import { createLogger } from '@server/lib/logger';
import type { AnalysisService, AnalysisView } from '@server/modules/analyses';
import {
  ASK_MAX_OUTPUT_TOKENS,
  ASK_REQUEST_TIMEOUT_MS,
  type AskCache,
  type AskService,
  createAskService,
  createMemoryAskCache,
} from '@server/modules/ask';
import { captureLogs } from '@server/test-helpers';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import type { Logger } from 'pino';

/**
 * Quotas, the answer cache and provider error mapping, all through the HTTP
 * route with a fake model. The per-IP limits are exercised against `createApp`,
 * which is where the production wiring sets them.
 */

const ANALYSIS_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_ANALYSIS_ID = '99999999-2222-4333-8444-555555555555';
const PROGRAM = 'root = Stack([total])\ntotal = Stat("files")';
const SENTINEL = 'sk-th-sentinel-provider-body-never-echoed';

const ENV = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://gitg:gitg@localhost:5432/gitg_test',
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'silent',
  RATE_LIMIT_MAX: '10000',
});

type DoStreamResult = Awaited<ReturnType<MockLanguageModelV3['doStream']>>;
type StreamPart = DoStreamResult['stream'] extends ReadableStream<infer Part> ? Part : never;

/** A fake model plus the signal its provider call received. */
interface RecordingModel {
  readonly model: MockLanguageModelV3;
  readonly providerSignal: () => AbortSignal | undefined;
}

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
    packages: [],
    dependencies: [],
    diagnostics: [],
    createdAt: '2026-12-11T14:35:00.000Z',
    updatedAt: '2026-12-11T14:36:03.788Z',
    startedAt: '2026-12-11T14:35:10.000Z',
    completedAt: '2026-12-11T14:36:03.788Z',
    ...overrides,
  };
}

function programChunks(program: string): StreamPart[] {
  return [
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
      },
    },
  ];
}

function fakeModel(program: string = PROGRAM): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    modelId: 'fake-answer',
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: programChunks(program) }),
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

/** Records the provider signal so a test can prove an abort reached the model. */
function recordAbort(model: MockLanguageModelV3): RecordingModel {
  let signal: AbortSignal | undefined;
  const original = model.doStream;

  model.doStream = async (options) => {
    signal = options.abortSignal;
    return original.call(model, options);
  };

  return { model, providerSignal: () => signal };
}

/** Answers only after its provider signal aborts, like a fetch that hangs. */
function hangingModel(): RecordingModel {
  const model = new MockLanguageModelV3({
    modelId: 'fake-answer',
    doStream: async ({ abortSignal }) => ({
      stream: new ReadableStream<StreamPart>({
        start(controller) {
          abortSignal?.addEventListener(
            'abort',
            () => controller.error(new Error('provider request aborted')),
            { once: true },
          );
        },
      }),
      warnings: [],
    }),
  });
  return recordAbort(model);
}

/**
 * The first call streams one delta and then hangs until aborted; later calls
 * answer normally. Proves a disconnected request neither caches a partial
 * program nor blocks the next ask.
 */
function abortThenAnswerModel(program: string = PROGRAM): RecordingModel {
  let calls = 0;
  const model = new MockLanguageModelV3({
    modelId: 'fake-answer',
    doStream: async ({ abortSignal }) => {
      calls += 1;
      if (calls > 1) {
        return { stream: simulateReadableStream({ chunks: programChunks(program) }), warnings: [] };
      }
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            controller.enqueue({ type: 'text-start', id: 'answer' });
            controller.enqueue({ type: 'text-delta', id: 'answer', delta: 'root = ' });
            abortSignal?.addEventListener(
              'abort',
              () => controller.error(new Error('client went away')),
              { once: true },
            );
          },
        }),
        warnings: [],
      };
    },
  });
  return recordAbort(model);
}

function silentLogger(): Logger {
  return createLogger({ level: 'silent' });
}

interface ServiceOptions {
  readonly model?: MockLanguageModelV3;
  readonly logger?: Logger;
  readonly cache?: AskCache;
  readonly modelId?: string;
  readonly requestTimeoutMs?: number;
  readonly view?: (id: string) => AnalysisView;
}

function makeService(options: ServiceOptions): AskService {
  return createAskService({
    readAnalysis: async (id) => (options.view ?? analysis)(id),
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.modelId !== undefined ? { modelId: options.modelId } : {}),
    ...(options.requestTimeoutMs !== undefined
      ? { requestTimeoutMs: options.requestTimeoutMs }
      : {}),
    ...(options.cache !== undefined ? { cache: options.cache } : {}),
    logger: options.logger ?? silentLogger(),
  });
}

function makeApp(service: AskService): App {
  return createApp({
    env: ENV,
    logger: silentLogger(),
    checkHealth: async () => ({ ok: true, database: 'ok', pgvector: true }),
    askService: service,
  });
}

/** The production wiring: `createApp` builds the service, limits and stores. */
function wiredApp(options: {
  readonly model: MockLanguageModelV3;
  readonly now?: () => number;
}): App {
  const analysisService = {
    getAnalysis: async (id: string) => analysis({ id }),
    getGraphDigestFacts: async () => ({
      fileClasses: ['source'],
      hasInternalImports: true,
      hasCommunities: true,
    }),
  } as unknown as AnalysisService;

  return createApp({
    env: ENV,
    logger: silentLogger(),
    checkHealth: async () => ({ ok: true, database: 'ok', pgvector: true }),
    analysisService,
    askModel: options.model,
    trustProxy: true,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
}

async function appOf(app: App): Promise<App> {
  await app.modules;
  return app;
}

function askRequest(
  question: string,
  options: {
    readonly headers?: Record<string, string>;
    readonly analysisId?: string;
    readonly signal?: AbortSignal;
  } = {},
): Request {
  const id = options.analysisId ?? ANALYSIS_ID;
  return new Request(`http://localhost/api/v1/analyses/${id}/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...options.headers },
    body: JSON.stringify({ question }),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
}

describe('Ask per-IP quota', () => {
  it('answers the eleventh ask in a minute with 429 and a reset time', async () => {
    const model = fakeModel();
    const app = await appOf(wiredApp({ model }));
    const client = { 'x-forwarded-for': '203.0.113.7' };

    for (let index = 0; index < 10; index += 1) {
      const response = await app.handle(askRequest(`minute ${index}`, { headers: client }));
      expect(response.status).toBe(200);
      await response.text();
    }

    const limited = await app.handle(askRequest('minute 10', { headers: client }));

    expect(limited.status).toBe(429);
    expect(limited.headers.get('content-type')).toContain('application/problem+json');
    const retryAfter = Number(limited.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);

    // Another client has its own minute budget.
    const other = await app.handle(
      askRequest('minute 10', { headers: { 'x-forwarded-for': '203.0.113.8' } }),
    );
    expect(other.status).toBe(200);
    expect(model.doStreamCalls).toHaveLength(11);
  });

  it('answers the twenty-first ask in an hour with 429', async () => {
    let nowMs = Date.parse('2026-12-12T10:00:00.000Z');
    const model = fakeModel();
    const app = await appOf(wiredApp({ model, now: () => nowMs }));
    const client = { 'x-forwarded-for': '198.51.100.9' };

    for (let minute = 0; minute < 2; minute += 1) {
      for (let index = 0; index < 10; index += 1) {
        const response = await app.handle(
          askRequest(`hour ${minute}-${index}`, { headers: client }),
        );
        expect(response.status).toBe(200);
        await response.text();
      }
      nowMs += 61_000;
    }

    const limited = await app.handle(askRequest('hour 2-0', { headers: client }));

    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(model.doStreamCalls).toHaveLength(20);
  }, 15_000);

  it('keeps one client under the shared daily cap of eighty', async () => {
    let nowMs = Date.parse('2026-12-12T00:00:00.000Z');
    const model = fakeModel();
    const app = await appOf(wiredApp({ model, now: () => nowMs }));
    const client = { 'x-forwarded-for': '198.51.100.10' };

    // Spend the per-IP budget for three hours at the fastest allowed pace.
    for (let hour = 0; hour < 3; hour += 1) {
      for (let index = 0; index < 25; index += 1) {
        await (await app.handle(askRequest(`pace ${hour}-${index}`, { headers: client }))).text();
        nowMs += 61_000;
      }
      nowMs = Date.parse('2026-12-12T00:00:00.000Z') + (hour + 1) * 3_600_000 + 1_000;
    }

    expect(model.doStreamCalls).toHaveLength(60);
    // Another client still gets an answer the same day.
    const other = await app.handle(
      askRequest('another client', { headers: { 'x-forwarded-for': '198.51.100.11' } }),
    );
    expect(other.status).toBe(200);
  }, 15_000);
});

describe('Ask global daily cap', () => {
  it('caps provider calls at eighty a day and still serves cached answers', async () => {
    const model = fakeModel();
    const app = await appOf(makeApp(makeService({ model })));

    for (let index = 0; index < 80; index += 1) {
      const response = await app.handle(askRequest(`daily ${index}`));
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(model.doStreamCalls).toHaveLength(80);

    const limited = await app.handle(askRequest('daily 80'));

    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(86_400);
    expect(model.doStreamCalls).toHaveLength(80);

    // A spent cap never hides an answer that is already cached.
    const cached = await app.handle(askRequest('daily 0'));
    expect(cached.status).toBe(200);
    expect(await cached.text()).toBe(PROGRAM);
    expect(model.doStreamCalls).toHaveLength(80);
  }, 15_000);
});

describe('Ask answer cache', () => {
  it('keys the cache by analysis id', async () => {
    const model = fakeModel();
    const app = await appOf(makeApp(makeService({ model, view: (id) => analysis({ id }) })));

    await (await app.handle(askRequest('How many files?', { analysisId: ANALYSIS_ID }))).text();
    await (
      await app.handle(askRequest('How many files?', { analysisId: OTHER_ANALYSIS_ID }))
    ).text();
    await (await app.handle(askRequest('How many files?', { analysisId: ANALYSIS_ID }))).text();

    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('keys the cache by model', async () => {
    const cache = createMemoryAskCache();
    const first = fakeModel();
    const second = fakeModel();
    const appA = await appOf(makeApp(makeService({ model: first, cache, modelId: 'model-a' })));
    const appB = await appOf(makeApp(makeService({ model: second, cache, modelId: 'model-b' })));

    await (await appA.handle(askRequest('How many files?'))).text();
    await (await appB.handle(askRequest('How many files?'))).text();
    await (await appA.handle(askRequest('How many files?'))).text();

    expect(first.doStreamCalls).toHaveLength(1);
    expect(second.doStreamCalls).toHaveLength(1);
  });

  it('expires a cached answer after its TTL', async () => {
    let nowMs = Date.parse('2026-12-12T10:00:00.000Z');
    const cache = createMemoryAskCache({ ttlMs: 1_000, now: () => nowMs });
    const model = fakeModel();
    const app = await appOf(makeApp(makeService({ model, cache })));

    await (await app.handle(askRequest('How many files?'))).text();
    nowMs += 1_500;
    await (await app.handle(askRequest('How many files?'))).text();

    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('keeps a production answer cached for a day, not ten minutes', async () => {
    let nowMs = Date.parse('2026-12-12T10:00:00.000Z');
    const model = fakeModel();
    const app = await appOf(wiredApp({ model, now: () => nowMs }));

    await (await app.handle(askRequest('How many files?'))).text();
    nowMs += 23 * 60 * 60 * 1000;
    await (await app.handle(askRequest('How many files?'))).text();
    expect(model.doStreamCalls).toHaveLength(1);

    nowMs += 60 * 60 * 1000 + 1_000;
    await (await app.handle(askRequest('How many files?'))).text();
    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('bounds the cache so attacker-chosen questions cannot grow memory', async () => {
    const cache = createMemoryAskCache({ maxEntries: 2 });
    const model = fakeModel();
    const app = await appOf(makeApp(makeService({ model, cache })));

    for (const question of ['one', 'two', 'three']) {
      await (await app.handle(askRequest(question))).text();
    }
    expect(model.doStreamCalls).toHaveLength(3);

    // `one` was evicted by insertion order, so asking it again is a miss.
    await (await app.handle(askRequest('one'))).text();
    expect(model.doStreamCalls).toHaveLength(4);
  });

  it('never serves a cached answer for an analysis that is now out of scope', async () => {
    let view: AnalysisView | null = analysis();
    const model = fakeModel();
    const service = createAskService({
      readAnalysis: async () => {
        if (view === null) {
          throw new ApiProblemError(404, 'The analysis was not found.', {
            type: 'https://gitg.xyz/problems/analysis-not-found',
            title: 'Analysis Not Found',
          });
        }
        return view;
      },
      model,
      logger: silentLogger(),
    });
    const app = await appOf(makeApp(service));

    await (
      await app.handle(
        askRequest('How many files?', { headers: { 'x-forwarded-for': '203.0.113.1' } }),
      )
    ).text();
    view = null;

    const second = await app.handle(
      askRequest('How many files?', { headers: { 'x-forwarded-for': '203.0.113.2' } }),
    );

    expect(second.status).toBe(404);
    expect(model.doStreamCalls).toHaveLength(1);
  });
});

describe('Ask per-request limits', () => {
  it('gives up on a provider that never answers within the timeout', async () => {
    const { model, providerSignal } = hangingModel();
    const app = await appOf(makeApp(makeService({ model, requestTimeoutMs: 150 })));

    const startedAt = performance.now();
    const response = await app.handle(askRequest('How many files?'));
    const elapsedMs = performance.now() - startedAt;

    expect(response.status).toBe(502);
    expect(elapsedMs).toBeLessThan(3_000);
    expect(providerSignal()?.aborted).toBe(true);
  });

  it('keeps the provider timeout at or under thirty seconds', () => {
    expect(ASK_REQUEST_TIMEOUT_MS).toBeGreaterThan(0);
    expect(ASK_REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });

  it('asks the provider for at most 1500 output tokens', async () => {
    const model = fakeModel();
    const app = await appOf(makeApp(makeService({ model })));

    await (await app.handle(askRequest('How many files?'))).text();

    expect(model.doStreamCalls[0]?.maxOutputTokens).toBe(ASK_MAX_OUTPUT_TOKENS);
    expect(ASK_MAX_OUTPUT_TOKENS).toBe(1_500);
  });

  it('aborts the provider call when the client disconnects and caches nothing', async () => {
    const { model, providerSignal } = abortThenAnswerModel();
    const app = await appOf(makeApp(makeService({ model })));
    const disconnect = new AbortController();

    const response = await app.handle(askRequest('How many files?', { signal: disconnect.signal }));
    expect(response.status).toBe(200);
    expect(model.doStreamCalls).toHaveLength(1);

    // Attach the read handler before aborting so the rejection is observed.
    const body = response.text();
    disconnect.abort();

    // The abort reaches the provider synchronously; nothing here waits on it.
    expect(providerSignal()?.aborted).toBe(true);
    await expect(body).rejects.toBeDefined();

    // Nothing was cached from the aborted call, so the retry reaches the model.
    const retry = await app.handle(askRequest('How many files?'));
    expect(retry.status).toBe(200);
    expect(await retry.text()).toBe(PROGRAM);
    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('streams a shared generation to a joiner chunk by chunk before it finishes', async () => {
    const second = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    let finished = false;
    const model = new MockLanguageModelV3({
      modelId: 'fake-answer',
      doStream: async () => ({
        stream: new ReadableStream<StreamPart>({
          async start(controller) {
            controller.enqueue({ type: 'text-start', id: 'answer' });
            controller.enqueue({
              type: 'text-delta',
              id: 'answer',
              delta: 'root = Stack([total])\n',
            });
            await second.promise;
            controller.enqueue({ type: 'text-delta', id: 'answer', delta: 'total = ' });
            await last.promise;
            controller.enqueue({ type: 'text-delta', id: 'answer', delta: 'Stat("files")' });
            controller.enqueue({ type: 'text-end', id: 'answer' });
            controller.enqueue({
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 5, reasoning: 0 },
              },
            });
            finished = true;
            controller.close();
          },
        }),
        warnings: [],
      }),
    });
    const app = await appOf(makeApp(makeService({ model })));

    const leader = await app.handle(askRequest('How many files?'));
    const joiner = await app.handle(askRequest('How many files?'));
    expect(leader.status).toBe(200);
    expect(joiner.status).toBe(200);
    const leaderText = leader.text();

    const reader = joiner.body?.getReader();
    if (reader === undefined) throw new Error('the joiner response has no body');
    const decoder = new TextDecoder();
    const received: string[] = [];
    const readChunk = async (): Promise<string | null> => {
      const next = await reader.read();
      if (next.done) return null;
      const text = decoder.decode(next.value);
      received.push(text);
      return text;
    };

    // The joiner replays the buffered first chunk, then follows a live one
    // while the provider still holds back the rest of the answer.
    expect(await readChunk()).toBe('root = Stack([total])\n');
    second.resolve();
    expect(await readChunk()).toBe('total = ');
    expect(finished).toBe(false);

    last.resolve();
    while ((await readChunk()) !== null) {
      // Drain the rest of the joiner's stream.
    }

    expect(received.length).toBeGreaterThan(2);
    expect(received.join('')).toBe(PROGRAM);
    expect(await leaderText).toBe(PROGRAM);
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('keeps a shared generation alive for a joiner when the leader disconnects', async () => {
    const release = Promise.withResolvers<void>();
    let providerAborted = false;
    const model = new MockLanguageModelV3({
      modelId: 'fake-answer',
      doStream: async ({ abortSignal }) => {
        abortSignal?.addEventListener('abort', () => {
          providerAborted = true;
        });
        return {
          stream: new ReadableStream<StreamPart>({
            async start(controller) {
              controller.enqueue({ type: 'text-start', id: 'answer' });
              controller.enqueue({
                type: 'text-delta',
                id: 'answer',
                delta: 'root = Stack([total])\n',
              });
              await release.promise;
              if (abortSignal?.aborted) {
                controller.error(new Error('aborted'));
                return;
              }
              controller.enqueue({
                type: 'text-delta',
                id: 'answer',
                delta: 'total = Stat("files")',
              });
              controller.enqueue({ type: 'text-end', id: 'answer' });
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: {
                  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
              });
              controller.close();
            },
          }),
          warnings: [],
        };
      },
    });
    const app = await appOf(makeApp(makeService({ model })));

    const leaderDisconnect = new AbortController();
    const leader = await app.handle(
      askRequest('How many files?', {
        signal: leaderDisconnect.signal,
        headers: { 'x-forwarded-for': '203.0.113.10' },
      }),
    );
    expect(leader.status).toBe(200);
    const leaderBody = leader.text();

    const joinerPromise = app.handle(
      askRequest('How many files?', {
        headers: { 'x-forwarded-for': '203.0.113.11' },
      }),
    );
    await Bun.sleep(10);

    leaderDisconnect.abort();
    await expect(leaderBody).rejects.toBeDefined();
    expect(providerAborted).toBe(false);

    release.resolve();
    const joiner = await joinerPromise;
    expect(joiner.status).toBe(200);
    expect(await joiner.text()).toBe(PROGRAM);
    expect(model.doStreamCalls).toHaveLength(1);

    // The completed answer was cached for a subsequent caller.
    const cached = await app.handle(
      askRequest('How many files?', {
        headers: { 'x-forwarded-for': '203.0.113.12' },
      }),
    );
    expect(cached.status).toBe(200);
    expect(await cached.text()).toBe(PROGRAM);
    expect(model.doStreamCalls).toHaveLength(1);
  });
});

describe('Ask provider error mapping', () => {
  const mappings: ReadonlyArray<readonly [unknown, number]> = [
    // A refusal can carry the type without a status; the type decides.
    [{ type: 'limit_exceeded', message: SENTINEL }, 429],
    [{ type: 'invalid_api_key', message: SENTINEL }, 503],
    [{ status: 429, type: 'promotion_blocked', message: SENTINEL }, 429],
    [{ status: 429, type: 'insufficient_balance', message: SENTINEL }, 503],
    [{ status: 429, type: 'org_blocked', message: SENTINEL }, 503],
    [{ status: 429, type: 'org_inactive', message: SENTINEL }, 503],
    [{ status: 429, type: 'enrollment_incomplete', message: SENTINEL }, 503],
    [{ status: 429, type: 'ERR_BILLING_THRESHOLD_EXCEEDED', message: SENTINEL }, 503],
    [{ status: 401, type: 'invalid_api_key', message: SENTINEL }, 503],
    [{ status: 403, type: 'permission_error', message: SENTINEL }, 503],
    [{ status: 429, message: SENTINEL }, 429],
    [{ status: 500, message: SENTINEL }, 502],
    [{ status: 502, type: 'api_error', message: SENTINEL }, 502],
  ];

  it('maps refusals to our own problem codes without echoing provider text', async () => {
    for (const [error, expectedStatus] of mappings) {
      const logs = captureLogs();
      const logger = createLogger({ level: 'debug', destination: logs.destination });
      const app = await appOf(makeApp(makeService({ model: failingModel(error), logger })));

      const response = await app.handle(askRequest(`How many files? ${expectedStatus}`));
      const body = await response.text();

      expect(response.status).toBe(expectedStatus);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
      expect(body).not.toContain(SENTINEL);
      for (const entry of logs.entries()) {
        expect(JSON.stringify(entry)).not.toContain(SENTINEL);
      }
    }
  });

  it('maps a provider stream error part without echoing it', async () => {
    const logs = captureLogs();
    const logger = createLogger({ level: 'debug', destination: logs.destination });
    const model = new MockLanguageModelV3({
      modelId: 'fake-answer',
      doStream: async () => ({
        stream: simulateReadableStream<StreamPart>({
          chunks: [
            {
              type: 'error',
              error: { type: 'limit_exceeded', message: SENTINEL },
            },
          ],
        }),
        warnings: [],
      }),
    });
    const app = await appOf(makeApp(makeService({ model, logger })));

    const response = await app.handle(askRequest('How many files?'));
    const body = await response.text();

    expect(response.status).toBe(429);
    expect(body).not.toContain(SENTINEL);
    for (const entry of logs.entries()) {
      expect(JSON.stringify(entry)).not.toContain(SENTINEL);
    }
  });
});
