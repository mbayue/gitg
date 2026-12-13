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
const SECRET = 'graph-caps-integration-hmac-secret-32-chars';
const QUEUE_NAME = `analysis_caps_${randomUUID()}`;

const GRAPH_MAX_NODES = 6;

const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'error',
  RATE_LIMIT_MAX: '10000',
  WORKER_MODE: 'inline',
  TOKEN_HMAC_SECRET: SECRET,
} as const;

interface GraphBody {
  analysisId: string;
  sha: string;
  truncated: boolean;
  graph: {
    attributes: Record<string, unknown>;
    nodes: Array<{ key: string }>;
    edges: Array<{ key: string }>;
  };
}

let database: Database;
let analysisService: AnalysisService;
let app: ReturnType<typeof createApp>;

function analyzeRequest(): Request {
  return new Request('http://localhost/api/v1/repositories/mock/gitg/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
}

function graphRequest(): Request {
  return new Request('http://localhost/api/v1/repositories/mock/gitg/graph', {
    headers: { 'accept-encoding': 'gzip' },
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
  const logger: Logger = createLogger({ level: env.LOG_LEVEL, destination: logs.destination });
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
    graphLimits: { maxNodes: GRAPH_MAX_NODES },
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
  await database.pool
    .query(
      'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
    )
    .catch(() => undefined);
  await database.close();
});

beforeEach(async () => {
  await database.pool.query(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );
});

describe('graph caps through the API', () => {
  it('sets truncated on both the analysis and the graph response', async () => {
    const analyze = await app.handle(analyzeRequest());
    const analysisId = await analysisIdFrom(analyze);
    const analysis = await waitForAnalysisCompletion(app, analysisId);

    expect(analysis.truncated).toBe(true);
    const diagnostics = analysis.diagnostics as Array<{ code: string }>;
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain('graph_nodes_capped');
    const counts = analysis.counts as { nodes: number };
    expect(counts.nodes).toBeLessThanOrEqual(GRAPH_MAX_NODES);

    const response = await app.handle(graphRequest());
    expect(response.status).toBe(200);

    const bytes = new Uint8Array(await response.arrayBuffer());
    const body = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(bytes))) as GraphBody;

    expect(body.analysisId).toBe(analysisId);
    expect(body.truncated).toBe(true);
    expect(body.graph.attributes.truncated).toBe(true);
    expect(body.graph.attributes.omittedNodes).toBeGreaterThan(0);
    expect(body.graph.attributes.omittedEdges).toBe(0);
    expect(body.graph.nodes.length).toBeLessThanOrEqual(GRAPH_MAX_NODES);

    // The stored body is a valid graphology export, not just a truncated blob.
    const graph = MultiDirectedGraph.from(body.graph as never);
    expect(graph.order).toBeLessThanOrEqual(GRAPH_MAX_NODES);
    expect(graph.getAttribute('truncated')).toBe(true);
  }, 60_000);
});
