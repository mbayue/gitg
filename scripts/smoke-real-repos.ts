/**
 * Manual M4 smoke check against live GitHub (needs network; never run in CI).
 *
 *   bun scripts/smoke-real-repos.ts [owner/repo ...]
 *
 * Runs each repository through the real API, inline worker, and compute
 * thread against `DATABASE_URL`, then prints timings and graph sizes. Set
 * `GITHUB_TOKEN` to avoid the unauthenticated rate limit.
 */
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import { createAnalysisService } from '@server/modules/analyses';
import { createRepositoryService } from '@server/modules/repositories';
import { MultiDirectedGraph } from 'graphology';

const DEFAULT_REPOS = ['honojs/hono', 'facebook/react'];
const POLL_MS = 500;
const TIMEOUT_MS = 180_000;

const env = parseEnv({
  ...Bun.env,
  WORKER_MODE: 'inline',
  RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_MAX: '10000',
});
const logger = createLogger({ level: 'warn' });
await runMigrations(env.DATABASE_URL);
const database = createDatabase(env.DATABASE_URL, { logger });
const repositoryService = createRepositoryService({
  hmacSecret: env.TOKEN_HMAC_SECRET,
  logger,
  ...(env.GITHUB_TOKEN !== undefined ? { serverToken: env.GITHUB_TOKEN } : {}),
});
const analysisService = createAnalysisService({
  database,
  databaseUrl: env.DATABASE_URL,
  repositoryService,
  logger,
  hmacSecret: env.TOKEN_HMAC_SECRET,
  tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY,
  workerMode: 'inline',
  queueName: `analysis_smoke_${crypto.randomUUID().slice(0, 8)}`,
});
await analysisService.start();
const app = createApp({
  env,
  logger,
  checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
  repositoryService,
  analysisService,
});

const call = (path: string, init?: RequestInit) =>
  app.handle(new Request(`http://localhost/api/v1${path}`, init));

interface AnalysisBody {
  data: {
    status: string;
    errorCode: string | null;
    commitSha: string | null;
    truncated: boolean;
    counts: Record<string, number> | null;
    diagnostics: { code: string }[] | null;
  };
}

for (const fullName of Bun.argv.slice(2).length > 0 ? Bun.argv.slice(2) : DEFAULT_REPOS) {
  const started = performance.now();
  const post = await call(`/repositories/${fullName}/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  if (post.status !== 200 && post.status !== 202) {
    process.stdout.write(`${fullName}: analyze failed with HTTP ${post.status}\n`);
    continue;
  }
  const { data } = (await post.json()) as { data: { analysisId?: string; id?: string } };
  const id = data.analysisId ?? data.id;

  let analysis: AnalysisBody['data'] | undefined;
  let pollFailed = false;
  while (performance.now() - started < TIMEOUT_MS) {
    try {
      const response = await call(`/analyses/${id}`);
      if (response.status !== 200) {
        process.stdout.write(`${fullName}: analysis poll failed with HTTP ${response.status}\n`);
        pollFailed = true;
        break;
      }
      analysis = ((await response.json()) as AnalysisBody).data;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      process.stdout.write(`${fullName}: analysis poll failed: ${detail}\n`);
      pollFailed = true;
      break;
    }
    if (['completed', 'failed', 'cancelled'].includes(analysis.status)) break;
    await Bun.sleep(POLL_MS);
  }
  if (pollFailed) continue;
  const terminal =
    analysis !== undefined && ['completed', 'failed', 'cancelled'].includes(analysis.status);
  if (!terminal) {
    process.stdout.write(
      `${fullName}: timed out after ${Math.round((performance.now() - started) / 1000)}s (last status: ${analysis?.status ?? 'unknown'}), skipping the graph\n`,
    );
    continue;
  }
  const analyzedMs = performance.now() - started;

  // Ask for the commit the analysis ran on, not whatever the branch points at now.
  const graphPath =
    analysis?.commitSha !== null && analysis?.commitSha !== undefined
      ? `/repositories/${fullName}/graph?ref=${encodeURIComponent(analysis.commitSha)}`
      : `/repositories/${fullName}/graph`;
  const graphStarted = performance.now();
  const graphResponse = await call(graphPath, {
    headers: { 'accept-encoding': 'gzip' },
  });
  const gzipBytes = new Uint8Array(await graphResponse.arrayBuffer());
  const graphMs = performance.now() - graphStarted;
  let order = 0;
  let size = 0;
  let rawBytes = 0;
  if (graphResponse.status === 200) {
    const raw = Bun.gunzipSync(gzipBytes);
    rawBytes = raw.byteLength;
    const body = JSON.parse(new TextDecoder().decode(raw)) as { graph: never };
    const graph = MultiDirectedGraph.from(body.graph);
    order = graph.order;
    size = graph.size;
  }

  const diagnosticCodes = new Map<string, number>();
  for (const diagnostic of analysis?.diagnostics ?? []) {
    diagnosticCodes.set(diagnostic.code, (diagnosticCodes.get(diagnostic.code) ?? 0) + 1);
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        repository: fullName,
        status: analysis?.status,
        errorCode: analysis?.errorCode,
        sha: analysis?.commitSha,
        truncated: analysis?.truncated,
        counts: analysis?.counts,
        diagnostics: Object.fromEntries(diagnosticCodes),
        analyzeSeconds: Number((analyzedMs / 1000).toFixed(1)),
        graph: {
          status: graphResponse.status,
          nodes: order,
          edges: size,
          gzipMB: Number((gzipBytes.byteLength / 1e6).toFixed(2)),
          rawMB: Number((rawBytes / 1e6).toFixed(2)),
          serveMs: Math.round(graphMs),
        },
      },
      null,
      2,
    )}\n`,
  );
}

await analysisService.stop();
await database.close();
