/**
 * Playwright's `webServer`: the real server against the `gitg_test` database,
 * serving the built app, with the deterministic `mock/gitg` adapter and the
 * test-only lifecycle scenarios enabled.
 *
 * This is test wiring, never production wiring: it sets `enableMockScenarios`
 * and drops the analyze quota so a suite can start many analyses. It touches no
 * network and no application database.
 */
import { join } from 'node:path';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, createDatabaseHealthCheck, runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import { createAnalysisService } from '@server/modules/analyses';
import { createAskService } from '@server/modules/ask';
import { createRepositoryService } from '@server/modules/repositories';
import { resolveTestDatabaseUrl } from '../server/test-helpers';
import { createFakeAskModel } from './fake-ask-model';

const port = Number(process.env.E2E_PORT ?? 4173);
const databaseUrl = resolveTestDatabaseUrl();

const env = parseEnv({
  NODE_ENV: 'test',
  PORT: String(port),
  DATABASE_URL: databaseUrl,
  CORS_ORIGINS: `http://127.0.0.1:${port}`,
  LOG_LEVEL: process.env.E2E_LOG_LEVEL ?? 'warn',
  RATE_LIMIT_MAX: '100000',
  ANALYZE_RATE_LIMIT_MAX: '100000',
  ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000',
  MAX_EVENT_STREAMS_PER_IP: '100',
  MAX_EVENT_STREAMS_PER_PROCESS: '100',
  WORKER_MODE: 'inline',
  TOKEN_HMAC_SECRET: 'e2e-hmac-secret-at-least-32-characters-long',
  TOKEN_ENCRYPTION_KEY: 'e2e-encryption-key-at-least-32-characters',
});

const logger = createLogger({ level: env.LOG_LEVEL });
const database = createDatabase(databaseUrl, { logger });

await runMigrations(databaseUrl);
await database.pool.query(
  'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
);

// Serves the API process only. Analysis jobs run in the compute worker, which
// builds its own repository service (server/modules/analyses/lib/compute.worker.ts),
// so options set here (cache, fetch) never reach a job.
const repositoryService = createRepositoryService({
  hmacSecret: env.TOKEN_HMAC_SECRET,
  serverToken: env.GITHUB_TOKEN,
  logger,
  enableMockScenarios: true,
  // The suite is offline: serve DB-seeded `recent-*` fixtures for repository lookups,
  // and fail loudly on any other upstream GitHub request.
  fetch: (async (input: RequestInfo | URL) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    const match =
      url.origin === 'https://api.github.com'
        ? /^\/repos\/(recent-[^/]+)\/([^/]+)(?:\/commits\/([^/]+))?$/.exec(url.pathname)
        : null;
    if (match !== null) {
      const seededOwner = decodeURIComponent(match[1] ?? '').toLowerCase();
      const seededRepo = decodeURIComponent(match[2] ?? '').toLowerCase();
      const commitRef = match[3] !== undefined ? decodeURIComponent(match[3]) : null;
      const found = await database.pool.query<{
        full_name: string;
        private: boolean;
        metadata: Record<string, unknown>;
      }>(
        'SELECT full_name, private, metadata FROM repositories WHERE owner = $1 AND name = $2 LIMIT 1',
        [seededOwner, seededRepo],
      );
      const row = found.rows[0];
      if (row === undefined || row.private) {
        return new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (commitRef !== null) {
        const matchedCommit = await database.pool.query<{ commit_sha: string }>(
          `SELECT a.commit_sha
           FROM analyses a
           INNER JOIN repositories r ON r.id = a.repository_id
           WHERE r.owner = $1
             AND r.name = $2
             AND a.status = 'completed'
             AND (a.ref = $3 OR starts_with(a.commit_sha, $3))
           ORDER BY a.completed_at DESC, a.id DESC
           LIMIT 1`,
          [seededOwner, seededRepo, commitRef],
        );
        const sha = matchedCommit.rows[0]?.commit_sha;
        if (sha === undefined) {
          return new Response(JSON.stringify({ message: 'Not Found' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ sha }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const meta = row.metadata;
      const license = typeof meta.license === 'string' ? { spdx_id: meta.license } : null;
      return new Response(
        JSON.stringify({
          full_name: meta.fullName ?? row.full_name,
          html_url: meta.url ?? `https://github.com/${row.full_name}`,
          description: meta.description ?? null,
          default_branch: meta.defaultBranch ?? 'main',
          private: false,
          stargazers_count: meta.stars ?? 0,
          forks_count: meta.forks ?? 0,
          language: meta.language ?? null,
          topics: Array.isArray(meta.topics) ? meta.topics : [],
          license,
          created_at: meta.createdAt ?? '',
          updated_at: meta.updatedAt ?? '',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error('Unexpected GitHub request in the offline E2E server');
  }) as unknown as typeof fetch,
});

const analysisService = createAnalysisService({
  database,
  databaseUrl,
  repositoryService,
  logger,
  hmacSecret: env.TOKEN_HMAC_SECRET,
  workerMode: env.WORKER_MODE,
  tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY,
  enableMockScenarios: true,
});

await analysisService.start();

// Test wiring only: the production root never builds this fake, and the suite
// asks more questions per minute than the visitor quota allows.
const askService = createAskService({
  readAnalysis: (id) => analysisService.getAnalysis(id),
  readGraphFacts: (id) => analysisService.getGraphDigestFacts(id),
  model: createFakeAskModel(),
  logger,
});

const app = createApp({
  env,
  logger,
  checkHealth: createDatabaseHealthCheck(database),
  staticDir: join(import.meta.dir, '..', 'dist'),
  repositoryService,
  analysisService,
  askService,
});

app.listen(port);

const shutdown = async (): Promise<void> => {
  await app.stop().catch(() => undefined);
  await analysisService.stop().catch(() => undefined);
  await database.close().catch(() => undefined);
  process.exit(0);
};

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

logger.info({ port }, 'e2e server listening');
