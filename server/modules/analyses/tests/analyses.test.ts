import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { ApiProblemError } from '@server/lib/http/problem';
import { createLogger } from '@server/lib/logger';
import {
  ANALYZER_VERSION,
  type AnalysisService,
  type AnalysisServiceOptions,
  createAnalysisService,
  decryptToken,
  encryptToken,
  loadProductionParserInput,
  reportStage,
} from '@server/modules/analyses';
import { createRepositoryService, type RepositoryService } from '@server/modules/repositories';
import { MOCK_MAIN_SHA, MOCK_UPSTREAM_MARKER } from '@server/modules/repositories/github-client';
import {
  type AnalysisPollPayload,
  captureLogs,
  type LogCapture,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import { MultiDirectedGraph } from 'graphology';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'analyses-integration-hmac-secret-at-least-32-chars';
/** One queue per test file, so another process on the shared database never consumes these jobs. */
const QUEUE_NAME = `analysis_integration_${randomUUID()}`;

const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'debug',
  RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000',
  WORKER_MODE: 'inline',
  TOKEN_HMAC_SECRET: SECRET,
} as const;

let database: Database;
let analysisService: AnalysisService;
let app: ReturnType<typeof createApp>;
let logs: LogCapture;
let logger: Logger;
let repositoryService: RepositoryService;
let lifecycleServiceSequence = 0;

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

function analyzeRepoRequest(
  repo: string,
  ref?: string,
  headers: Record<string, string> = {},
): Request {
  return request(`/api/v1/repositories/mock/${repo}/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(ref === undefined ? {} : { ref }),
  });
}

function analyzeRequest(ref?: string, headers: Record<string, string> = {}): Request {
  return analyzeRepoRequest('gitg', ref, headers);
}

function cancelRequest(id: string): Request {
  return request(`/api/v1/analyses/${id}/cancel`, { method: 'POST' });
}

async function analysisIdFrom(response: Response): Promise<string> {
  const body = (await response.json()) as {
    data: { analysisId?: string; id?: string };
  };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('response did not include an analysis id');
  return id;
}

async function readAnalysis(
  target: { handle(request: Request): Promise<Response> },
  analysisId: string,
): Promise<AnalysisPollPayload> {
  const response = await target.handle(request(`/api/v1/analyses/${analysisId}`));
  if (response.status !== 200) {
    throw new Error(
      `Reading analysis ${analysisId} failed: ${response.status} ${await response.text()}`,
    );
  }
  const body = (await response.json()) as { data: AnalysisPollPayload };
  return body.data;
}

async function waitForStatus(
  target: { handle(request: Request): Promise<Response> },
  analysisId: string,
  statuses: readonly string[],
  timeoutMs = 15_000,
): Promise<AnalysisPollPayload> {
  const deadline = Date.now() + timeoutMs;
  let last: AnalysisPollPayload | undefined;
  while (Date.now() < deadline) {
    last = await readAnalysis(target, analysisId);
    if (statuses.includes(last.status)) return last;
    await Bun.sleep(25);
  }
  throw new Error(
    `Analysis ${analysisId} did not reach ${statuses.join('/')} within ${timeoutMs}ms (last: ${last?.status ?? 'unknown'}).`,
  );
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(25);
  }
  throw new Error(`Condition was not met within ${timeoutMs}ms.`);
}

async function eventStages(analysisId: string): Promise<string[]> {
  const rows = await database.pool.query<{ stage: string }>(
    'SELECT stage FROM analysis_events WHERE analysis_id = $1 ORDER BY seq',
    [analysisId],
  );
  return rows.rows.map((row) => row.stage);
}

/** Live `pg-boss` jobs (created/retry/active) still carrying this analysis id. */
async function liveJobCountFor(analysisId: string): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    `SELECT count(*)::int AS count
     FROM pgboss.job_common
     WHERE data->>'analysisId' = $1 AND state IN ('created', 'retry', 'active')`,
    [analysisId],
  );
  return rows.rows[0]?.count ?? 0;
}

/** Waits for the handler's settlement to remove the analysis's live job. */
async function expectNoLiveJob(analysisId: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let count = await liveJobCountFor(analysisId);
  while (count > 0 && Date.now() < deadline) {
    await Bun.sleep(25);
    count = await liveJobCountFor(analysisId);
  }
  expect(count).toBe(0);
}

/** Seeds a live job for `mock/gitg`'s key that no analysis row owns. */
async function seedStaleAnalysisJob(): Promise<string> {
  const boss = new PgBoss({ connectionString: TEST_DATABASE_URL, schema: 'pgboss' });
  boss.on('error', () => undefined);
  await boss.start();
  try {
    const jobId = await boss.send(
      QUEUE_NAME,
      {
        analysisId: crypto.randomUUID(),
        owner: 'mock',
        repo: 'gitg',
        commitSha: MOCK_MAIN_SHA,
      },
      {
        singletonKey: `mock/gitg@${MOCK_MAIN_SHA}@public@${ANALYZER_VERSION}`,
        startAfter: new Date(Date.now() + 60_000),
      },
    );
    if (jobId === null) throw new Error('failed to seed a stale analysis job');
    return jobId;
  } finally {
    await boss.stop({ graceful: true });
  }
}

function readyWorkerCount(): number {
  return logs.entries().filter((entry) => entry.msg === 'compute worker ready').length;
}

function buildApp(
  service: AnalysisService,
  serviceRepository: RepositoryService = repositoryService,
): ReturnType<typeof createApp> {
  const env = parseEnv(TEST_ENV);
  return createApp({
    env,
    logger,
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    repositoryService: serviceRepository,
    analysisService: service,
  });
}

/**
 * Boots a dedicated service on its own pg-boss queue so lifecycle scenarios
 * can inject short durations without disturbing the shared inline consumer.
 * Both the app-side and compute-thread repository services opt into the mock
 * scenarios; production wiring never sets either flag.
 */
async function withLifecycleService(
  options: Partial<AnalysisServiceOptions>,
  run: (target: ReturnType<typeof createApp>) => Promise<void>,
): Promise<void> {
  lifecycleServiceSequence += 1;
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  const scenarioRepositoryService = createRepositoryService({
    hmacSecret: SECRET,
    logger,
    enableMockScenarios: true,
  });
  const service = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService: scenarioRepositoryService,
    logger,
    hmacSecret: SECRET,
    workerMode: 'inline',
    cleanupSchedule: false,
    jobTimeoutMs: 30_000,
    parseDeadlineMs: 20_000,
    queueName: `analysis_lifecycle_${lifecycleServiceSequence}_${suffix}`,
    queue: { retryLimit: 2, retryDelaySeconds: 0, retryDelayMaxSeconds: 0 },
    enableMockScenarios: true,
    ...options,
  });
  const target = buildApp(service, scenarioRepositoryService);
  await service.start();
  try {
    await run(target);
  } finally {
    await service.stop();
  }
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);

  const env = parseEnv(TEST_ENV);
  logs = captureLogs();
  logger = createLogger({ level: env.LOG_LEVEL, destination: logs.destination });
  database = createDatabase(TEST_DATABASE_URL, { logger });
  repositoryService = createRepositoryService({ hmacSecret: SECRET, logger });

  analysisService = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService,
    logger,
    hmacSecret: SECRET,
    workerMode: 'inline',
    cleanupSchedule: false,
    jobTimeoutMs: 60_000,
    parseDeadlineMs: 45_000,
    queueName: QUEUE_NAME,
  });
  await analysisService.start();

  app = buildApp(analysisService);
}, 60_000);

afterAll(async () => {
  await analysisService.stop();
  await database.close();
});

beforeEach(async () => {
  await database.pool.query(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );
});

describe('POST /repositories/:owner/:repo/analyze', () => {
  it('returns 202 with a Location, completes inline, and records stages in order', async () => {
    const response = await app.handle(analyzeRequest());
    expect(response.status).toBe(202);
    expect(response.headers.get('location')).toMatch(/^\/api\/v1\/analyses\/[0-9a-f-]+$/);

    const analysisId = await analysisIdFrom(response);
    const analysis = await waitForAnalysisCompletion(app, analysisId);
    expect(analysis.status).toBe('completed');
    expect(analysis.commitSha).toBeTypeOf('string');
    await expectNoLiveJob(analysisId);

    const events = await database.pool.query<{ seq: number; stage: string }>(
      'SELECT seq, stage FROM analysis_events WHERE analysis_id = $1 ORDER BY seq',
      [analysisId],
    );
    expect(events.rows.map((row) => row.stage)).toEqual([
      'analysis.queued',
      'analysis.started',
      'repository.fetching',
      'repository.parsing',
      'graph.building',
      'analysis.completed',
    ]);
    expect(events.rows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  }, 60_000);

  it('returns 200 with the same analysis id and enqueues nothing new', async () => {
    const first = await app.handle(analyzeRequest());
    const firstId = await analysisIdFrom(first);
    await waitForAnalysisCompletion(app, firstId);

    const second = await app.handle(analyzeRequest());
    expect(second.status).toBe(200);
    expect(await analysisIdFrom(second)).toBe(firstId);

    const rows = await database.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM analyses',
    );
    expect(rows.rows[0]?.count).toBe(1);

    const queuedEvents = await database.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM analysis_events WHERE analysis_id = $1 AND stage = 'analysis.queued'",
      [firstId],
    );
    expect(queuedEvents.rows[0]?.count).toBe(1);
  }, 60_000);

  it('coalesces two concurrent POSTs into one analysis', async () => {
    const [first, second] = await Promise.all([
      app.handle(analyzeRequest()),
      app.handle(analyzeRequest()),
    ]);

    expect([first.status, second.status].every((status) => status === 202 || status === 200)).toBe(
      true,
    );
    const ids = await Promise.all([analysisIdFrom(first), analysisIdFrom(second)]);
    expect(new Set(ids).size).toBe(1);

    const rows = await database.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM analyses',
    );
    expect(rows.rows[0]?.count).toBe(1);

    await waitForAnalysisCompletion(app, ids[0] ?? '');
  }, 60_000);
});

describe('GET /repositories/:owner/:repo/graph', () => {
  async function completedAnalysis(): Promise<string> {
    const analyze = await app.handle(analyzeRequest());
    const analysisId = await analysisIdFrom(analyze);
    await waitForAnalysisCompletion(app, analysisId);
    return analysisId;
  }

  it('returns 404 ANALYSIS_NOT_FOUND before any analysis exists', async () => {
    const response = await app.handle(request('/api/v1/repositories/mock/gitg/graph'));
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    const body = (await response.json()) as { type: string; title: string; detail: string };
    expect(body.type).toContain('analysis-not-found');
    expect(body.title).toBe('Analysis Not Found');
    expect(body.detail).toBe('The analysis was not found.');
  });

  it('serves the stored gzip body byte-for-byte when the client accepts gzip', async () => {
    const analysisId = await completedAnalysis();

    const response = await app.handle(
      request('/api/v1/repositories/mock/gitg/graph', {
        headers: { 'accept-encoding': 'gzip' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-encoding')).toBe('gzip');
    const vary = (response.headers.get('vary') ?? '').toLowerCase();
    expect(vary).toContain('accept-encoding');
    expect(vary).toContain('x-github-token');

    const delivered = new Uint8Array(await response.arrayBuffer());
    const stored = await database.pool.query<{ bytes: Buffer }>(
      'SELECT bytes FROM graph_snapshots WHERE analysis_id = $1',
      [analysisId],
    );
    expect(delivered).toEqual(new Uint8Array(stored.rows[0]?.bytes ?? []));

    const body = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(delivered))) as {
      analysisId: string;
      sha: string;
      truncated: boolean;
      graph: unknown;
      data?: unknown;
      meta?: unknown;
    };
    expect(body.data).toBeUndefined();
    expect(body.meta).toBeUndefined();
    expect(body.analysisId).toBe(analysisId);
    expect(body.truncated).toBe(false);

    const graph = MultiDirectedGraph.from(body.graph as never);
    expect(graph.hasNode('repo:mock/gitg')).toBe(true);
    expect(graph.order).toBeGreaterThan(1);
  }, 60_000);

  it('decompresses once to plain JSON when gzip is not accepted', async () => {
    const analysisId = await completedAnalysis();

    const response = await app.handle(
      request('/api/v1/repositories/mock/gitg/graph', {
        headers: { 'accept-encoding': 'identity' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-encoding')).toBeNull();
    expect(response.headers.get('content-type')).toContain('application/json');

    const body = (await response.json()) as {
      analysisId: string;
      truncated: boolean;
      graph: unknown;
    };
    expect(body.analysisId).toBe(analysisId);
    const graph = MultiDirectedGraph.from(body.graph as never);
    expect(graph.hasNode('repo:mock/gitg')).toBe(true);
  }, 60_000);

  it('keeps the CORS Origin in Vary alongside the token on detail and graph', async () => {
    const origin = 'http://allowed.test';

    const detail = await app.handle(
      request('/api/v1/repositories/mock/gitg', { headers: { origin } }),
    );
    expect(detail.status).toBe(200);

    await completedAnalysis();
    const graph = await app.handle(
      request('/api/v1/repositories/mock/gitg/graph', { headers: { origin } }),
    );
    expect(graph.status).toBe(200);

    const missing = await app.handle(
      request(`/api/v1/analyses/${crypto.randomUUID()}`, { headers: { origin } }),
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toBe('application/problem+json');

    for (const response of [detail, graph, missing]) {
      const vary = (response.headers.get('vary') ?? '').toLowerCase();
      expect(vary).toContain('origin');
      expect(vary).toContain('x-github-token');
    }
  });

  it('returns 304 with no body when If-None-Match matches the ETag', async () => {
    await completedAnalysis();

    const first = await app.handle(
      request('/api/v1/repositories/mock/gitg/graph', {
        headers: { 'accept-encoding': 'gzip' },
      }),
    );
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(etag?.startsWith('W/"graph-')).toBe(true);

    const second = await app.handle(
      request('/api/v1/repositories/mock/gitg/graph', {
        headers: { 'accept-encoding': 'gzip', 'if-none-match': etag ?? '' },
      }),
    );
    expect(second.status).toBe(304);
    expect(second.headers.get('etag')).toBe(etag);
    expect((await second.arrayBuffer()).byteLength).toBe(0);
  }, 60_000);

  it('sends no-cache for anonymous callers and private, no-store with a token', async () => {
    await completedAnalysis();

    const anonymous = await app.handle(request('/api/v1/repositories/mock/gitg/graph'));
    expect(anonymous.status).toBe(200);
    expect(anonymous.headers.get('cache-control')).toBe('no-cache');

    const credentialed = await app.handle(
      request('/api/v1/repositories/mock/gitg/graph', {
        headers: { 'x-github-token': 'ghp_graph_cache_test' },
      }),
    );
    expect(credentialed.status).toBe(200);
    expect(credentialed.headers.get('cache-control')).toBe('private, no-store');
  }, 60_000);
});

describe('GET /analyses/:id and OpenAPI', () => {
  it('returns the stored analysis and documents every new route', async () => {
    const analyze = await app.handle(analyzeRequest());
    const analysisId = await analysisIdFrom(analyze);
    await waitForAnalysisCompletion(app, analysisId);

    const detail = await app.handle(request(`/api/v1/analyses/${analysisId}`));
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      data: { status: string; counts: { nodes: number } | null };
    };
    expect(detailBody.data.status).toBe('completed');
    expect(detailBody.data.counts?.nodes).toBeGreaterThan(0);

    const specResponse = await app.handle(request('/openapi/json'));
    const spec = (await specResponse.json()) as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };

    const analyzeOperation = spec.paths['/api/v1/repositories/{owner}/{repo}/analyze']?.post;
    expect(analyzeOperation).toBeDefined();
    expect(analyzeOperation?.responses).toHaveProperty('200');
    expect(analyzeOperation?.responses).toHaveProperty('202');
    expect(analyzeOperation?.responses).toHaveProperty('404');

    const graphOperation = spec.paths['/api/v1/repositories/{owner}/{repo}/graph']?.get;
    expect(graphOperation).toBeDefined();
    expect(graphOperation?.responses).toHaveProperty('200');
    expect(graphOperation?.responses).toHaveProperty('304');
    expect(graphOperation?.responses).toHaveProperty('404');

    const analysisOperation = spec.paths['/api/v1/analyses/{id}']?.get;
    expect(analysisOperation).toBeDefined();
    expect(analysisOperation?.responses).toHaveProperty('200');
    expect(analysisOperation?.responses).toHaveProperty('400');
    expect(analysisOperation?.responses).toHaveProperty('404');

    for (const operation of [analyzeOperation, graphOperation, analysisOperation]) {
      const notFound = operation?.responses['404'] as
        | { content?: Record<string, unknown> }
        | undefined;
      expect(notFound?.content?.['application/problem+json']).toBeDefined();
    }
  }, 60_000);

  it('answers an unknown analysis id with the same repository-not-found problem as an unreadable one', async () => {
    const unknown = crypto.randomUUID();

    const read = await app.handle(request(`/api/v1/analyses/${unknown}`));
    expect(read.status).toBe(404);
    const readProblem = (await read.json()) as { type: string; title: string };
    expect(readProblem.type).toBe('https://gitg.xyz/problems/repository-not-found');
    expect(readProblem.title).toBe('Repository Not Found');

    const cancel = await app.handle(cancelRequest(unknown));
    expect(cancel.status).toBe(404);
    const cancelProblem = (await cancel.json()) as { type: string; title: string };
    expect(cancelProblem.type).toBe('https://gitg.xyz/problems/repository-not-found');
    expect(cancelProblem.title).toBe('Repository Not Found');
  }, 30_000);

  it('keeps the original stack when isolation headers rebuild a problem', async () => {
    const stackLogs = captureLogs();
    const stackLogger = createLogger({ level: 'debug', destination: stackLogs.destination });
    const failure = new ApiProblemError(500, 'The analysis failed.', {
      type: 'https://gitg.xyz/problems/analysis-failed',
      title: 'Analysis Failed',
    });
    failure.stack = 'Error: planted-analysis-stack\n    at planted';
    const unreachable = (): never => {
      throw new Error('not used by this test');
    };
    const failingService: AnalysisService = {
      start: () => Promise.resolve(),
      stop: () => Promise.resolve(),
      getAnalysis: async () => {
        throw failure;
      },
      requestAnalysis: unreachable,
      cancelAnalysis: unreachable,
      getGraph: unreachable,
      getGraphByAnalysisId: unreachable,
      getFileByAnalysisId: unreachable,
      assertGraphReadable: unreachable,
      getGraphDigestFacts: unreachable,
      listRepositories: unreachable,
      getRepositoryDetail: unreachable,
      getPublicRepositorySeo: unreachable,
      listPublicRepositoriesForSitemap: unreachable,
      runCleanup: unreachable,
      activeEventSubscribers: () => 0,
      subscribeEvents: async function* () {
        yield { type: 'heartbeat' as const };
        throw new Error('not used by this test');
      },
    };
    const stackApp = createApp({
      env: parseEnv(TEST_ENV),
      logger: stackLogger,
      checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
      repositoryService,
      analysisService: failingService,
    });

    const response = await stackApp.handle(
      request(`/api/v1/analyses/${crypto.randomUUID()}`, {
        headers: { 'x-github-token': 'ghp_stack_test' },
      }),
    );
    expect(response.status).toBe(500);
    const diagnostic = stackLogs.entries().find((entry) => entry.msg === 'request failed');
    expect(JSON.stringify(diagnostic)).toContain('planted-analysis-stack');
  }, 30_000);
});

describe('pg-boss and compute isolation', () => {
  it('creates its own pgboss schema without touching public migrations', async () => {
    const schema = await database.pool.query<{ schema_name: string }>(
      "SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'pgboss'",
    );
    expect(schema.rows).toHaveLength(1);

    const tables = await database.pool.query<{ table_schema: string }>(
      "SELECT table_schema FROM information_schema.tables WHERE table_name IN ('analyses', 'analysis_events', 'graph_snapshots', 'repositories')",
    );
    expect(tables.rows.length).toBeGreaterThan(0);
    expect(tables.rows.every((row) => row.table_schema === 'public')).toBe(true);

    const queue = await database.pool.query<{ name: string }>(
      'SELECT name FROM pgboss.queue WHERE name = $1',
      [QUEUE_NAME],
    );
    expect(queue.rows).toHaveLength(1);
  });

  it('parses in a worker thread whose environment has no database URL or secrets', async () => {
    const analyze = await app.handle(analyzeRequest());
    const analysisId = await analysisIdFrom(analyze);
    await waitForAnalysisCompletion(app, analysisId);

    const ready = logs.entries().find((entry) => entry.msg === 'compute worker ready');
    expect(ready).toBeDefined();
    expect(ready?.mainThread).toBe(false);

    const envKeys = (ready?.envKeys as string[] | undefined) ?? [];
    expect(envKeys).not.toContain('DATABASE_URL');
    expect(envKeys).not.toContain('TEST_DATABASE_URL');
    expect(envKeys).not.toContain('TOKEN_HMAC_SECRET');
    expect(envKeys).not.toContain('TOKEN_ENCRYPTION_KEY');
  }, 60_000);
});

describe('production wasm loader', () => {
  it('resolves the runtime and seven grammars from installed packages, not fixtures', async () => {
    const { sources } = await loadProductionParserInput();
    expect(sources).toHaveLength(8);
    for (const source of sources) {
      expect(source.path).toContain('node_modules');
      expect(source.path).not.toMatch(/[\\/](tests|fixtures)[\\/]/);
    }
  }, 30_000);
});

describe('token encryption', () => {
  const KEY = 'k'.repeat(32);
  const TOKEN = 'ghp_private_token_value';
  const ANALYSIS_ID = '3f6a1d6e-1c5f-4b8e-9d47-2b1f0c9a7e11';

  function tamper(part: number): string {
    const encrypted = encryptToken(KEY, TOKEN, ANALYSIS_ID);
    const parts = encrypted.split('.');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    const value = parts[part] ?? '';
    const flipped = `${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}`;
    parts[part] = flipped;
    return parts.join('.');
  }

  it('round-trips a token under its analysis id and never stores it in plaintext', () => {
    const encrypted = encryptToken(KEY, TOKEN, ANALYSIS_ID);

    expect(encrypted).not.toContain(TOKEN);
    expect(encrypted.startsWith('v1.')).toBe(true);
    expect(decryptToken(KEY, encrypted, ANALYSIS_ID)).toBe(TOKEN);
  });

  it('uses a fresh random IV for every encryption', () => {
    const first = encryptToken(KEY, TOKEN, ANALYSIS_ID).split('.')[1];
    const second = encryptToken(KEY, TOKEN, ANALYSIS_ID).split('.')[1];
    expect(first).not.toBe(second);
  });

  it('rejects a tampered ciphertext, IV, or auth tag', () => {
    for (const part of [1, 2, 3]) {
      expect(() => decryptToken(KEY, tamper(part), ANALYSIS_ID)).toThrow();
    }
  });

  it('rejects an authentication tag that is not 16 bytes', () => {
    const [version, iv, tag, ciphertext] = encryptToken(KEY, TOKEN, ANALYSIS_ID).split('.');
    const shortTag = Buffer.from(tag ?? '', 'base64url')
      .subarray(0, 8)
      .toString('base64url');

    expect(() =>
      decryptToken(KEY, [version, iv, shortTag, ciphertext].join('.'), ANALYSIS_ID),
    ).toThrow('invalid authentication tag');
  });

  it('rejects a different analysis id as additional authenticated data', () => {
    const encrypted = encryptToken(KEY, TOKEN, ANALYSIS_ID);
    expect(() => decryptToken(KEY, encrypted, crypto.randomUUID())).toThrow();
  });

  it('rejects decryption under a different key', () => {
    const encrypted = encryptToken(KEY, TOKEN, ANALYSIS_ID);
    expect(() => decryptToken('z'.repeat(32), encrypted, ANALYSIS_ID)).toThrow();
  });
});

describe('job lifecycle: mock scenario gate', () => {
  it('does not route lifecycle scenarios to the mock adapter without the opt-in', async () => {
    const calls: string[] = [];
    const notFoundFetch = (async (input: Parameters<typeof fetch>[0]) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const gatedRepositoryService = createRepositoryService({
      hmacSecret: SECRET,
      logger,
      fetch: notFoundFetch,
    });
    const service = createAnalysisService({
      database,
      databaseUrl: TEST_DATABASE_URL,
      repositoryService: gatedRepositoryService,
      logger,
      hmacSecret: SECRET,
      workerMode: 'off',
      queueName: `analysis_gate_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
    });
    const target = buildApp(service, gatedRepositoryService);
    await service.start();
    try {
      const response = await target.handle(analyzeRepoRequest('gitg-stuck'));
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toBe('application/problem+json');
      // Reached the real GitHub client with the injected fetch, never the mock.
      expect(calls.length).toBeGreaterThan(0);

      const rows = await database.pool.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM analyses',
      );
      expect(rows.rows[0]?.count).toBe(0);
    } finally {
      await service.stop();
    }
  }, 30_000);
});

describe('job lifecycle: cancel', () => {
  it('cancels a queued analysis immediately without starting compute', async () => {
    await withLifecycleService({ workerMode: 'off' }, async (target) => {
      const analyze = await target.handle(analyzeRequest());
      expect(analyze.status).toBe(202);
      const analysisId = await analysisIdFrom(analyze);

      const cancel = await target.handle(cancelRequest(analysisId));
      expect(cancel.status).toBe(202);
      const body = (await cancel.json()) as { data: { analysisId: string; status: string } };
      expect(body.data.analysisId).toBe(analysisId);
      expect(body.data.status).toBe('cancelled');

      const analysis = await readAnalysis(target, analysisId);
      expect(analysis.status).toBe('cancelled');
      await expectNoLiveJob(analysisId);

      const stages = await eventStages(analysisId);
      expect(stages).not.toContain('analysis.started');
      expect(stages.at(-1)).toBe('analysis.cancelled');
    });
  }, 30_000);

  it('returns 409 when the analysis already finished', async () => {
    const analyze = await app.handle(analyzeRequest());
    const analysisId = await analysisIdFrom(analyze);
    await waitForAnalysisCompletion(app, analysisId);

    const cancel = await app.handle(cancelRequest(analysisId));
    expect(cancel.status).toBe(409);
    expect(cancel.headers.get('content-type')).toBe('application/problem+json');
    const body = (await cancel.json()) as { type: string; status: number };
    expect(body.status).toBe(409);
    expect(body.type).toContain('analysis-already-finished');
  }, 60_000);

  it('cancels a running analysis, replaces its thread, and completes a new attempt', async () => {
    await withLifecycleService({ jobTimeoutMs: 30_000 }, async (target) => {
      const readyBefore = readyWorkerCount();

      const analyze = await target.handle(analyzeRepoRequest('gitg-slow'));
      expect(analyze.status).toBe(202);
      const analysisId = await analysisIdFrom(analyze);

      await waitForStatus(target, analysisId, ['running']);

      const cancelStarted = Date.now();
      const cancel = await target.handle(cancelRequest(analysisId));
      expect(cancel.status).toBe(202);

      const cancelled = await waitForStatus(target, analysisId, ['cancelled'], 8_000);
      expect(cancelled.status).toBe('cancelled');
      expect(Date.now() - cancelStarted).toBeLessThan(8_000);
      await expectNoLiveJob(analysisId);

      const stages = await eventStages(analysisId);
      expect(stages).toContain('analysis.cancelled');
      expect(stages).not.toContain('analysis.completed');

      // The signal abort terminates the thread and a warm replacement is spawned.
      await waitFor(() => readyWorkerCount() >= readyBefore + 1, 8_000);
      expect(readyWorkerCount()).toBe(readyBefore + 1);

      const retry = await target.handle(analyzeRepoRequest('gitg-slow'));
      expect(retry.status).toBe(202);
      const retryId = await analysisIdFrom(retry);
      expect(retryId).not.toBe(analysisId);

      const completed = await waitForStatus(target, retryId, ['completed'], 20_000);
      expect(completed.status).toBe('completed');
      // The replacement served the next analysis; a late `close` from the
      // terminated thread must not have cleared it and forced a third spawn.
      expect(readyWorkerCount()).toBe(readyBefore + 1);
    });
  }, 60_000);

  it('documents the cancel route', async () => {
    const response = await app.handle(request('/openapi/json'));
    const spec = (await response.json()) as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    const operation = spec.paths['/api/v1/analyses/{id}/cancel']?.post;
    expect(operation).toBeDefined();
    expect(operation?.responses).toHaveProperty('202');
    expect(operation?.responses).toHaveProperty('400');
    expect(operation?.responses).toHaveProperty('404');
    expect(operation?.responses).toHaveProperty('409');
  });
});

describe('job lifecycle: deadlines and timeouts', () => {
  it('completes truncated with a deadline_exceeded diagnostic at the parse deadline', async () => {
    await withLifecycleService({ parseDeadlineMs: -1 }, async (target) => {
      const analyze = await target.handle(analyzeRequest());
      expect(analyze.status).toBe(202);
      const analysisId = await analysisIdFrom(analyze);

      const analysis = await waitForAnalysisCompletion(target, analysisId);
      expect(analysis.status).toBe('completed');
      expect(analysis.truncated).toBe(true);

      const diagnostics = analysis.diagnostics as Array<{ code: string }>;
      expect(diagnostics.some((diagnostic) => diagnostic.code === 'deadline_exceeded')).toBe(true);
    });
  }, 60_000);

  it('starts the parse deadline from the injected clock', async () => {
    // `now() === 0` puts the deadline at epoch + 20 s, so a real wall clock would
    // still be inside it. Only a deadline started from the injected clock is
    // already past, which is the observable effect under test.
    await withLifecycleService({ now: () => 0, parseDeadlineMs: 20_000 }, async (target) => {
      const analyze = await target.handle(analyzeRequest());
      expect(analyze.status).toBe(202);
      const analysisId = await analysisIdFrom(analyze);

      const analysis = await waitForAnalysisCompletion(target, analysisId);
      expect(analysis.status).toBe('completed');
      expect(analysis.truncated).toBe(true);
      const diagnostics = analysis.diagnostics as Array<{ code: string }>;
      expect(diagnostics.some((diagnostic) => diagnostic.code === 'deadline_exceeded')).toBe(true);
    });
  }, 60_000);

  it('fails a stuck thread with ANALYSIS_TIMEOUT and never retries it', async () => {
    await withLifecycleService({ jobTimeoutMs: 600 }, async (target) => {
      const readyBefore = readyWorkerCount();

      const analyze = await target.handle(analyzeRepoRequest('gitg-stuck'));
      expect(analyze.status).toBe(202);
      const analysisId = await analysisIdFrom(analyze);

      const failed = await waitForStatus(target, analysisId, ['failed'], 10_000);
      expect(failed.status).toBe('failed');
      expect(failed.errorCode).toBe('ANALYSIS_TIMEOUT');
      await expectNoLiveJob(analysisId);

      await waitFor(() => readyWorkerCount() >= readyBefore + 1, 8_000);
      expect(readyWorkerCount()).toBe(readyBefore + 1);

      // Longer than the injected retry delays: a retry would add another event.
      await Bun.sleep(700);
      const stages = await eventStages(analysisId);
      expect(stages.filter((stage) => stage === 'analysis.failed')).toHaveLength(1);

      const again = await readAnalysis(target, analysisId);
      expect(again.status).toBe('failed');
      expect(again.errorCode).toBe('ANALYSIS_TIMEOUT');
    });
  }, 30_000);
});

describe('job lifecycle: retries', () => {
  it('retries an injected GitHub 503 and then completes', async () => {
    await withLifecycleService({}, async (target) => {
      const analyze = await target.handle(analyzeRepoRequest('gitg-flaky'));
      expect(analyze.status).toBe(202);
      const analysisId = await analysisIdFrom(analyze);

      const analysis = await waitForAnalysisCompletion(target, analysisId);
      expect(analysis.status).toBe('completed');
      await expectNoLiveJob(analysisId);

      const retried = logs
        .entries()
        .some(
          (entry) =>
            entry.msg === 'transient analysis failure; pg-boss will retry' &&
            entry.analysisId === analysisId,
        );
      expect(retried).toBe(true);
    });
  }, 30_000);

  it('fails an injected GitHub 404 at once with a stable code and no upstream text', async () => {
    await withLifecycleService({}, async (target) => {
      const analyze = await target.handle(analyzeRepoRequest('gitg-missing'));
      expect(analyze.status).toBe(202);
      const analysisId = await analysisIdFrom(analyze);

      const failed = await waitForStatus(target, analysisId, ['failed'], 10_000);
      expect(failed.status).toBe('failed');
      expect(failed.errorCode).toBe('REPO_NOT_FOUND');
      await expectNoLiveJob(analysisId);

      await Bun.sleep(500);
      const stages = await eventStages(analysisId);
      expect(stages.filter((stage) => stage === 'analysis.failed')).toHaveLength(1);

      expect(JSON.stringify(failed)).not.toContain(MOCK_UPSTREAM_MARKER);
      expect(JSON.stringify(logs.entries())).not.toContain(MOCK_UPSTREAM_MARKER);
    });
  }, 30_000);

  it('fails an injected parse exception at once with no retry and no job row', async () => {
    // A non-finite deadline makes the parser throw a plain TypeError, which is
    // an unknown failure: permanent, never a transient retry.
    await withLifecycleService({ parseDeadlineMs: Number.POSITIVE_INFINITY }, async (target) => {
      const analyze = await target.handle(analyzeRequest());
      expect(analyze.status).toBe(202);
      const analysisId = await analysisIdFrom(analyze);

      const failed = await waitForStatus(target, analysisId, ['failed'], 10_000);
      expect(failed.status).toBe('failed');
      expect(failed.errorCode).toBe('ANALYSIS_FAILED');
      await expectNoLiveJob(analysisId);

      // One attempt only: a retry would fetch and parse a second time.
      await Bun.sleep(500);
      const stages = await eventStages(analysisId);
      expect(stages.filter((stage) => stage === 'repository.parsing')).toHaveLength(1);
      expect(stages.filter((stage) => stage === 'analysis.failed')).toHaveLength(1);
      expect(
        logs
          .entries()
          .some(
            (entry) =>
              entry.msg === 'transient analysis failure; pg-boss will retry' &&
              entry.analysisId === analysisId,
          ),
      ).toBe(false);
    });
  }, 30_000);

  it('lets a new attempt for the same commit start and complete after a failure', async () => {
    await withLifecycleService({}, async (target) => {
      const first = await target.handle(analyzeRepoRequest('gitg-fail-3'));
      expect(first.status).toBe(202);
      const firstId = await analysisIdFrom(first);

      const failed = await waitForStatus(target, firstId, ['failed'], 15_000);
      expect(failed.errorCode).toBe('GITHUB_UNAVAILABLE');
      await expectNoLiveJob(firstId);

      const second = await target.handle(analyzeRepoRequest('gitg-fail-3'));
      expect(second.status).toBe(202);
      const secondId = await analysisIdFrom(second);
      expect(secondId).not.toBe(firstId);

      const completed = await waitForStatus(target, secondId, ['completed'], 20_000);
      expect(completed.status).toBe('completed');
      await expectNoLiveJob(secondId);
    });
  }, 60_000);
});

describe('analysis completion helper', () => {
  it('fails at once on a 404 instead of polling to the timeout', async () => {
    const startedAt = Date.now();
    await expect(
      waitForAnalysisCompletion(app, crypto.randomUUID(), { timeoutMs: 5_000 }),
    ).rejects.toThrow(/404/);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  }, 15_000);
});

describe('analysis stage reporting', () => {
  it('serialises concurrent stage writes into unique sequence numbers', async () => {
    const repository = await database.pool.query<{ id: string }>(
      "INSERT INTO repositories (owner, name, full_name, private, metadata) VALUES ('stage', 'race', 'stage/race', false, '{}'::jsonb) RETURNING id",
    );
    const analysis = await database.pool.query<{ id: string }>(
      "INSERT INTO analyses (repository_id, commit_sha, ref, scope, analyzer_version, status, stage, progress) VALUES ($1, 'abc', 'main', 'public', 1, 'running', 'analysis.started', 5) RETURNING id",
      [repository.rows[0]?.id],
    );
    const analysisId = analysis.rows[0]?.id;
    if (analysisId === undefined) throw new Error('failed to seed an analysis');

    await Promise.all([
      database.db.transaction((tx) =>
        reportStage(tx, { analysisId, stage: 'repository.parsing', progress: 30 }),
      ),
      database.db.transaction((tx) =>
        reportStage(tx, { analysisId, stage: 'graph.building', progress: 80 }),
      ),
    ]);

    const rows = await database.pool.query<{ seq: number }>(
      'SELECT seq FROM analysis_events WHERE analysis_id = $1 ORDER BY seq',
      [analysisId],
    );
    expect(rows.rows.map((row) => row.seq)).toEqual([1, 2]);
  }, 30_000);
});

describe('job lifecycle: enqueue recovery', () => {
  it('reports a failed enqueue as the accepted analysis status', async () => {
    const service = createAnalysisService({
      database,
      databaseUrl: TEST_DATABASE_URL,
      repositoryService,
      logger,
      hmacSecret: SECRET,
      workerMode: 'off',
      cleanupSchedule: false,
      queueName: `analysis_enqueue_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
    });
    await service.start();
    await service.stop();

    const response = await buildApp(service).handle(analyzeRequest());
    expect(response.status).toBe(202);
    const body = (await response.json()) as {
      data: { analysisId: string; status: string };
    };
    expect(body.data.status).toBe('failed');

    const row = await database.pool.query<{ status: string; error_code: string | null }>(
      'SELECT status, error_code FROM analyses WHERE id = $1',
      [body.data.analysisId],
    );
    expect(row.rows[0]).toMatchObject({
      status: 'failed',
      error_code: 'ANALYSIS_ENQUEUE_FAILED',
    });
  }, 30_000);

  it('discards a stale live job for the same key and completes the analyze', async () => {
    const staleJobId = await seedStaleAnalysisJob();

    const response = await app.handle(analyzeRequest());
    expect(response.status).toBe(202);
    const analysisId = await analysisIdFrom(response);

    const analysis = await waitForAnalysisCompletion(app, analysisId);
    expect(analysis.status).toBe('completed');
    await expectNoLiveJob(analysisId);

    const stale = await database.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM pgboss.job_common WHERE id = $1',
      [staleJobId],
    );
    expect(stale.rows[0]?.count).toBe(0);
  }, 60_000);
});
