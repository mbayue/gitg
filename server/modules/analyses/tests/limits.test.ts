import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import { MemoryRateLimitStore, type RateLimitStore } from '@server/middleware/rate-limit';
import { type AnalysisService, createAnalysisService } from '@server/modules/analyses';
import type { RepositoryService } from '@server/modules/repositories';
import { captureLogs, resolveTestDatabaseUrl } from '@server/test-helpers';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'limits-integration-hmac-secret-at-least-32-chars';

/** Unique per process run, so leftover pgboss rows and analyses never collide. */
const RUN_ID = crypto.randomUUID().slice(0, 8);
/** One queue per test file, so another process on the shared database never consumes these jobs. */
const QUEUE_NAME = `analysis_limits_${RUN_ID}`;

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'error',
  RATE_LIMIT_MAX: '10000',
  RATE_LIMIT_WINDOW_MS: '60000',
  ANALYZE_RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000',
  WORKER_MODE: 'off',
  TOKEN_HMAC_SECRET: SECRET,
  TOKEN_ENCRYPTION_KEY: 'limits-integration-encryption-key-at-least-32-chars',
} as const;

let database: Database;

function fakeSha(owner: string, repo: string, ref: string): string {
  return createHash('sha256').update(`${owner}/${repo}@${ref}`).digest('hex').slice(0, 40);
}

/** A repository service that resolves every ref to a distinct commit SHA. */
function createFakeRepositoryService(): RepositoryService {
  return {
    async resolveRepository({ owner, repo, ref }) {
      const target = (ref ?? 'main').trim() || 'main';
      return {
        repository: {
          owner,
          repo,
          fullName: `${owner}/${repo}`,
          url: `https://github.com/${owner}/${repo}`,
          description: null,
          defaultBranch: 'main',
          private: false,
          stars: 0,
          forks: 0,
          language: null,
          topics: [],
          license: null,
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
        },
        revision: { ref: target, sha: fakeSha(owner, repo, target) },
        empty: false,
      };
    },
    getSnapshot() {
      throw new Error('snapshots are not used by limits tests');
    },
    listRevisions() {
      throw new Error('revisions are not used by limits tests');
    },
    getPullRequest() {
      throw new Error('pull requests are not used by limits tests');
    },
    compareRevisions() {
      throw new Error('changes are not used by limits tests');
    },
    getFile() {
      throw new Error('files are not used by limits tests');
    },
  };
}

interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly service: AnalysisService;
  close(): Promise<void>;
}

interface HarnessOptions {
  readonly env?: Record<string, string>;
  readonly queueSizeLimit?: number;
  readonly maxEventStreamsPerIp?: number;
  readonly maxEventStreamsPerProcess?: number;
  readonly trustProxy?: boolean;
  readonly rateLimitStore?: RateLimitStore;
}

async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const env = parseEnv({ ...BASE_ENV, ...(options.env ?? {}) });
  const logger = createLogger({ level: env.LOG_LEVEL, destination: captureLogs().destination });
  const repositoryService = createFakeRepositoryService();
  const service = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService,
    logger,
    hmacSecret: SECRET,
    workerMode: 'off',
    queueName: QUEUE_NAME,
    ...(options.queueSizeLimit !== undefined ? { queueSizeLimit: options.queueSizeLimit } : {}),
    ...(options.maxEventStreamsPerIp !== undefined
      ? { maxEventStreamsPerIp: options.maxEventStreamsPerIp }
      : {}),
    ...(options.maxEventStreamsPerProcess !== undefined
      ? { maxEventStreamsPerProcess: options.maxEventStreamsPerProcess }
      : {}),
  });
  await service.start();

  const app = createApp({
    env,
    logger,
    trustProxy: options.trustProxy,
    ...(options.rateLimitStore !== undefined ? { rateLimitStore: options.rateLimitStore } : {}),
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    repositoryService,
    analysisService: service,
  });

  return {
    app,
    service,
    close: async () => {
      await service.stop();
    },
  };
}

function analyzeRequest(ref: string, ip?: string): Request {
  return analyzeRequestFor('mock', 'gitg', ref, ip);
}

function analyzeRequestFor(owner: string, repo: string, ref: string, ip?: string): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (ip !== undefined) headers['x-forwarded-for'] = ip;
  return new Request(`http://localhost/api/v1/repositories/${owner}/${repo}/analyze`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ref }),
  });
}

function eventsRequest(
  analysisId: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Request {
  return new Request(`http://localhost/api/v1/analyses/${analysisId}/events`, {
    headers,
    ...(signal !== undefined ? { signal } : {}),
  });
}

async function analysisIdFrom(response: Response): Promise<string> {
  const body = (await response.json()) as { data: { analysisId?: string; id?: string } };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('response did not include an analysis id');
  return id;
}

async function countAnalyses(): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM analyses',
  );
  return rows.rows[0]?.count ?? 0;
}

/** Total stored jobs for one queue, so a rejected request cannot add a hidden job. */
async function queueJobTotal(queueName: string): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM pgboss.job WHERE name = $1',
    [queueName],
  );
  return rows.rows[0]?.count ?? 0;
}

async function acceptedStream(
  app: ReturnType<typeof createApp>,
  analysisId: string,
  ip: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const controller = new AbortController();
    const response = await app.handle(
      eventsRequest(analysisId, { 'x-forwarded-for': ip }, controller.signal),
    );
    controller.abort();
    await response.body?.cancel().catch(() => undefined);

    if (response.status === 200) return;
    expect(response.status).toBe(429);
    if (Date.now() >= deadline) throw new Error('the stream slot was not freed in time');
    await Bun.sleep(25);
  }
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);
  database = createDatabase(TEST_DATABASE_URL, {
    logger: createLogger({ level: 'silent', destination: captureLogs().destination }),
  });
}, 60_000);

afterAll(async () => {
  await database.close();
});

beforeEach(async () => {
  await database.pool.query(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );
});

describe('analyze quota', () => {
  it('returns 429 with Retry-After on the eleventh analyze from one IP while another IP gets through', async () => {
    const harness = await createHarness({
      env: { ANALYZE_RATE_LIMIT_MAX: '10', ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000' },
      trustProxy: true,
      queueSizeLimit: 100,
    });
    try {
      const ip = '198.51.100.7';
      for (let index = 0; index < 10; index += 1) {
        const response = await harness.app.handle(analyzeRequest(`${RUN_ID}-q${index}`, ip));
        expect(response.status).toBe(202);
      }

      const eleventh = await harness.app.handle(analyzeRequest(`${RUN_ID}-q10`, ip));
      expect(eleventh.status).toBe(429);
      expect(eleventh.headers.get('content-type')).toBe('application/problem+json');
      expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThan(0);
      const problem = (await eleventh.json()) as { type: string; status: number };
      expect(problem.status).toBe(429);
      expect(problem.type).toContain('analyze');

      const otherIp = await harness.app.handle(analyzeRequest(`${RUN_ID}-other`, '203.0.113.9'));
      expect(otherIp.status).toBe(202);
    } finally {
      await harness.close();
    }
  }, 60_000);

  it('keeps analyze quota keys out of the global limiter’s bounded store', async () => {
    const harness = await createHarness({
      rateLimitStore: new MemoryRateLimitStore({ maxBuckets: 2 }),
      trustProxy: true,
      queueSizeLimit: 100,
    });
    try {
      const first = await harness.app.handle(analyzeRequest(`${RUN_ID}-iso-a`, '198.51.100.60'));
      const second = await harness.app.handle(analyzeRequest(`${RUN_ID}-iso-b`, '198.51.100.61'));

      // Sharing one two-bucket store would let the first request's short global
      // key plus its hour-long analyze key fill the store and 429 the second.
      expect(first.status).toBe(202);
      expect(second.status).toBe(202);
    } finally {
      await harness.close();
    }
  }, 60_000);

  it('does not consume quota when joining an in-flight analysis and always allows the join', async () => {
    const harness = await createHarness({
      env: { ANALYZE_RATE_LIMIT_MAX: '2', ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000' },
      trustProxy: true,
      queueSizeLimit: 100,
    });
    try {
      const ip = '198.51.100.20';
      const first = await harness.app.handle(analyzeRequest(`${RUN_ID}-ja`, ip));
      expect(first.status).toBe(202);
      const firstId = await analysisIdFrom(first);

      const join = await harness.app.handle(analyzeRequest(`${RUN_ID}-ja`, ip));
      expect(join.status).toBe(202);
      expect(await analysisIdFrom(join)).toBe(firstId);

      // A second distinct analysis still fits, proving the join consumed nothing.
      const second = await harness.app.handle(analyzeRequest(`${RUN_ID}-jb`, ip));
      expect(second.status).toBe(202);

      // The quota is now exhausted, but joining an in-flight analysis is allowed.
      const joinAtCap = await harness.app.handle(analyzeRequest(`${RUN_ID}-ja`, ip));
      expect(joinAtCap.status).toBe(202);
      expect(await analysisIdFrom(joinAtCap)).toBe(firstId);

      // A third distinct analysis is over quota and creates nothing.
      const third = await harness.app.handle(analyzeRequest(`${RUN_ID}-jc`, ip));
      expect(third.status).toBe(429);
      expect(await countAnalyses()).toBe(2);
    } finally {
      await harness.close();
    }
  }, 60_000);

  it('counts a cache hit against the quota', async () => {
    const repository = await database.pool.query<{ id: string }>(
      "INSERT INTO repositories (owner, name, full_name, private, metadata) VALUES ('mock', 'gitg', 'mock/gitg', false, '{}'::jsonb) RETURNING id",
    );
    await database.pool.query(
      "INSERT INTO analyses (repository_id, commit_sha, ref, scope, analyzer_version, status, stage, progress) VALUES ($1, $2, 'main', 'public', 1, 'completed', 'analysis.completed', 100)",
      [repository.rows[0]?.id, fakeSha('mock', 'gitg', 'main')],
    );

    const harness = await createHarness({
      env: { ANALYZE_RATE_LIMIT_MAX: '1', ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000' },
      trustProxy: true,
      queueSizeLimit: 100,
    });
    try {
      const hit = await harness.app.handle(analyzeRequest('main', '198.51.100.30'));
      expect(hit.status).toBe(200);

      const over = await harness.app.handle(analyzeRequest('main', '198.51.100.30'));
      expect(over.status).toBe(429);
    } finally {
      await harness.close();
    }
  }, 60_000);
});

describe('analysis queue cap', () => {
  it('returns 503 with Retry-After at the cap and creates no row or job', async () => {
    const harness = await createHarness({ queueSizeLimit: 2, trustProxy: true });
    try {
      const ip = '198.51.100.40';
      const jobsBefore = await queueJobTotal(QUEUE_NAME);
      const first = await harness.app.handle(analyzeRequest(`${RUN_ID}-ca`, ip));
      const second = await harness.app.handle(analyzeRequest(`${RUN_ID}-cb`, ip));
      expect(first.status).toBe(202);
      expect(second.status).toBe(202);

      const third = await harness.app.handle(analyzeRequest(`${RUN_ID}-cc`, ip));
      expect(third.status).toBe(503);
      expect(third.headers.get('content-type')).toBe('application/problem+json');
      expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
      const problem = (await third.json()) as { type: string; status: number };
      expect(problem.status).toBe(503);
      expect(problem.type).toContain('queue');

      expect(await countAnalyses()).toBe(2);
      const firstId = await analysisIdFrom(first);

      // Joining an in-flight analysis is always allowed, even at the cap.
      const join = await harness.app.handle(analyzeRequest(`${RUN_ID}-ca`, ip));
      expect(join.status).toBe(202);
      expect(await analysisIdFrom(join)).toBe(firstId);
      expect(await countAnalyses()).toBe(2);

      // Exactly the two accepted analyses added a job; the 503 and the join
      // added none.
      expect(await queueJobTotal(QUEUE_NAME)).toBe(jobsBefore + 2);
    } finally {
      await harness.close();
    }
  }, 60_000);

  it('never lets concurrent analyze requests push the queue past the cap', async () => {
    const harness = await createHarness({ queueSizeLimit: 2, trustProxy: true });
    try {
      const ip = '198.51.100.50';
      // Distinct repositories avoid the shared-repository row lock, so only the
      // creation advisory lock can keep the queued count at or under the cap.
      const responses = await Promise.all(
        [0, 1, 2, 3, 4].map((index) =>
          harness.app.handle(
            analyzeRequestFor(`owner${index}`, `repo${index}`, `${RUN_ID}-p${index}`, ip),
          ),
        ),
      );
      const statuses = responses.map((response) => response.status);
      expect(statuses.filter((status) => status === 202)).toHaveLength(2);
      expect(statuses.filter((status) => status === 503)).toHaveLength(3);
      expect(await countAnalyses()).toBe(2);
    } finally {
      await harness.close();
    }
  }, 60_000);
});

describe('event stream cap', () => {
  it('rejects a second stream from one IP and accepts one after the first closes', async () => {
    const harness = await createHarness({
      maxEventStreamsPerIp: 1,
      maxEventStreamsPerProcess: 100,
      trustProxy: true,
    });
    try {
      const analyze = await harness.app.handle(analyzeRequest(`${RUN_ID}-stream`, '198.51.100.60'));
      const analysisId = await analysisIdFrom(analyze);

      const firstController = new AbortController();
      const first = await harness.app.handle(
        eventsRequest(analysisId, { 'x-forwarded-for': '198.51.100.61' }, firstController.signal),
      );
      expect(first.status).toBe(200);
      expect(first.headers.get('content-type')).toBe('text/event-stream');

      // A different IP is unaffected by the first IP's limit.
      const otherController = new AbortController();
      const other = await harness.app.handle(
        eventsRequest(analysisId, { 'x-forwarded-for': '198.51.100.62' }, otherController.signal),
      );
      expect(other.status).toBe(200);

      const second = await harness.app.handle(
        eventsRequest(analysisId, { 'x-forwarded-for': '198.51.100.61' }),
      );
      expect(second.status).toBe(429);
      expect(second.headers.get('content-type')).toBe('application/problem+json');
      expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0);
      const problem = (await second.json()) as { type: string; status: number };
      expect(problem.status).toBe(429);
      expect(problem.type).toContain('stream');

      otherController.abort();
      await other.body?.cancel().catch(() => undefined);
      firstController.abort();
      await first.body?.cancel().catch(() => undefined);

      await acceptedStream(harness.app, analysisId, '198.51.100.61');
    } finally {
      await harness.close();
    }
  }, 60_000);

  it('bounds open streams per process across different IPs', async () => {
    const harness = await createHarness({
      maxEventStreamsPerIp: 100,
      maxEventStreamsPerProcess: 1,
      trustProxy: true,
    });
    try {
      const analyze = await harness.app.handle(
        analyzeRequest(`${RUN_ID}-process`, '198.51.100.70'),
      );
      const analysisId = await analysisIdFrom(analyze);

      const firstController = new AbortController();
      const first = await harness.app.handle(
        eventsRequest(analysisId, { 'x-forwarded-for': '198.51.100.71' }, firstController.signal),
      );
      expect(first.status).toBe(200);

      const second = await harness.app.handle(
        eventsRequest(analysisId, { 'x-forwarded-for': '198.51.100.72' }),
      );
      expect(second.status).toBe(429);

      firstController.abort();
      await first.body?.cancel().catch(() => undefined);
    } finally {
      await harness.close();
    }
  }, 60_000);
});

describe('OpenAPI', () => {
  it('documents the analyze quota, queue cap and stream cap problems', async () => {
    const harness = await createHarness({ trustProxy: true });
    try {
      const response = await harness.app.handle(new Request('http://localhost/openapi/json'));
      const spec = (await response.json()) as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
      };

      const analyze = spec.paths['/api/v1/repositories/{owner}/{repo}/analyze']?.post;
      expect(analyze?.responses).toHaveProperty('429');
      expect(analyze?.responses).toHaveProperty('503');

      const events = spec.paths['/api/v1/analyses/{id}/events']?.get;
      expect(events?.responses).toHaveProperty('429');
    } finally {
      await harness.close();
    }
  }, 60_000);
});
