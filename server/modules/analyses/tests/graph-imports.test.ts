import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import { type AnalysisService, createAnalysisService } from '@server/modules/analyses';
import { createRepositoryService } from '@server/modules/repositories';
import {
  captureLogs,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import { MultiDirectedGraph } from 'graphology';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'graph-imports-integration-hmac-secret-32-chars';
/** One queue per test file, so another process on the shared database never consumes these jobs. */
const QUEUE_NAME = `analysis_imports_${randomUUID()}`;

const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'error',
  RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000',
  WORKER_MODE: 'inline',
  TOKEN_HMAC_SECRET: SECRET,
} as const;

let database: Database;
let analysisService: AnalysisService;
let app: ReturnType<typeof createApp>;
let logger: Logger;

function analyzeRequest(): Request {
  return new Request('http://localhost/api/v1/repositories/mock/gitg/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
}

async function analysisIdFrom(response: Response): Promise<string> {
  const body = (await response.json()) as { data: { analysisId?: string; id?: string } };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('response did not include an analysis id');
  return id;
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);

  const env = parseEnv(TEST_ENV);
  const logs = captureLogs();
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
    cleanupSchedule: false,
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
  const boss = new PgBoss({ connectionString: TEST_DATABASE_URL, schema: 'pgboss' });
  boss.on('error', () => undefined);
  await boss.start();
  try {
    await boss.unschedule(`${QUEUE_NAME}_cleanup`).catch(() => undefined);
    await boss.deleteQueue(`${QUEUE_NAME}_cleanup`).catch(() => undefined);
    await boss.deleteQueue(QUEUE_NAME).catch(() => undefined);
  } finally {
    await boss.stop({ graceful: true }).catch(() => undefined);
  }
  await database.close();
});

beforeEach(async () => {
  await database.pool.query(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );
});

describe('graph edges through the API', () => {
  it('returns a mock/gitg analysis graph that carries imports edges', async () => {
    const analyze = await app.handle(analyzeRequest());
    const analysisId = await analysisIdFrom(analyze);
    await waitForAnalysisCompletion(app, analysisId);

    const response = await app.handle(
      new Request('http://localhost/api/v1/repositories/mock/gitg/graph', {
        headers: { 'accept-encoding': 'gzip' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-encoding')).toBe('gzip');

    const bytes = new Uint8Array(await response.arrayBuffer());
    const body = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(bytes))) as {
      analysisId: string;
      graph: unknown;
    };
    expect(body.analysisId).toBe(analysisId);

    const graph = MultiDirectedGraph.from(body.graph as never);
    expect(graph.hasNode('repo:mock/gitg')).toBe(true);

    const imports: string[] = [];
    graph.forEachEdge((edge, attributes) => {
      if ((attributes as { type: string }).type === 'imports') imports.push(edge);
    });
    expect(imports.length).toBeGreaterThan(0);

    expect(graph.hasEdge('imports:file:src/App.tsx\u0000file:src/components/Button.tsx')).toBe(
      true,
    );
    expect(graph.hasEdge('imports:file:src/App.tsx\u0000file:src/lib/api.ts')).toBe(true);

    const appNode = graph.getNodeAttributes('file:src/App.tsx');
    expect(appNode.importsOut).toBe(2);
    expect(appNode.externalImports).toBe(0);
  }, 60_000);
});
