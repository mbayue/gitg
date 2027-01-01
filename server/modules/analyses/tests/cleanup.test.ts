import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  type AnalysisStatus,
  analyses,
  analysisEvents,
  createDatabase,
  type Database,
  graphSnapshots,
  type RepositoryMetadataJson,
  repositories,
  runMigrations,
} from '@server/db';
import { createLogger } from '@server/lib/logger';
import {
  ANALYZER_VERSION,
  type AnalysisService,
  type AnalysisServiceOptions,
  createAnalysisService,
  PUBLIC_SCOPE,
} from '@server/modules/analyses';
import { createRepositoryService } from '@server/modules/repositories';
import { captureLogs, resolveTestDatabaseUrl } from '@server/test-helpers';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'cleanup-integration-hmac-secret-at-least-32-chars';

let database: Database;
let logger: Logger;

const started: AnalysisService[] = [];
const queues = new Set<string>();
let commitSequence = 0;

const METADATA: RepositoryMetadataJson = {
  fullName: 'acme/repo',
  url: 'https://github.com/acme/repo',
  description: null,
  defaultBranch: 'main',
  stars: 0,
  forks: 0,
  language: null,
  topics: [],
  license: null,
  createdAt: '2023-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};

function nextSha(): string {
  commitSequence += 1;
  return commitSequence.toString(16).padStart(40, '0');
}

function uniqueQueue(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
}

async function startService(
  overrides: Partial<AnalysisServiceOptions> = {},
): Promise<AnalysisService> {
  const queueName = overrides.queueName ?? uniqueQueue('analysis_cleanup');
  const service = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService: createRepositoryService({ hmacSecret: SECRET, logger }),
    logger,
    hmacSecret: SECRET,
    workerMode: 'off',
    queueName,
    cleanupSchedule: false,
    ...overrides,
  });
  await service.start();
  started.push(service);
  queues.add(queueName);
  return service;
}

async function seedRepository(owner = 'acme', name = 'repo'): Promise<string> {
  const [row] = await database.db
    .insert(repositories)
    .values({
      owner,
      name,
      fullName: `${owner}/${name}`,
      private: false,
      metadata: {
        ...METADATA,
        fullName: `${owner}/${name}`,
        url: `https://github.com/${owner}/${name}`,
      },
    })
    .returning({ id: repositories.id });
  if (row === undefined) throw new Error('repository insert returned no row');
  return row.id;
}

interface SeedAnalysisInput {
  readonly repositoryId: string;
  readonly status?: AnalysisStatus;
  readonly scope?: string;
  readonly ref?: string;
  readonly expiresAt?: Date | null;
  readonly completedAt?: Date | null;
}

async function seedAnalysis(input: SeedAnalysisInput): Promise<{ id: string; sha: string }> {
  const status = input.status ?? 'completed';
  const sha = nextSha();
  const completedAt =
    input.completedAt !== undefined
      ? input.completedAt
      : status === 'completed'
        ? new Date()
        : null;

  const [row] = await database.db
    .insert(analyses)
    .values({
      repositoryId: input.repositoryId,
      commitSha: sha,
      ref: input.ref ?? 'main',
      scope: input.scope ?? PUBLIC_SCOPE,
      analyzerVersion: ANALYZER_VERSION,
      status,
      stage: status === 'completed' ? 'analysis.completed' : 'analysis.started',
      progress: status === 'completed' ? 100 : 5,
      expiresAt: input.expiresAt ?? null,
      completedAt,
      startedAt: status === 'queued' ? null : new Date(),
    })
    .returning({ id: analyses.id });
  if (row === undefined) throw new Error('analysis insert returned no row');
  return { id: row.id, sha };
}

async function seedArtifacts(analysisId: string, sha: string): Promise<void> {
  await database.db
    .insert(analysisEvents)
    .values({ analysisId, seq: 1, stage: 'analysis.completed', progress: 100 });
  await database.db
    .insert(graphSnapshots)
    .values({ analysisId, sha, bytes: new Uint8Array([1, 2, 3]) });
}

async function analysisExists(id: string): Promise<boolean> {
  const rows = await database.pool.query('SELECT 1 FROM analyses WHERE id = $1', [id]);
  return rows.rowCount === 1;
}

async function artifactCount(
  table: 'analysis_events' | 'graph_snapshots',
  id: string,
): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM ${table} WHERE analysis_id = $1`,
    [id],
  );
  return rows.rows[0]?.count ?? 0;
}

async function jobRowCount(queueName: string): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM pgboss.job WHERE name = $1',
    [queueName],
  );
  return rows.rows[0]?.count ?? 0;
}

async function scheduleRowCount(scheduleName: string): Promise<number> {
  const rows = await database.pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM pgboss.schedule WHERE name = $1',
    [scheduleName],
  );
  return rows.rows[0]?.count ?? 0;
}

/** A real pg-boss instance for seeding a stored job and for queue teardown. */
async function withBoss(run: (boss: PgBoss) => Promise<void>): Promise<void> {
  const boss = new PgBoss({ connectionString: TEST_DATABASE_URL, schema: 'pgboss' });
  boss.on('error', () => undefined);
  await boss.start();
  try {
    await run(boss);
  } finally {
    await boss.stop({ graceful: true }).catch(() => undefined);
  }
}

async function removeQueues(...names: string[]): Promise<void> {
  await withBoss(async (boss) => {
    for (const name of names) {
      await boss.unschedule(name).catch(() => undefined);
      await boss.deleteQueue(name).catch(() => undefined);
    }
  });
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);
  logger = createLogger({ level: 'error', destination: captureLogs().destination });
  database = createDatabase(TEST_DATABASE_URL, { logger });
}, 60_000);

afterEach(async () => {
  for (const service of started.splice(0)) await service.stop();
  await database.pool.query(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );
});

afterAll(async () => {
  for (const queue of queues) await removeQueues(queue, `${queue}_cleanup`);
  await database.close();
});

describe('analysis cleanup', () => {
  it('deletes expired private analyses with their events and graphs and keeps unexpired ones', async () => {
    const service = await startService();
    const repositoryId = await seedRepository();

    const expired = await seedAnalysis({
      repositoryId,
      scope: 'private:expired',
      expiresAt: new Date(Date.now() - 60 * 60 * 1000),
    });
    await seedArtifacts(expired.id, expired.sha);

    const unexpired = await seedAnalysis({
      repositoryId,
      scope: 'private:live',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await seedArtifacts(unexpired.id, unexpired.sha);

    const queuedPrivate = await seedAnalysis({
      repositoryId,
      status: 'queued',
      scope: 'private:queued',
    });

    const result = await service.runCleanup();

    expect(result.expiredPrivateAnalyses).toBe(1);
    expect(await analysisExists(expired.id)).toBe(false);
    expect(await artifactCount('analysis_events', expired.id)).toBe(0);
    expect(await artifactCount('graph_snapshots', expired.id)).toBe(0);

    expect(await analysisExists(unexpired.id)).toBe(true);
    expect(await artifactCount('analysis_events', unexpired.id)).toBe(1);
    expect(await artifactCount('graph_snapshots', unexpired.id)).toBe(1);
    expect(await analysisExists(queuedPrivate.id)).toBe(true);
  }, 30_000);

  it('keeps the 5 newest completed public analyses per repository and never deletes queued or running ones', async () => {
    const service = await startService();
    const repositoryId = await seedRepository('acme', 'many');
    const otherRepositoryId = await seedRepository('acme', 'other');

    const base = Date.now();
    const completed: Array<{ id: string; sha: string }> = [];
    for (let index = 0; index < 7; index += 1) {
      completed.push(
        await seedAnalysis({
          repositoryId,
          completedAt: new Date(base - index * 60_000),
        }),
      );
    }
    const oldest = completed[6];
    if (oldest === undefined) throw new Error('expected seven completed analyses');
    await seedArtifacts(oldest.id, oldest.sha);

    const queued = await seedAnalysis({ repositoryId, status: 'queued' });
    const running = await seedAnalysis({ repositoryId, status: 'running' });

    const otherCompleted: Array<{ id: string; sha: string }> = [];
    for (let index = 0; index < 3; index += 1) {
      otherCompleted.push(
        await seedAnalysis({
          repositoryId: otherRepositoryId,
          completedAt: new Date(base - index * 60_000),
        }),
      );
    }

    const result = await service.runCleanup();

    expect(result.prunedPublicAnalyses).toBe(2);
    for (const kept of completed.slice(0, 5)) {
      expect(await analysisExists(kept.id)).toBe(true);
    }
    for (const pruned of completed.slice(5)) {
      expect(await analysisExists(pruned.id)).toBe(false);
      expect(await artifactCount('analysis_events', pruned.id)).toBe(0);
      expect(await artifactCount('graph_snapshots', pruned.id)).toBe(0);
    }
    expect(await analysisExists(queued.id)).toBe(true);
    expect(await analysisExists(running.id)).toBe(true);
    for (const kept of otherCompleted) {
      expect(await analysisExists(kept.id)).toBe(true);
    }
  }, 30_000);

  it('keeps the newest analysis of the default branch, however many old commits people open', async () => {
    const service = await startService();
    const repositoryId = await seedRepository('acme', 'time-travel');
    const base = Date.now();
    const at = (minutesAgo: number): Date => new Date(base - minutesAgo * 60_000);
    const opened: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const row = await seedAnalysis({ repositoryId, ref: `v${index}`, completedAt: at(index) });
      opened.push(row.id);
    }
    const sixth = await seedAnalysis({ repositoryId, ref: 'v5', completedAt: at(5) });
    const newestMain = await seedAnalysis({ repositoryId, completedAt: at(10) });
    const olderMain = await seedAnalysis({ repositoryId, completedAt: at(20) });

    expect((await service.runCleanup()).prunedPublicAnalyses).toBe(2);

    for (const id of [...opened, newestMain.id]) expect(await analysisExists(id)).toBe(true);
    for (const { id } of [sixth, olderMain]) expect(await analysisExists(id)).toBe(false);
  }, 30_000);

  it('keeps a result of the default branch that can be opened over its commit from an older analyzer', async () => {
    const service = await startService();
    const repositoryId = await seedRepository('acme', 'old-analyzer');
    const at = (minutesAgo: number): Date => new Date(Date.now() - minutesAgo * 60_000);
    for (let index = 0; index < 5; index += 1) {
      await seedAnalysis({ repositoryId, ref: `v${index}`, completedAt: at(index) });
    }
    const opens = await seedAnalysis({ repositoryId, completedAt: at(10) });
    const head = await seedAnalysis({ repositoryId, completedAt: at(20) });
    await database.pool.query('UPDATE analyses SET analyzer_version = $1 WHERE id = $2', [
      ANALYZER_VERSION - 1,
      head.id,
    ]);
    await database.pool.query(
      "UPDATE repositories SET metadata = metadata || jsonb_build_object('defaultSha', $1::text)",
      [head.sha],
    );

    await service.runCleanup();
    expect(await analysisExists(opens.id)).toBe(true);
    expect(await analysisExists(head.id)).toBe(false);
  }, 30_000);

  it('deletes public failed and cancelled analyses older than an hour but keeps recent or active ones', async () => {
    const service = await startService();
    const repositoryId = await seedRepository('acme', 'stale-public');

    const oldFailed = await seedAnalysis({ repositoryId, status: 'failed' });
    const oldCancelled = await seedAnalysis({ repositoryId, status: 'cancelled' });
    await seedArtifacts(oldFailed.id, oldFailed.sha);
    await seedArtifacts(oldCancelled.id, oldCancelled.sha);

    const recentFailed = await seedAnalysis({ repositoryId, status: 'failed' });
    const oldQueued = await seedAnalysis({ repositoryId, status: 'queued' });
    const oldRunning = await seedAnalysis({ repositoryId, status: 'running' });

    await database.pool.query(
      "UPDATE analyses SET updated_at = now() - interval '2 hours' WHERE id = ANY($1::uuid[])",
      [[oldFailed.id, oldCancelled.id, oldQueued.id, oldRunning.id]],
    );

    const result = await service.runCleanup();

    expect(result.stalePublicAnalyses).toBe(2);
    for (const stale of [oldFailed, oldCancelled]) {
      expect(await analysisExists(stale.id)).toBe(false);
      expect(await artifactCount('analysis_events', stale.id)).toBe(0);
      expect(await artifactCount('graph_snapshots', stale.id)).toBe(0);
    }
    expect(await analysisExists(recentFailed.id)).toBe(true);
    expect(await analysisExists(oldQueued.id)).toBe(true);
    expect(await analysisExists(oldRunning.id)).toBe(true);
  }, 30_000);

  it('fails old queued or running analyses whose live job is gone', async () => {
    const queueName = uniqueQueue('analysis_cleanup_orphan');
    const service = await startService({ queueName });
    const repositoryId = await seedRepository('acme', 'orphans');

    const orphanQueued = await seedAnalysis({ repositoryId, status: 'queued' });
    const orphanRunning = await seedAnalysis({ repositoryId, status: 'running' });
    const liveJobAnalysis = await seedAnalysis({ repositoryId, status: 'queued' });
    const recentQueued = await seedAnalysis({ repositoryId, status: 'queued' });

    await database.pool.query(
      "UPDATE analyses SET created_at = now() - interval '2 hours' WHERE id = ANY($1::uuid[])",
      [[orphanQueued.id, orphanRunning.id, liveJobAnalysis.id]],
    );
    await withBoss(async (boss) => {
      await boss.createQueue(queueName);
      await boss.send(queueName, {
        analysisId: liveJobAnalysis.id,
        owner: 'acme',
        repo: 'orphans',
        commitSha: liveJobAnalysis.sha,
      });
    });

    const result = await service.runCleanup();

    expect(result.orphanedAnalyses).toBe(2);

    const rows = await database.pool.query<{
      id: string;
      status: string;
      error_code: string | null;
    }>('SELECT id, status, error_code FROM analyses WHERE id = ANY($1::uuid[])', [
      [orphanQueued.id, orphanRunning.id, liveJobAnalysis.id, recentQueued.id],
    ]);
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    for (const orphan of [orphanQueued, orphanRunning]) {
      expect(byId.get(orphan.id)).toMatchObject({
        status: 'failed',
        error_code: 'ANALYSIS_ORPHANED',
      });
      expect(await artifactCount('analysis_events', orphan.id)).toBe(1);
    }
    expect(byId.get(liveJobAnalysis.id)?.status).toBe('queued');
    expect(byId.get(recentQueued.id)?.status).toBe('queued');
  }, 30_000);

  it('sweeps leftover stored analysis job rows from pg-boss', async () => {
    const queueName = uniqueQueue('analysis_cleanup_sweep');
    const service = await startService({ queueName });

    let jobId: string | null = null;
    await withBoss(async (boss) => {
      await boss.createQueue(queueName);
      jobId = await boss.send(queueName, { analysisId: randomUUID() });
      if (jobId === null) throw new Error('failed to seed a finished job');
      const [fetched] = await boss.fetch(queueName);
      await boss.complete(queueName, fetched?.id ?? jobId);
    });

    expect(jobId).not.toBeNull();
    expect(await jobRowCount(queueName)).toBeGreaterThanOrEqual(1);

    const result = await service.runCleanup();

    expect(result.sweptJobRows).toBeGreaterThanOrEqual(1);
    expect(await jobRowCount(queueName)).toBe(0);
  }, 30_000);
});

describe('analysis cleanup schedule', () => {
  it('two processes with the schedule registered produce one cleanup per occurrence', async () => {
    const queueName = uniqueQueue('analysis_cleanup_occ');
    const cleanupQueueName = `${queueName}_cleanup`;
    const cron = '* * * * * *';

    const services = await Promise.all([
      startService({
        workerMode: 'inline',
        queueName,
        cleanupCron: cron,
        cleanupSchedule: true,
        cronMonitorIntervalSeconds: 1,
      }),
      startService({
        workerMode: 'inline',
        queueName,
        cleanupCron: cron,
        cleanupSchedule: true,
        cronMonitorIntervalSeconds: 1,
      }),
    ]);

    const startedAt = Date.now();
    try {
      await Bun.sleep(5_000);

      expect(await scheduleRowCount(cleanupQueueName)).toBe(1);

      const jobs = await jobRowCount(cleanupQueueName);
      const elapsedSeconds = Math.ceil((Date.now() - startedAt) / 1000);

      // One job per cron occurrence. A duplicate send would roughly double this.
      expect(jobs).toBeGreaterThanOrEqual(1);
      expect(jobs).toBeLessThanOrEqual(elapsedSeconds + 2);
    } finally {
      for (const service of services) await service.stop();
      await removeQueues(cleanupQueueName, queueName);
    }
  }, 60_000);
});
