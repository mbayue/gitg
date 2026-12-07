import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import {
  type AnalysisService,
  createAnalysisService,
  decryptToken,
  encryptToken,
  loadProductionParserInput,
} from '@server/modules/analyses';
import { createRepositoryService } from '@server/modules/repositories';
import {
  captureLogs,
  type LogCapture,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import { MultiDirectedGraph } from 'graphology';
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

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

function analyzeRequest(ref?: string, headers: Record<string, string> = {}): Request {
  return request('/api/v1/repositories/mock/gitg/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(ref === undefined ? {} : { ref }),
  });
}

async function analysisIdFrom(response: Response): Promise<string> {
  const body = (await response.json()) as {
    data: { analysisId?: string; id?: string };
  };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('response did not include an analysis id');
  return id;
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);

  const env = parseEnv(TEST_ENV);
  logs = captureLogs();
  logger = createLogger({ level: env.LOG_LEVEL, destination: logs.destination });
  database = createDatabase(TEST_DATABASE_URL, { logger });
  const repositoryService = createRepositoryService({ hmacSecret: SECRET, logger });

  analysisService = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService,
    logger,
    hmacSecret: SECRET,
    workerMode: 'inline',
    jobTimeoutMs: 60_000,
    parseDeadlineMs: 45_000,
    queueName: QUEUE_NAME,
  });
  await analysisService.start();

  app = createApp({
    env,
    logger,
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    repositoryService,
    analysisService,
  });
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
    const body = (await response.json()) as { type: string; title: string };
    expect(body.type).toContain('analysis-not-found');
    expect(body.title).toBe('Analysis Not Found');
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

  it('returns 304 with no body when If-None-Match matches the ETag', async () => {
    await completedAnalysis();

    const first = await app.handle(
      request('/api/v1/repositories/mock/gitg/graph', {
        headers: { 'accept-encoding': 'gzip' },
      }),
    );
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();

    const second = await app.handle(
      request('/api/v1/repositories/mock/gitg/graph', {
        headers: { 'accept-encoding': 'gzip', 'if-none-match': etag ?? '' },
      }),
    );
    expect(second.status).toBe(304);
    expect(second.headers.get('etag')).toBe(etag);
    expect((await second.arrayBuffer()).byteLength).toBe(0);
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
    expect(analysisOperation?.responses).toHaveProperty('404');

    for (const operation of [analyzeOperation, graphOperation, analysisOperation]) {
      const notFound = operation?.responses['404'] as
        | { content?: Record<string, unknown> }
        | undefined;
      expect(notFound?.content?.['application/problem+json']).toBeDefined();
    }
  }, 60_000);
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
  it('round-trips a token and rejects a tampered ciphertext', () => {
    const key = 'k'.repeat(32);
    const encrypted = encryptToken(key, 'ghp_private_token_value');

    expect(encrypted).not.toContain('ghp_private_token_value');
    expect(decryptToken(key, encrypted)).toBe('ghp_private_token_value');

    const parts = encrypted.split('.');
    const ciphertext = parts[3] ?? '';
    const tamperedCiphertext = `${ciphertext[0] === 'A' ? 'B' : 'A'}${ciphertext.slice(1)}`;
    const tampered = [parts[0], parts[1], parts[2], tamperedCiphertext].join('.');
    expect(() => decryptToken(key, tampered)).toThrow();
  });
});
