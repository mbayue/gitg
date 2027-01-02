import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { ApiProblemError } from '@server/lib/http/problem';
import { createLogger } from '@server/lib/logger';
import { type AnalysisService, createAnalysisService } from '@server/modules/analyses';
import { createRepositoryService, type RepositoryService } from '@server/modules/repositories';
import {
  captureLogs,
  type LogCapture,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import { PgBoss } from 'pg-boss';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'private-integration-hmac-secret-at-least-32-chars';
const ENCRYPTION_KEY = 'private-integration-encryption-key-at-least-32-chars';
const OWNER_TOKEN = `ghp_owner_${crypto.randomUUID()}`;
const OTHER_TOKEN = `ghp_other_${crypto.randomUUID()}`;
const PRIVATE_TTL_MS = 60 * 60 * 1000;
const DECRYPT_PRODUCER_KEY = 'decrypt-producer-encryption-key-32-chars';
const DECRYPT_CONSUMER_KEY = 'decrypt-consumer-encryption-key-32-chars';
const FIXED_SCOPE_TOKEN = 'ghp_fixed_scope_token';
/** `HMAC-SHA256(SECRET, "ghp_fixed_scope_token")`; pins the bytes across implementations. */
const FIXED_SCOPE_HEX = '88e5c85c8c4b5fe6f215b73100284f22c0a3aff46da9ad801d0ffc893c534f70';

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
  TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
} as const;

let database: Database;

interface Visibility {
  private: boolean;
  readonly acceptedTokens: Set<string>;
}

interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly service: AnalysisService;
  readonly logs: LogCapture;
  readonly visibility: Visibility;
  close(): Promise<void>;
}

const harnesses: Harness[] = [];
const queues = new Set<string>();

/** The same 404 shape the service uses for a repository outside the caller's scope. */
function repositoryNotFoundProblem(): ApiProblemError {
  return new ApiProblemError(404, 'The repository was not found.', {
    type: 'https://gitg.xyz/problems/repository-not-found',
    title: 'Repository Not Found',
  });
}

/**
 * A repositories service backed by the offline `mock/gitg` fixture whose live
 * visibility is injected. It behaves like GitHub for privacy: a private
 * repository is only resolvable with an accepted token, and every other caller
 * gets the 404 REPO_NOT_FOUND problem. This is the seam the analyses module
 * consumes, so the isolation logic under test is real.
 */
function createVisibilityRepositoryService(
  base: RepositoryService,
  visibility: Visibility,
): RepositoryService {
  function requireAccess(given: string | undefined): void {
    const token = given?.trim();
    if (visibility.private && (token === undefined || !visibility.acceptedTokens.has(token))) {
      throw repositoryNotFoundProblem();
    }
  }
  return {
    getSnapshot: (query) => base.getSnapshot(query),
    async listRevisions(query) {
      requireAccess(query.token);
      return { ...(await base.listRevisions(query)), private: visibility.private };
    },
    async getPullRequest(query) {
      requireAccess(query.token);
      return { ...(await base.getPullRequest(query)), private: visibility.private };
    },
    async compareRevisions(query) {
      requireAccess(query.token);
      return { ...(await base.compareRevisions(query)), private: visibility.private };
    },
    getFile: (query) => base.getFile(query),
    async resolveRepository(query) {
      requireAccess(query.token);
      const resolution = await base.resolveRepository(query);
      return {
        ...resolution,
        repository: { ...resolution.repository, private: visibility.private },
      };
    },
  };
}

interface HarnessOptions {
  readonly now?: () => number;
  /** `null` boots the service without `TOKEN_ENCRYPTION_KEY`, as an inline dev deployment. */
  readonly encryptionKey?: string | null;
  /** `off` enqueues without consuming, so another harness can pick the job up. */
  readonly workerMode?: 'inline' | 'off';
  /** Shared by two harnesses to hand one job from a producer to a consumer. */
  readonly queueName?: string;
}

async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const env = parseEnv(TEST_ENV);
  const logs = captureLogs();
  const logger = createLogger({ level: env.LOG_LEVEL, destination: logs.destination });
  const visibility: Visibility = { private: true, acceptedTokens: new Set([OWNER_TOKEN]) };
  const base = createRepositoryService({ hmacSecret: SECRET, logger, enableMockScenarios: true });
  const repositoryService = createVisibilityRepositoryService(base, visibility);
  const encryptionKey =
    options.encryptionKey === null ? undefined : (options.encryptionKey ?? ENCRYPTION_KEY);

  const queueName = options.queueName ?? `analysis_private_${crypto.randomUUID()}`;
  const service = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService,
    logger,
    hmacSecret: SECRET,
    ...(encryptionKey !== undefined ? { tokenEncryptionKey: encryptionKey } : {}),
    workerMode: options.workerMode ?? 'inline',
    cleanupSchedule: false,
    jobTimeoutMs: 30_000,
    parseDeadlineMs: 20_000,
    queueName,
    queue: { retryLimit: 2, retryDelaySeconds: 0, retryDelayMaxSeconds: 0 },
    enableMockScenarios: true,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  queues.add(queueName);
  await service.start();

  const app = createApp({
    env,
    logger,
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    repositoryService,
    analysisService: service,
  });

  const harness: Harness = {
    app,
    service,
    logs,
    visibility,
    async close() {
      await service.stop();
    },
  };
  harnesses.push(harness);
  return harness;
}

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

function analyzeRequest(repo: string, token?: string): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== undefined) headers['x-github-token'] = token;
  return request(`/api/v1/repositories/mock/${repo}/analyze`, {
    method: 'POST',
    headers,
    body: '{}',
  });
}

function withToken(path: string, token?: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (token !== undefined) headers.set('x-github-token', token);
  return request(path, { ...init, headers });
}

async function analysisIdFrom(response: Response): Promise<string> {
  const body = (await response.json()) as { data: { analysisId?: string; id?: string } };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('response did not include an analysis id');
  return id;
}

async function completeAnalysis(
  target: { handle(request: Request): Promise<Response> },
  repo: string,
  token?: string,
): Promise<string> {
  const response = await target.handle(analyzeRequest(repo, token));
  const id = await analysisIdFrom(response);
  await waitForAnalysisCompletion(target, id, token !== undefined ? { token } : {});
  return id;
}

async function jobRowsFor(analysisId: string): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM pgboss.job WHERE data->>'analysisId' = $1",
    [analysisId],
  );
  return rows.rows[0]?.count ?? 0;
}

async function waitForNoJob(analysisId: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let count = await jobRowsFor(analysisId);
  while (count > 0 && Date.now() < deadline) {
    await Bun.sleep(25);
    count = await jobRowsFor(analysisId);
  }
  expect(count).toBe(0);
}

interface AnalysisStatusRow {
  readonly status: string;
  readonly errorCode: string | null;
}

async function waitForTerminalRow(
  analysisId: string,
  statuses: readonly string[],
  timeoutMs = 10_000,
): Promise<AnalysisStatusRow> {
  const deadline = Date.now() + timeoutMs;
  let last: AnalysisStatusRow | undefined;
  while (Date.now() < deadline) {
    const rows = await database.pool.query<AnalysisStatusRow>(
      'SELECT status, error_code AS "errorCode" FROM analyses WHERE id = $1',
      [analysisId],
    );
    last = rows.rows[0];
    if (last !== undefined && statuses.includes(last.status)) return last;
    await Bun.sleep(25);
  }
  throw new Error(`Analysis ${analysisId} did not reach ${statuses.join('/')} (${last?.status})`);
}

async function failedStageCount(analysisId: string): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM analysis_events WHERE analysis_id = $1 AND stage = 'analysis.failed'",
    [analysisId],
  );
  return rows.rows[0]?.count ?? 0;
}

/** Rows whose JSON text contains `needle`, across every table a token could reach. */
async function rowsContaining(needle: string): Promise<string[]> {
  const pattern = `%${needle}%`;
  const queries: Array<[string, string]> = [
    [
      'repositories',
      'SELECT row_to_json(t)::text AS row FROM repositories t WHERE row_to_json(t)::text LIKE $1',
    ],
    [
      'analyses',
      'SELECT row_to_json(t)::text AS row FROM analyses t WHERE row_to_json(t)::text LIKE $1',
    ],
    [
      'analysis_events',
      'SELECT row_to_json(t)::text AS row FROM analysis_events t WHERE row_to_json(t)::text LIKE $1',
    ],
    [
      'graph_snapshots',
      'SELECT row_to_json(t)::text AS row FROM graph_snapshots t WHERE row_to_json(t)::text LIKE $1',
    ],
    ['pgboss.job', 'SELECT data::text AS row FROM pgboss.job WHERE data::text LIKE $1'],
  ];
  const hits: string[] = [];
  for (const [table, sql] of queries) {
    const result = await database.pool.query<{ row: string }>(sql, [pattern]);
    for (const row of result.rows) hits.push(`${table}: ${row.row}`);
  }
  return hits;
}

function expectIsolationHeaders(response: Response, varyIncludes?: string): void {
  expect((response.headers.get('vary') ?? '').toLowerCase()).toContain('x-github-token');
  if (varyIncludes !== undefined) {
    expect((response.headers.get('vary') ?? '').toLowerCase()).toContain(varyIncludes);
  }
  expect(response.headers.get('cache-control') ?? '').toContain('private, no-store');
}

describe('private repositories', () => {
  beforeAll(async () => {
    await runMigrations(TEST_DATABASE_URL);
    database = createDatabase(TEST_DATABASE_URL, {
      logger: createLogger({ level: 'error', destination: captureLogs().destination }),
    });
  }, 60_000);

  afterAll(async () => {
    const boss = new PgBoss({ connectionString: TEST_DATABASE_URL, schema: 'pgboss' });
    boss.on('error', () => undefined);
    await boss.start();
    try {
      for (const queue of queues) {
        await boss.unschedule(`${queue}_cleanup`).catch(() => undefined);
        await boss.deleteQueue(`${queue}_cleanup`).catch(() => undefined);
        await boss.deleteQueue(queue).catch(() => undefined);
      }
    } finally {
      await boss.stop({ graceful: true }).catch(() => undefined);
    }
    await database.close();
  });

  afterEach(async () => {
    for (const harness of harnesses.splice(0)) await harness.close();
  });

  beforeEach(async () => {
    await database.pool.query(
      'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
    );
  });

  it('completes with the owner token and serves read, stream, and graph to that token only', async () => {
    const harness = await createHarness();
    const analysisId = await completeAnalysis(harness.app, 'gitg', OWNER_TOKEN);

    await waitForNoJob(analysisId);

    const row = await database.pool.query<{ expires_at: Date | null; completed_at: Date }>(
      'SELECT expires_at, completed_at FROM analyses WHERE id = $1',
      [analysisId],
    );
    const expiresAt = row.rows[0]?.expires_at;
    const completedAt = row.rows[0]?.completed_at;
    expect(expiresAt).not.toBeNull();
    if (expiresAt === null || expiresAt === undefined || completedAt === undefined) {
      throw new Error('missing timestamps');
    }
    expect(new Date(expiresAt).getTime() - new Date(completedAt).getTime()).toBe(PRIVATE_TTL_MS);

    const read = await harness.app.handle(withToken(`/api/v1/analyses/${analysisId}`, OWNER_TOKEN));
    expect(read.status).toBe(200);
    expectIsolationHeaders(read);

    const graphResponse = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg/graph', OWNER_TOKEN),
    );
    expect(graphResponse.status).toBe(200);
    expectIsolationHeaders(graphResponse, 'accept-encoding');
    const graph = (await graphResponse.json()) as { analysisId: string; sha: string };
    expect(graph.analysisId).toBe(analysisId);

    const events = await harness.app.handle(
      withToken(`/api/v1/analyses/${analysisId}/events`, OWNER_TOKEN),
    );
    expect(events.status).toBe(200);
    expectIsolationHeaders(events);
    const stream = await events.text();
    expect(stream).toContain('analysis.completed');

    const detail = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg', OWNER_TOKEN),
    );
    expect(detail.status).toBe(200);
    expectIsolationHeaders(detail);
    const detailBody = (await detail.json()) as { data: { latestAnalysis: { id: string } | null } };
    expect(detailBody.data.latestAnalysis?.id).toBe(analysisId);

    const link = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg?saved=latest', OWNER_TOKEN),
    );
    expect(link.status).toBe(200);
    expectIsolationHeaders(link);
    expect(await link.json()).toMatchObject({ data: { latestAnalysis: { id: analysisId } } });

    // Private analyses never appear in the public repository list.
    const list = await harness.app.handle(request('/api/v1/repositories'));
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { data: Array<{ owner: string; name: string }> };
    expect(listBody.data).toEqual([]);

    // The token is nowhere in storage, and neither the token nor ciphertext
    // ever reached a captured log line.
    expect(await rowsContaining(OWNER_TOKEN)).toEqual([]);
    const logText = JSON.stringify(harness.logs.entries());
    expect(logText).not.toContain(OWNER_TOKEN);
    expect(logText).not.toMatch(/v1\.[A-Za-z0-9_-]{16}\./);
  }, 60_000);

  it('answers 404 REPO_NOT_FOUND to a different token and to no token on all six endpoints', async () => {
    const harness = await createHarness();
    const analysisId = await completeAnalysis(harness.app, 'gitg', OWNER_TOKEN);

    for (const token of [OTHER_TOKEN, undefined] as const) {
      const responses = await Promise.all([
        harness.app.handle(analyzeRequest('gitg', token)),
        harness.app.handle(withToken(`/api/v1/analyses/${analysisId}`, token)),
        harness.app.handle(withToken(`/api/v1/analyses/${analysisId}/events`, token)),
        harness.app.handle(
          withToken(`/api/v1/analyses/${analysisId}/cancel`, token, { method: 'POST' }),
        ),
        harness.app.handle(withToken('/api/v1/repositories/mock/gitg/graph', token)),
        harness.app.handle(withToken('/api/v1/repositories/mock/gitg', token)),
        harness.app.handle(withToken('/api/v1/repositories/mock/gitg?saved=latest', token)),
      ]);

      for (const response of responses) {
        expect(response.status).toBe(404);
        expect(await problemTitle(response)).toBe('Repository Not Found');
        expect((response.headers.get('vary') ?? '').toLowerCase()).toContain('x-github-token');
        // A credentialed error is never stored by a shared cache.
        if (token !== undefined) expectIsolationHeaders(response);
      }
      expect(responses[2]?.headers.get('content-type')).toBe('application/problem+json');
    }
  }, 90_000);

  it('cancels a running private analysis and removes its job row', async () => {
    const harness = await createHarness();
    const analyze = await harness.app.handle(analyzeRequest('gitg-slow', OWNER_TOKEN));
    expect(analyze.status).toBe(202);
    const analysisId = await analysisIdFrom(analyze);

    const cancel = await harness.app.handle(
      withToken(`/api/v1/analyses/${analysisId}/cancel`, OWNER_TOKEN, { method: 'POST' }),
    );
    expect(cancel.status).toBe(202);
    expectIsolationHeaders(cancel);

    await waitForNoJob(analysisId);
    const row = await database.pool.query<{ status: string }>(
      'SELECT status FROM analyses WHERE id = $1',
      [analysisId],
    );
    expect(row.rows[0]?.status).toBe('cancelled');
  }, 60_000);

  it('stops serving a private analysis past expires_at', async () => {
    let clock = Date.now();
    const harness = await createHarness({ now: () => clock });
    const analysisId = await completeAnalysis(harness.app, 'gitg', OWNER_TOKEN);

    clock += PRIVATE_TTL_MS + 1;

    const read = await harness.app.handle(withToken(`/api/v1/analyses/${analysisId}`, OWNER_TOKEN));
    expect(read.status).toBe(404);

    const events = await harness.app.handle(
      withToken(`/api/v1/analyses/${analysisId}/events`, OWNER_TOKEN),
    );
    expect(events.status).toBe(404);

    const cancel = await harness.app.handle(
      withToken(`/api/v1/analyses/${analysisId}/cancel`, OWNER_TOKEN, { method: 'POST' }),
    );
    expect(cancel.status).toBe(404);

    const graph = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg/graph', OWNER_TOKEN),
    );
    expect(graph.status).toBe(404);

    const detail = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg', OWNER_TOKEN),
    );
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as { data: { latestAnalysis: unknown } };
    expect(body.data.latestAnalysis).toBeNull();

    const savedDetail = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg?saved=latest', OWNER_TOKEN),
    );
    expect(savedDetail.status).toBe(200);
    expectIsolationHeaders(savedDetail);
    const savedBody = (await savedDetail.json()) as { data: { latestAnalysis: unknown } };
    expect(savedBody.data.latestAnalysis).toBeNull();
  }, 60_000);

  it('never stores where the default branch of a private repository is', async () => {
    const harness = await createHarness();
    const remembered = async (): Promise<unknown[]> => {
      const { rows } = await database.pool.query<{ sha: string | null }>(
        "SELECT metadata->>'defaultSha' AS sha FROM repositories WHERE owner = 'mock' AND name = 'gitg'",
      );
      return rows.map(({ sha }) => sha);
    };
    await completeAnalysis(harness.app, 'gitg', OWNER_TOKEN);
    expect(await remembered()).toEqual([null]);
    const detail = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg', OWNER_TOKEN),
    );
    expect(detail.status).toBe(200);
    expect(await remembered()).toEqual([null]);
  }, 60_000);

  it('stops serving a public analysis once live metadata turns private', async () => {
    const harness = await createHarness();
    harness.visibility.private = false;
    const analysisId = await completeAnalysis(harness.app, 'gitg');

    // Served from the public scope while the repository is public.
    const before = await harness.app.handle(request('/api/v1/repositories/mock/gitg/graph'));
    expect(before.status).toBe(200);

    harness.visibility.private = true;
    harness.visibility.acceptedTokens.add(OWNER_TOKEN);

    // Anonymous saved lookups are blocked once GitHub visibility turns private.
    const anonSaved = await harness.app.handle(
      request('/api/v1/repositories/mock/gitg?saved=latest'),
    );
    expect(anonSaved.status).toBe(404);

    // The old public-scope analysis is not reachable even with a valid token.
    const graph = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg/graph', OWNER_TOKEN),
    );
    expect(graph.status).toBe(404);

    const detail = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg', OWNER_TOKEN),
    );
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as { data: { latestAnalysis: unknown } };
    expect(body.data.latestAnalysis).toBeNull();

    const ownerSaved = await harness.app.handle(
      withToken('/api/v1/repositories/mock/gitg?saved=latest', OWNER_TOKEN),
    );
    expect(ownerSaved.status).toBe(200);
    expectIsolationHeaders(ownerSaved);
    const savedBody = (await ownerSaved.json()) as { data: { latestAnalysis: unknown } };
    expect(savedBody.data.latestAnalysis).toBeNull();

    const anonById = await harness.app.handle(request(`/api/v1/analyses/${analysisId}`));
    expect(anonById.status).toBe(404);
  }, 60_000);

  it('leaves no job row after a permanent failure', async () => {
    const harness = await createHarness();
    const analyze = await harness.app.handle(analyzeRequest('gitg-missing', OWNER_TOKEN));
    expect(analyze.status).toBe(202);
    const analysisId = await analysisIdFrom(analyze);

    const deadline = Date.now() + 30_000;
    let status = 'queued';
    while (Date.now() < deadline && status !== 'failed') {
      const response = await harness.app.handle(
        withToken(`/api/v1/analyses/${analysisId}`, OWNER_TOKEN),
      );
      if (response.status === 200) {
        status = ((await response.json()) as { data: { status: string } }).data.status;
      }
      if (status !== 'failed') await Bun.sleep(25);
    }
    expect(status).toBe('failed');
    await waitForNoJob(analysisId);
  }, 60_000);

  it('fails an unreadable token at once with ANALYSIS_TOKEN_UNREADABLE and no retry', async () => {
    const queueName = `analysis_private_decrypt_${crypto.randomUUID()}`;
    const producer = await createHarness({
      workerMode: 'off',
      encryptionKey: DECRYPT_PRODUCER_KEY,
      queueName,
    });
    producer.visibility.acceptedTokens.add(FIXED_SCOPE_TOKEN);

    const analyze = await producer.app.handle(analyzeRequest('gitg', FIXED_SCOPE_TOKEN));
    expect(analyze.status).toBe(202);
    const analysisId = await analysisIdFrom(analyze);

    // A consumer with a different key cannot decrypt the job payload.
    const consumer = await createHarness({
      workerMode: 'inline',
      encryptionKey: DECRYPT_CONSUMER_KEY,
      queueName,
    });

    const failed = await waitForTerminalRow(analysisId, ['failed'], 15_000);
    expect(failed.errorCode).toBe('ANALYSIS_TOKEN_UNREADABLE');
    await waitForNoJob(analysisId);

    // One attempt only, with no transient retry recorded.
    expect(await failedStageCount(analysisId)).toBe(1);
    expect(
      consumer.logs
        .entries()
        .some(
          (entry) =>
            entry.msg === 'transient analysis failure; pg-boss will retry' &&
            entry.analysisId === analysisId,
        ),
    ).toBe(false);
  }, 60_000);

  it('stores the scope as the same HMAC-SHA256 hex as before', async () => {
    const harness = await createHarness();
    harness.visibility.acceptedTokens.add(FIXED_SCOPE_TOKEN);

    const analysisId = await completeAnalysis(harness.app, 'gitg', FIXED_SCOPE_TOKEN);

    const row = await database.pool.query<{ scope: string }>(
      'SELECT scope FROM analyses WHERE id = $1',
      [analysisId],
    );
    expect(row.rows[0]?.scope).toBe(FIXED_SCOPE_HEX);
  }, 60_000);

  it('rejects a new private analysis with a stable 503 and no row when the key is missing', async () => {
    const harness = await createHarness({ encryptionKey: null });

    const jobsBefore = await jobTotal();
    const response = await harness.app.handle(analyzeRequest('gitg', OWNER_TOKEN));
    expect(response.status).toBe(503);
    expectIsolationHeaders(response);

    const body = (await response.json()) as { type: string; title: string; status: number };
    expect(body.type).toBe('https://gitg.xyz/problems/private-analysis-unavailable');
    expect(body.title).toBe('Private Analysis Unavailable');
    expect(body.status).toBe(503);

    const counts = await database.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM analyses',
    );
    expect(counts.rows[0]?.count).toBe(0);
    expect(await jobTotal()).toBe(jobsBefore);

    // A public analysis needs no token and still works without the key.
    harness.visibility.private = false;
    const publicAnalyze = await harness.app.handle(analyzeRequest('gitg'));
    expect(publicAnalyze.status).toBe(202);
    const analysisId = await analysisIdFrom(publicAnalyze);
    const completed = await waitForAnalysisCompletion(harness.app, analysisId);
    expect(completed.status).toBe('completed');
  }, 60_000);

  it('still joins an existing private analysis when the key is missing', async () => {
    const keyed = await createHarness();
    const analysisId = await completeAnalysis(keyed.app, 'gitg', OWNER_TOKEN);

    const keyless = await createHarness({ encryptionKey: null });
    const response = await keyless.app.handle(analyzeRequest('gitg', OWNER_TOKEN));
    expect(response.status).toBe(200);
    expect(await analysisIdFrom(response)).toBe(analysisId);

    const counts = await database.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM analyses',
    );
    expect(counts.rows[0]?.count).toBe(1);
  }, 60_000);

  it('excludes private completed analyses from public SEO and sitemap queries while exposing public ones', async () => {
    const harness = await createHarness();
    await completeAnalysis(harness.app, 'gitg', OWNER_TOKEN);

    expect(await harness.service.getPublicRepositorySeo('mock', 'gitg')).toBeNull();
    expect(await harness.service.listPublicRepositoriesForSitemap()).toEqual([]);

    harness.visibility.private = false;
    await completeAnalysis(harness.app, 'gitg');

    const seo = await harness.service.getPublicRepositorySeo('mock', 'gitg');
    expect(seo).not.toBeNull();
    expect(seo?.owner).toBe('mock');
    expect(seo?.repo).toBe('gitg');

    const sitemap = await harness.service.listPublicRepositoriesForSitemap();
    expect(sitemap.map((entry) => `${entry.owner}/${entry.repo}`)).toContain('mock/gitg');
  }, 60_000);
});

async function jobTotal(): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM pgboss.job',
  );
  return rows.rows[0]?.count ?? 0;
}

async function problemTitle(response: Response): Promise<string> {
  const body = (await response.json()) as { title?: string };
  return body.title ?? '';
}
