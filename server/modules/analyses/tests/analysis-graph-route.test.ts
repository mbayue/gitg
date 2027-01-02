import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { analyses, createDatabase, type Database, graphSnapshots, runMigrations } from '@server/db';
import { ApiProblemError } from '@server/lib/http/problem';
import { createLogger } from '@server/lib/logger';
import {
  type AnalysisService,
  createAnalysisService,
  graphResponseSchema,
} from '@server/modules/analyses';
import { createRepositoryService, type RepositoryService } from '@server/modules/repositories';
import {
  captureLogs,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import { eq } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'analysis-graph-hmac-secret-at-least-32-chars';
const ENCRYPTION_KEY = 'analysis-graph-encryption-key-at-least-32-chars';
const OWNER_TOKEN = `ghp_graph_owner_${crypto.randomUUID()}`;
const OTHER_TOKEN = `ghp_graph_other_${crypto.randomUUID()}`;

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

function repositoryNotFoundProblem(): ApiProblemError {
  return new ApiProblemError(404, 'The repository was not found.', {
    type: 'https://gitg.xyz/problems/repository-not-found',
    title: 'Repository Not Found',
  });
}

function withVisibility(base: RepositoryService, visibility: Visibility): RepositoryService {
  return {
    getSnapshot: (query) => base.getSnapshot(query),
    listRevisions: (query) => base.listRevisions(query),
    getPullRequest() {
      throw new Error('pull requests are not used by graph route tests');
    },
    compareRevisions() {
      throw new Error('changes are not used by graph route tests');
    },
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

const visibility: Visibility = { private: false, acceptedTokens: new Set([OWNER_TOKEN]) };
let app: ReturnType<typeof createApp>;
let analysisService: AnalysisService;
let stopService: () => Promise<void> = async () => undefined;
const queues = new Set<string>();

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);
  database = createDatabase(TEST_DATABASE_URL, {
    logger: createLogger({ level: 'silent' }),
  });
  await database.db.execute(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );

  const env = parseEnv(TEST_ENV);
  const logger = createLogger({ level: env.LOG_LEVEL, destination: captureLogs().destination });
  const base = createRepositoryService({ hmacSecret: SECRET, logger, enableMockScenarios: true });
  const repositoryService = withVisibility(base, visibility);

  const queueName = `analysis_graph_${crypto.randomUUID()}`;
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
  analysisService = service;
  stopService = () => service.stop();
  await service.start();

  app = createApp({
    env,
    logger,
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    repositoryService,
    analysisService: countSnapshotReads(service),
  });
});

/** Snapshot-byte reads made through the app; a 304 revalidation must not add one. */
let snapshotReads = 0;

/** Delegates to `service` (bound, for its private fields) and counts byte reads. */
function countSnapshotReads(service: AnalysisService): AnalysisService {
  return new Proxy(service, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      if (property === 'getGraphByAnalysisId') {
        return (...args: Parameters<AnalysisService['getGraphByAnalysisId']>) => {
          snapshotReads += 1;
          return target.getGraphByAnalysisId(...args);
        };
      }
      return value.bind(target);
    },
  });
}

afterAll(async () => {
  await stopService().catch(() => undefined);
  if (queues.size > 0) {
    const boss = new PgBoss(TEST_DATABASE_URL);
    await boss.start().catch(() => undefined);
    for (const queue of queues) await boss.deleteQueue(queue).catch(() => undefined);
    await boss.stop().catch(() => undefined);
  }
  await database.close().catch(() => undefined);
});

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

async function completeAnalysis(token?: string): Promise<string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== undefined) headers['x-github-token'] = token;
  const response = await app.handle(
    request('/api/v1/repositories/mock/gitg/analyze', { method: 'POST', headers, body: '{}' }),
  );
  const body = (await response.json()) as { data: { analysisId?: string; id?: string } };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('response did not include an analysis id');
  await waitForAnalysisCompletion(app, id, token !== undefined ? { token } : {});
  return id;
}

interface GraphBody {
  readonly analysisId: string;
  readonly sha: string;
  readonly truncated: boolean;
  readonly graph: { readonly nodes: readonly unknown[]; readonly edges: readonly unknown[] };
}

describe('GET /analyses/:id/graph', () => {
  it('serves the stored graph plain with revalidated public caching', async () => {
    visibility.private = false;
    const id = await completeAnalysis();

    const response = await app.handle(request(`/api/v1/analyses/${id}/graph`));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, no-cache');
    expect(response.headers.get('etag')).toBe(`W/"graph-${id}"`);
    expect(response.headers.get('vary')).toContain('Accept-Encoding');
    expect(response.headers.get('vary')).toContain('x-github-token');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    const body = (await response.json()) as GraphBody;
    expect(body.analysisId).toBe(id);
    expect(body.graph.nodes.length).toBeGreaterThan(0);
    expect(body.graph.edges.length).toBeGreaterThan(0);
  });

  it('preserves every stored node/edge attribute through graphResponseSchema', async () => {
    visibility.private = false;
    const id = await completeAnalysis();

    const response = await app.handle(request(`/api/v1/analyses/${id}/graph`));
    expect(response.status).toBe(200);
    const raw = (await response.json()) as {
      graph: {
        nodes: { key: string; attributes: Record<string, unknown> }[];
        edges: { key: string; attributes: Record<string, unknown> }[];
      };
    };

    const parsed = graphResponseSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    // Zero attributes stripped: key sets match the stored snapshot exactly,
    // including the engine-emitted optional counts (externalImports,
    // dependencyCount, ...) the schema now carries end to end.
    expect(parsed.data.graph.nodes.map((n) => n.key)).toEqual(raw.graph.nodes.map((n) => n.key));
    for (const [index, stored] of raw.graph.nodes.entries()) {
      const roundTripped = parsed.data.graph.nodes[index];
      expect(roundTripped?.key).toBe(stored.key);
      expect(Object.keys(roundTripped?.attributes ?? {}).sort()).toEqual(
        Object.keys(stored.attributes).sort(),
      );
    }
    for (const [index, stored] of raw.graph.edges.entries()) {
      const roundTripped = parsed.data.graph.edges[index];
      expect(roundTripped?.key).toBe(stored.key);
      expect(Object.keys(roundTripped?.attributes ?? {}).sort()).toEqual(
        Object.keys(stored.attributes).sort(),
      );
    }
  });

  it('serves the stored gzip bytes verbatim when gzip is accepted', async () => {
    visibility.private = false;
    const id = await completeAnalysis();

    const plain = await app.handle(request(`/api/v1/analyses/${id}/graph`));
    const plainBytes = new Uint8Array(await plain.arrayBuffer());

    const gzipped = await app.handle(
      request(`/api/v1/analyses/${id}/graph`, {
        headers: { 'accept-encoding': 'gzip' },
      }),
    );

    expect(gzipped.status).toBe(200);
    expect(gzipped.headers.get('content-encoding')).toBe('gzip');
    const gzippedBytes = new Uint8Array(await gzipped.arrayBuffer());
    expect(new TextDecoder().decode(Bun.gunzipSync(gzippedBytes))).toBe(
      new TextDecoder().decode(plainBytes),
    );
  });

  it('answers 304 when If-None-Match matches the ETag, without reading the snapshot bytes', async () => {
    visibility.private = false;
    const id = await completeAnalysis();
    const readsBefore = snapshotReads;

    const response = await app.handle(
      request(`/api/v1/analyses/${id}/graph`, {
        headers: { 'if-none-match': `W/"graph-${id}"` },
      }),
    );

    expect(response.status).toBe(304);
    expect(await response.text()).toBe('');
    expect(response.headers.get('etag')).toBe(`W/"graph-${id}"`);
    expect(response.headers.get('cache-control')).toBe('public, no-cache');
    expect(snapshotReads).toBe(readsBefore);

    // A non-matching ETag still loads and serves the bytes.
    const fresh = await app.handle(
      request(`/api/v1/analyses/${id}/graph`, {
        headers: { 'if-none-match': 'W/"graph-other"' },
      }),
    );
    expect(fresh.status).toBe(200);
    expect(snapshotReads).toBe(readsBefore + 1);
  });

  it('returns the neutral 404 for an out-of-scope analysis even with a matching ETag', async () => {
    visibility.private = true;
    try {
      const id = await completeAnalysis(OWNER_TOKEN);
      const ifNoneMatch = { 'if-none-match': `W/"graph-${id}"` };

      const anonymous = await app.handle(
        request(`/api/v1/analyses/${id}/graph`, { headers: ifNoneMatch }),
      );
      expect(anonymous.status).toBe(404);
      const body = (await anonymous.json()) as { type: string };
      expect(body.type).toBe('https://gitg.xyz/problems/repository-not-found');

      const other = await app.handle(
        request(`/api/v1/analyses/${id}/graph`, {
          headers: { ...ifNoneMatch, 'x-github-token': OTHER_TOKEN },
        }),
      );
      expect(other.status).toBe(404);
      expect(other.headers.get('cache-control')).toBe('private, no-store');

      const owner = await app.handle(
        request(`/api/v1/analyses/${id}/graph`, {
          headers: { ...ifNoneMatch, 'x-github-token': OWNER_TOKEN },
        }),
      );
      expect(owner.status).toBe(304);
    } finally {
      visibility.private = false;
    }
  });

  it('sends private no-store when a token header is present', async () => {
    visibility.private = false;
    const id = await completeAnalysis();

    const response = await app.handle(
      request(`/api/v1/analyses/${id}/graph`, {
        headers: { 'x-github-token': OWNER_TOKEN },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('returns the neutral 404 for an unknown analysis', async () => {
    const response = await app.handle(request(`/api/v1/analyses/${crypto.randomUUID()}/graph`));

    expect(response.status).toBe(404);
    const body = (await response.json()) as { type: string };
    expect(body.type).toBe('https://gitg.xyz/problems/repository-not-found');
  });

  it('isolates a private analysis to its owning token only', async () => {
    visibility.private = true;
    try {
      const id = await completeAnalysis(OWNER_TOKEN);

      const anonymous = await app.handle(request(`/api/v1/analyses/${id}/graph`));
      expect(anonymous.status).toBe(404);

      const other = await app.handle(
        request(`/api/v1/analyses/${id}/graph`, {
          headers: { 'x-github-token': OTHER_TOKEN },
        }),
      );
      expect(other.status).toBe(404);

      const owner = await app.handle(
        request(`/api/v1/analyses/${id}/graph`, {
          headers: { 'x-github-token': OWNER_TOKEN },
        }),
      );
      expect(owner.status).toBe(200);
      expect(owner.headers.get('cache-control')).toBe('private, no-store');
    } finally {
      visibility.private = false;
    }
  });

  it('keeps the live-ref graph endpoint working', async () => {
    visibility.private = false;
    await completeAnalysis();

    const response = await app.handle(request('/api/v1/repositories/mock/gitg/graph?ref=main'));

    expect(response.status).toBe(200);
  });

  it('retires the pixel-art overview route with a 404', async () => {
    visibility.private = false;
    const id = await completeAnalysis();

    const response = await app.handle(request(`/api/v1/analyses/${id}/world`));

    expect(response.status).toBe(404);
  });
});

describe('getGraphDigestFacts', () => {
  it('parses a snapshot once per analysis id but checks scope on every read', async () => {
    visibility.private = false;
    const id = await completeAnalysis();
    const [stored] = await database.db
      .select({ bytes: graphSnapshots.bytes })
      .from(graphSnapshots)
      .where(eq(graphSnapshots.analysisId, id));
    const [row] = await database.db
      .select({ expiresAt: analyses.expiresAt })
      .from(analyses)
      .where(eq(analyses.id, id));
    if (stored === undefined || row === undefined) throw new Error('analysis was not stored');

    try {
      const first = await analysisService.getGraphDigestFacts(id);
      expect(first.fileClasses.length).toBeGreaterThan(0);

      // Unreadable bytes would now 404 on a re-parse, so a hit proves the memo.
      await database.db
        .update(graphSnapshots)
        .set({ bytes: new Uint8Array([1, 2, 3]) })
        .where(eq(graphSnapshots.analysisId, id));
      expect(await analysisService.getGraphDigestFacts(id)).toEqual(first);

      // An expired analysis is refused even though its facts are remembered.
      await database.db
        .update(analyses)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(analyses.id, id));
      await expect(analysisService.getGraphDigestFacts(id)).rejects.toBeInstanceOf(ApiProblemError);
    } finally {
      await database.db
        .update(graphSnapshots)
        .set({ bytes: stored.bytes })
        .where(eq(graphSnapshots.analysisId, id));
      await database.db
        .update(analyses)
        .set({ expiresAt: row.expiresAt })
        .where(eq(analyses.id, id));
    }
  });
});
