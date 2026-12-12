import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { ApiProblemError } from '@server/lib/http/problem';
import { createLogger } from '@server/lib/logger';
import { createAnalysisService } from '@server/modules/analyses';
import { createRepositoryService, type RepositoryService } from '@server/modules/repositories';
import {
  captureLogs,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import { PgBoss } from 'pg-boss';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'world-integration-hmac-secret-at-least-32-chars';
const ENCRYPTION_KEY = 'world-integration-encryption-key-at-least-32-chars';
const OWNER_TOKEN = `ghp_world_owner_${crypto.randomUUID()}`;
const OTHER_TOKEN = `ghp_world_other_${crypto.randomUUID()}`;

const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'warn',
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
  readonly visibility: Visibility;
  close(): Promise<void>;
}

const harnesses: Harness[] = [];
const queues = new Set<string>();

function repositoryNotFoundProblem(): ApiProblemError {
  return new ApiProblemError(404, 'The repository was not found.', {
    type: 'https://gitg.xyz/problems/repository-not-found',
    title: 'Repository Not Found',
  });
}

function withVisibility(base: RepositoryService, visibility: Visibility): RepositoryService {
  return {
    getSnapshot: (query) => base.getSnapshot(query),
    getFile: (query) => base.getFile(query),
    async resolveRepository(query) {
      const token = query.token?.trim();
      if (visibility.private && (token === undefined || !visibility.acceptedTokens.has(token))) {
        throw repositoryNotFoundProblem();
      }
      const resolution = await base.resolveRepository(query);
      return {
        ...resolution,
        repository: { ...resolution.repository, private: visibility.private },
      };
    },
  };
}

async function createHarness(): Promise<Harness> {
  const env = parseEnv(TEST_ENV);
  const logger = createLogger({ level: env.LOG_LEVEL, destination: captureLogs().destination });
  const visibility: Visibility = { private: false, acceptedTokens: new Set([OWNER_TOKEN]) };
  const base = createRepositoryService({ hmacSecret: SECRET, logger, enableMockScenarios: true });
  const repositoryService = withVisibility(base, visibility);

  const queueName = `analysis_world_${crypto.randomUUID()}`;
  const service = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService,
    logger,
    hmacSecret: SECRET,
    tokenEncryptionKey: ENCRYPTION_KEY,
    workerMode: 'inline',
    cleanupSchedule: false,
    jobTimeoutMs: 30_000,
    parseDeadlineMs: 20_000,
    queueName,
    queue: { retryLimit: 1, retryDelaySeconds: 0, retryDelayMaxSeconds: 0 },
    enableMockScenarios: true,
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

function withToken(path: string, token?: string): Request {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['x-github-token'] = token;
  return request(path, { headers });
}

async function analysisIdFrom(response: Response): Promise<string> {
  const body = (await response.json()) as { data: { analysisId?: string; id?: string } };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('response did not include an analysis id');
  return id;
}

async function completeAnalysis(
  target: { handle(request: Request): Promise<Response> },
  token?: string,
): Promise<string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== undefined) headers['x-github-token'] = token;
  const response = await target.handle(
    request('/api/v1/repositories/mock/gitg/analyze', { method: 'POST', headers, body: '{}' }),
  );
  const id = await analysisIdFrom(response);
  await waitForAnalysisCompletion(target, id, token !== undefined ? { token } : {});
  return id;
}

interface WorldBody {
  readonly data: {
    readonly level: string;
    readonly islands: ReadonlyArray<{
      readonly key: string;
      readonly label: string;
      readonly kind: string;
      readonly path: string;
      readonly files: number;
      readonly subfolders: ReadonlyArray<{ path: string }>;
    }>;
    readonly bridges: ReadonlyArray<{ from: string; to: string; weight: number }>;
    readonly diagnosticsByIsland: ReadonlyArray<{ island: string; count: number }>;
    readonly truncated: boolean;
  };
  readonly meta: { readonly requestId: string };
}

describe('GET /analyses/:id/world', () => {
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

  it('answers a completed public analysis in a few kilobytes through app.handle', async () => {
    const harness = await createHarness();
    const analysisId = await completeAnalysis(harness.app);

    const response = await harness.app.handle(request(`/api/v1/analyses/${analysisId}/world`));

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text.length).toBeLessThan(8 * 1024);
    const body = JSON.parse(text) as WorldBody;
    expect(body.data.level).toBe('folders');
    expect(body.data.islands.length).toBeGreaterThan(0);
    // One root Package and no workspace members: the World reads the folders.
    expect(body.data.islands.map((island) => island.kind)).toContain('root');
    expect(
      body.data.islands
        .filter((island) => island.kind === 'folder')
        .map((island) => island.label)
        .sort(),
    ).toEqual(['.github', 'assets', 'cmd', 'internal', 'services', 'src']);
    expect(body.data.islands.every((island) => island.files > 0)).toBe(true);
    expect(body.data.bridges).toEqual([]);
    expect(body.meta.requestId).toBe(response.headers.get('x-request-id') ?? '');
  });

  it('documents the route and its response schema in /openapi/json', async () => {
    const harness = await createHarness();
    const response = await harness.app.handle(request('/openapi/json'));

    expect(response.status).toBe(200);
    const spec = (await response.json()) as {
      paths: Record<string, { get?: { responses?: Record<string, unknown> } }>;
    };
    const path = spec.paths['/api/v1/analyses/{id}/world'];
    expect(path?.get).toBeDefined();
    const schema = JSON.stringify(path?.get?.responses?.['200']);
    expect(schema).toContain('islands');
    expect(schema).toContain('bridges');
  });

  it('answers an unknown analysis with the same neutral 404 as GET /analyses/:id', async () => {
    const harness = await createHarness();
    const unknown = crypto.randomUUID();

    const world = await harness.app.handle(request(`/api/v1/analyses/${unknown}/world`));
    const analysis = await harness.app.handle(request(`/api/v1/analyses/${unknown}`));

    expect(world.status).toBe(404);
    expect(analysis.status).toBe(404);
    const worldProblem = (await world.json()) as Record<string, unknown>;
    const analysisProblem = (await analysis.json()) as Record<string, unknown>;
    for (const key of ['type', 'title', 'status', 'detail']) {
      expect(worldProblem[key]).toEqual(analysisProblem[key]);
    }
    expect(world.headers.get('content-type')).toContain('application/problem+json');
  });

  it('reads the graph by analysis id, so it still answers after the branch head moved', async () => {
    const harness = await createHarness();
    const analysisId = await completeAnalysis(harness.app);
    await database.pool.query('UPDATE analyses SET commit_sha = $1 WHERE id = $2', [
      'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      analysisId,
    ]);

    const byHead = await harness.app.handle(request('/api/v1/repositories/mock/gitg/graph'));
    const world = await harness.app.handle(request(`/api/v1/analyses/${analysisId}/world`));

    expect(byHead.status).toBe(404);
    expect(world.status).toBe(200);
  });

  it('hides a private analysis from every caller but the token that produced it', async () => {
    const harness = await createHarness();
    harness.visibility.private = true;
    const analysisId = await completeAnalysis(harness.app, OWNER_TOKEN);

    const anonymous = await harness.app.handle(request(`/api/v1/analyses/${analysisId}/world`));
    const other = await harness.app.handle(
      withToken(`/api/v1/analyses/${analysisId}/world`, OTHER_TOKEN),
    );
    const owner = await harness.app.handle(
      withToken(`/api/v1/analyses/${analysisId}/world`, OWNER_TOKEN),
    );

    for (const denied of [anonymous, other]) {
      expect(denied.status).toBe(404);
      const problem = (await denied.json()) as { type: string };
      expect(problem.type).toBe('https://gitg.xyz/problems/repository-not-found');
      expect(denied.headers.get('vary')?.toLowerCase()).toContain('x-github-token');
    }
    expect(owner.status).toBe(200);
    expect(owner.headers.get('cache-control')).toBe('private, no-store');
    expect(owner.headers.get('vary')?.toLowerCase()).toContain('x-github-token');
  });

  it('rejects a non-UUID analysis id with a 400 problem', async () => {
    const harness = await createHarness();
    const response = await harness.app.handle(request('/api/v1/analyses/not-a-uuid/world'));

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
  });
});
