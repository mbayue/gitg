import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createHmac, randomUUID } from 'node:crypto';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import {
  ANALYZER_VERSION,
  type AnalysisService,
  createAnalysisService,
} from '@server/modules/analyses';
import { createRepositoryService } from '@server/modules/repositories';
import {
  captureLogs,
  type LogCapture,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import type { Logger } from 'pino';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'repository-routes-integration-hmac-at-least-32-chars';
/** One queue per test file, so another process on the shared database never consumes these jobs. */
const QUEUE_NAME = `analysis_repositories_${randomUUID()}`;

const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'debug',
  RATE_LIMIT_MAX: '10000',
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

async function analyze(ownerRepo: string, ref?: string): Promise<string> {
  const response = await app.handle(
    request(`/api/v1/repositories/${ownerRepo}/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ref === undefined ? {} : { ref }),
    }),
  );
  const body = (await response.json()) as { data: { analysisId?: string; id?: string } };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('analyze response did not include an analysis id');
  return id;
}

interface SeededAnalysis {
  readonly status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  readonly completedAt?: Date;
  readonly commitSha?: string;
  readonly ref?: string;
  readonly scope?: string;
}

interface SeededRepository {
  readonly repositoryId: string;
  readonly analysisIds: string[];
}

function metadataFor(owner: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    fullName: `${owner}/${name}`,
    url: `https://github.com/${owner}/${name}`,
    description: `${owner}/${name} seeded repository`,
    defaultBranch: 'main',
    stars: 17,
    forks: 3,
    language: 'TypeScript',
    topics: [],
    license: 'MIT',
    createdAt: '2023-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

async function seedRepository(
  owner: string,
  name: string,
  analyses: readonly SeededAnalysis[],
  options: { readonly private?: boolean; readonly metadata?: Record<string, unknown> } = {},
): Promise<SeededRepository> {
  const inserted = await database.pool.query<{ id: string }>(
    `INSERT INTO repositories (owner, name, full_name, private, metadata)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [
      owner,
      name,
      `${owner}/${name}`,
      options.private ?? false,
      JSON.stringify(metadataFor(owner, name, options.metadata)),
    ],
  );
  const repositoryId = inserted.rows[0]?.id;
  if (repositoryId === undefined) throw new Error('repository insert returned no row');

  const analysisIds: string[] = [];
  for (const [index, analysis] of analyses.entries()) {
    const completedAt = analysis.completedAt ?? null;
    const result = await database.pool.query<{ id: string }>(
      `INSERT INTO analyses
         (repository_id, commit_sha, ref, scope, analyzer_version, status, stage, progress, completed_at)
       VALUES ($1, $2, $3, $8, 1, $4, $5, $6, $7)
       RETURNING id`,
      [
        repositoryId,
        analysis.commitSha ?? `seed-${owner}-${name}-${index}`.padEnd(40, 'f').slice(0, 40),
        analysis.ref ?? 'main',
        analysis.status,
        `analysis.${analysis.status}`,
        analysis.status === 'completed' ? 100 : 0,
        completedAt,
        analysis.scope ?? 'public',
      ],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error('analysis insert returned no row');
    analysisIds.push(id);
  }

  return { repositoryId, analysisIds };
}

interface ListItem {
  owner: string;
  name: string;
  description: string | null;
  language: string | null;
  stars: number;
  latestAnalysis: { id: string; ref: string; commitSha: string; completedAt: string };
}

interface ListBody {
  data: ListItem[];
  meta: { requestId: string; nextCursor: string | null };
}

/** The commit that the default branch of `mock/gitg` is at. */
async function mockHead(): Promise<string> {
  const listed = await app.handle(request('/api/v1/repositories/mock/gitg/revisions?kind=branch'));
  const { data } = (await listed.json()) as { data: { items: { ref: string; sha: string }[] } };
  const head = data.items.find(({ ref }) => ref === 'main')?.sha;
  if (head === undefined) throw new Error('mock/gitg lists no main');
  return head;
}

async function listRepositories(query = ''): Promise<Response> {
  return app.handle(request(`/api/v1/repositories${query}`));
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);

  const env = parseEnv(TEST_ENV);
  logs = captureLogs();
  logger = createLogger({ level: env.LOG_LEVEL, destination: logs.destination });
  database = createDatabase(TEST_DATABASE_URL, { logger });

  const githubFetch = (() =>
    Promise.resolve(
      new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
    )) as unknown as typeof fetch;
  const repositoryService = createRepositoryService({
    hmacSecret: SECRET,
    logger,
    fetch: githubFetch,
  });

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
  await database.close();
});

beforeEach(async () => {
  await database.pool.query(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );
});

describe('GET /repositories', () => {
  it('lists public repositories with a completed analysis newest first, hiding private ones', async () => {
    const older = new Date('2026-01-01T10:00:00.000Z');
    const newer = new Date('2026-02-02T12:30:00.000Z');
    const alpha = await seedRepository('alpha', 'one', [
      { status: 'completed', completedAt: older, commitSha: 'a'.repeat(40) },
    ]);
    const beta = await seedRepository(
      'beta',
      'two',
      [{ status: 'completed', completedAt: newer, commitSha: 'b'.repeat(40) }],
      { metadata: { description: 'Beta description', stars: 99, language: 'Go' } },
    );
    await seedRepository(
      'secret',
      'hidden',
      [{ status: 'completed', completedAt: new Date('2026-03-03T00:00:00.000Z') }],
      { private: true },
    );

    const response = await listRepositories();
    expect(response.status).toBe(200);
    const body = (await response.json()) as ListBody;

    expect(body.data.map((item) => `${item.owner}/${item.name}`)).toEqual([
      'beta/two',
      'alpha/one',
    ]);
    expect(body.data[0]?.latestAnalysis.id).toBe(beta.analysisIds[0] ?? '');
    expect(body.data[0]?.latestAnalysis.ref).toBe('main');
    expect(body.data[0]?.latestAnalysis.commitSha).toBe('b'.repeat(40));
    expect(body.data[0]?.latestAnalysis.completedAt).toBe(newer.toISOString());
    expect(body.data[0]?.description).toBe('Beta description');
    expect(body.data[0]?.stars).toBe(99);
    expect(body.data[0]?.language).toBe('Go');
    expect(body.data[1]?.latestAnalysis.id).toBe(alpha.analysisIds[0] ?? '');
    expect(body.data[1]?.latestAnalysis.completedAt).toBe(older.toISOString());
    expect(body.meta.nextCursor).toBeNull();
  }, 30_000);

  it('uses the latest completed analysis and skips running, failed or cancelled only repositories', async () => {
    const completed = new Date('2026-04-04T00:00:00.000Z');
    const latest = new Date('2026-05-05T00:00:00.000Z');
    const active = await seedRepository('mixed', 'repo', [
      { status: 'completed', completedAt: completed, commitSha: '1'.repeat(40) },
      {
        status: 'failed',
        completedAt: new Date('2026-06-06T00:00:00.000Z'),
        commitSha: '2'.repeat(40),
      },
      { status: 'running', commitSha: '3'.repeat(40) },
      { status: 'completed', completedAt: latest, commitSha: '4'.repeat(40) },
      {
        status: 'cancelled',
        completedAt: new Date('2026-07-07T00:00:00.000Z'),
        commitSha: '5'.repeat(40),
      },
    ]);
    await seedRepository('running', 'only', [{ status: 'running' }]);
    await seedRepository('failed', 'only', [{ status: 'failed' }]);
    await seedRepository('queued', 'only', [{ status: 'queued' }]);

    const response = await listRepositories();
    const body = (await response.json()) as ListBody;

    expect(body.data).toHaveLength(1);
    expect(body.data[0]?.name).toBe('repo');
    expect(body.data[0]?.latestAnalysis.id).toBe(active.analysisIds[3] ?? '');
    expect(body.data[0]?.latestAnalysis.completedAt).toBe(latest.toISOString());
  }, 30_000);

  it('prefers the default-branch analysis over newer branch runs to match saved=latest', async () => {
    const olderMain = new Date('2026-04-04T00:00:00.000Z');
    const newerBranch = new Date('2026-05-05T00:00:00.000Z');
    const seeded = await seedRepository('mock', 'gitg', [
      { status: 'completed', ref: 'main', completedAt: olderMain, commitSha: '1'.repeat(40) },
      { status: 'completed', ref: 'develop', completedAt: newerBranch, commitSha: '2'.repeat(40) },
    ]);

    const response = await listRepositories();
    expect(response.status).toBe(200);
    const body = (await response.json()) as ListBody;
    expect(body.data[0]?.latestAnalysis.id).toBe(seeded.analysisIds[0] ?? '');
    expect(body.data[0]?.latestAnalysis.ref).toBe('main');

    const detailResponse = await app.handle(request('/api/v1/repositories/mock/gitg?saved=latest'));
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as {
      data: { latestAnalysis: { id: string } | null };
    };
    expect(detail.data.latestAnalysis?.id).toBe(seeded.analysisIds[0] ?? '');
  }, 30_000);

  it('never lists an analysis from a private scope, even after the repository turns public', async () => {
    const hmacScope = 'deadbeef-private-scope';
    await seedRepository('leaked', 'only-private', [
      {
        status: 'completed',
        completedAt: new Date('2026-08-08T00:00:00.000Z'),
        scope: hmacScope,
      },
    ]);

    const publicCompletedAt = new Date('2026-07-07T00:00:00.000Z');
    const mixed = await seedRepository('mixed', 'scopes', [
      {
        status: 'completed',
        completedAt: publicCompletedAt,
        commitSha: 'c'.repeat(40),
      },
      {
        status: 'completed',
        completedAt: new Date('2026-09-09T00:00:00.000Z'),
        commitSha: 'd'.repeat(40),
        scope: hmacScope,
      },
    ]);

    const response = await listRepositories();
    expect(response.status).toBe(200);
    const body = (await response.json()) as ListBody;

    expect(body.data.map((item) => `${item.owner}/${item.name}`)).toEqual(['mixed/scopes']);
    expect(body.data[0]?.latestAnalysis.id).toBe(mixed.analysisIds[0] ?? '');
    expect(body.data[0]?.latestAnalysis.commitSha).toBe('c'.repeat(40));
    expect(body.data[0]?.latestAnalysis.completedAt).toBe(publicCompletedAt.toISOString());
  }, 30_000);

  it('walks every item exactly once with cursor pagination', async () => {
    const expected: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const owner = `page${index}`;
      const seeded = await seedRepository(owner, 'repo', [
        {
          status: 'completed',
          completedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
          commitSha: String(index).repeat(40),
        },
      ]);
      expected.unshift(seeded.analysisIds[0] ?? '');
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const query: string =
        cursor === null ? '?limit=2' : `?limit=2&cursor=${encodeURIComponent(cursor)}`;
      const response = await listRepositories(query);
      expect(response.status).toBe(200);
      const body = (await response.json()) as ListBody;
      seen.push(...body.data.map((item) => item.latestAnalysis.id));
      cursor = body.meta.nextCursor;
      if (cursor === null) break;
    }

    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(5);
  }, 30_000);

  it('rejects a limit above 100 and a tampered cursor', async () => {
    for (let index = 0; index < 3; index += 1) {
      await seedRepository(`limit${index}`, 'repo', [
        {
          status: 'completed',
          completedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, index)),
        },
      ]);
    }

    const tooLarge = await listRepositories('?limit=101');
    expect(tooLarge.status).toBe(400);
    const tooSmall = await listRepositories('?limit=0');
    expect(tooSmall.status).toBe(400);

    const first = await listRepositories('?limit=1');
    expect(first.status).toBe(200);
    const cursor = ((await first.json()) as ListBody).meta.nextCursor;
    expect(cursor).toBeTruthy();

    const tampered = `${cursor?.startsWith('A') === true ? 'B' : 'A'}${cursor?.slice(1) ?? ''}`;
    const response = await listRepositories(`?limit=1&cursor=${encodeURIComponent(tampered)}`);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { type: string };
    expect(body.type).toContain('invalid-cursor');

    const garbage = await listRepositories('?cursor=not-a-real-cursor');
    expect(garbage.status).toBe(400);
  }, 30_000);

  it('signs the cursor with the same HMAC-SHA256 base64url bytes as before', async () => {
    for (let index = 0; index < 2; index += 1) {
      await seedRepository(`signed${index}`, 'repo', [
        {
          status: 'completed',
          completedAt: new Date(Date.UTC(2026, 0, 3, 0, 0, index)),
        },
      ]);
    }

    const first = await listRepositories('?limit=1');
    expect(first.status).toBe(200);
    const cursor = ((await first.json()) as ListBody).meta.nextCursor;
    expect(cursor).toBeTruthy();

    const [payload, signature] = (cursor ?? '').split('.');
    const expected = createHmac('sha256', SECRET)
      .update(`repository-list-cursor:${payload ?? ''}`)
      .digest('base64url');
    expect(signature).toBe(expected);

    const next = await listRepositories(`?limit=1&cursor=${encodeURIComponent(cursor ?? '')}`);
    expect(next.status).toBe(200);
  }, 30_000);
});

describe('GET /repositories/:owner/:repo', () => {
  it('returns live metadata and a null analysis before anything is analyzed', async () => {
    const response = await app.handle(request('/api/v1/repositories/mock/gitg'));
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      data: {
        repository: {
          owner: string;
          repo: string;
          fullName: string;
          private: boolean;
          stars: number;
          language: string | null;
        };
        latestAnalysis: unknown;
      };
      meta: { requestId: string };
    };

    expect(body.data.repository.owner).toBe('mock');
    expect(body.data.repository.repo).toBe('gitg');
    expect(body.data.repository.fullName).toBe('mock/gitg');
    expect(body.data.repository.private).toBe(false);
    expect(body.data.repository.stars).toBe(128);
    expect(body.data.repository.language).toBe('TypeScript');
    expect(body.data.latestAnalysis).toBeNull();
  }, 30_000);

  it('returns the latest completed analysis for the default branch only', async () => {
    const mainId = await analyze('mock/gitg');
    const main = await waitForAnalysisCompletion(app, mainId);

    const developId = await analyze('mock/gitg', 'develop');
    const develop = await waitForAnalysisCompletion(app, developId);
    expect(develop.commitSha).not.toBe(main.commitSha);

    const response = await app.handle(request('/api/v1/repositories/mock/gitg'));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        repository: { defaultBranch: string };
        latestAnalysis: {
          id: string;
          ref: string;
          commitSha: string;
          completedAt: string;
        } | null;
      };
    };

    expect(body.data.repository.defaultBranch).toBe('main');
    expect(body.data.latestAnalysis?.id).toBe(mainId);
    expect(body.data.latestAnalysis?.commitSha).toBe(String(main.commitSha));
    expect(body.data.latestAnalysis?.ref).toBe('main');
    expect(typeof body.data.latestAnalysis?.completedAt).toBe('string');

    for (const [saved, id] of [
      ['latest', mainId],
      [String(main.commitSha).slice(0, 7), mainId],
      [String(develop.commitSha), developId],
      ['f00bad1234567', null],
    ] as const) {
      const response = await app.handle(request(`/api/v1/repositories/mock/gitg?saved=${saved}`));
      expect(response.status).toBe(200);
      const detail = (await response.json()) as { data: { latestAnalysis: { id: string } | null } };
      expect(detail.data.latestAnalysis?.id ?? null).toBe(id);
    }
    const invalid = await app.handle(request('/api/v1/repositories/mock/gitg?saved=not-a-sha'));
    expect(invalid.status).toBe(400);
  }, 60_000);

  it('falls back to the newest saved revision with saved=latest when default branch has none', async () => {
    const developId = await analyze('mock/gitg', 'develop');
    await waitForAnalysisCompletion(app, developId);

    const defaultDetail = await app.handle(request('/api/v1/repositories/mock/gitg'));
    expect(defaultDetail.status).toBe(200);
    expect(
      ((await defaultDetail.json()) as { data: { latestAnalysis: unknown } }).data.latestAnalysis,
    ).toBeNull();

    const savedDetail = await app.handle(request('/api/v1/repositories/mock/gitg?saved=latest'));
    expect(savedDetail.status).toBe(200);
    expect(
      ((await savedDetail.json()) as { data: { latestAnalysis: { id: string } | null } }).data
        .latestAnalysis?.id,
    ).toBe(developId);
  }, 60_000);

  it('returns 409 on ambiguous saved SHA prefixes and ignores older analyzer versions', async () => {
    const seeded = await seedRepository('mock', 'gitg', [
      {
        status: 'completed',
        completedAt: new Date(Date.UTC(2026, 0, 1)),
        commitSha: 'deadbee1'.padEnd(40, '0'),
      },
      {
        status: 'completed',
        completedAt: new Date(Date.UTC(2026, 0, 2)),
        commitSha: 'deadbee2'.padEnd(40, '0'),
      },
    ]);
    await database.pool.query(
      `INSERT INTO analyses
         (repository_id, commit_sha, ref, scope, analyzer_version, status, stage, progress, completed_at)
       VALUES ($1, $2, 'main', 'public', $3, 'completed', 'analysis.completed', 100, $4)`,
      [
        seeded.repositoryId,
        'cafe0001'.padEnd(40, '0'),
        ANALYZER_VERSION - 1,
        new Date(Date.UTC(2026, 0, 3)),
      ],
    );

    const conflict = await app.handle(request('/api/v1/repositories/mock/gitg?saved=deadbee'));
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get('content-type')).toBe('application/problem+json');
    const conflictBody = (await conflict.json()) as { type: string; status: number };
    expect(conflictBody.status).toBe(409);
    expect(conflictBody.type).toContain('commit-prefix-ambiguous');

    const staleVersion = await app.handle(request('/api/v1/repositories/mock/gitg?saved=cafe000'));
    expect(staleVersion.status).toBe(200);
    expect(
      ((await staleVersion.json()) as { data: { latestAnalysis: unknown } }).data.latestAnalysis,
    ).toBeNull();
  }, 30_000);

  it('follows a default branch that moved to a commit stored under another name', async () => {
    const head = await mockHead();
    const before = '1'.repeat(40);
    // The commit can have been analyzed after the one `main` was at, or before it.
    for (const [ref, day] of [
      [head, '2026-02-01'],
      ['develop', '2025-12-01'],
    ] as const) {
      await database.pool.query('TRUNCATE TABLE analyses, repositories CASCADE');
      await seedRepository('mock', 'gitg', [
        { status: 'completed', commitSha: before, completedAt: new Date('2026-01-01') },
        { status: 'completed', ref, commitSha: head, completedAt: new Date(day) },
      ]);
      // Picking `main` only reads its stored commit; then the way back leads there too.
      for (const query of [`?saved=${head}`, '?saved=latest', '']) {
        const response = await app.handle(request(`/api/v1/repositories/mock/gitg${query}`));
        const body = (await response.json()) as { data: { latestAnalysis: unknown } };
        expect(body.data.latestAnalysis).toMatchObject({ commitSha: head, ref: 'main' });
      }
    }
  }, 30_000);

  it('lists and keeps the commit of the default branch, although another one was analyzed later', async () => {
    const head = await mockHead();
    const { analysisIds } = await seedRepository('mock', 'gitg', [
      { status: 'completed', ref: 'develop', commitSha: head, completedAt: new Date('2025-12-01') },
      { status: 'completed', commitSha: '1'.repeat(40), completedAt: new Date('2026-01-01') },
      ...[2, 3, 4, 5, 6].map((day) => ({
        status: 'completed' as const,
        ref: `v${day}`,
        commitSha: String(day).repeat(40),
        completedAt: new Date(Date.UTC(2026, 1, day)),
      })),
    ]);
    // A visit notices that `main` has moved to the commit of `develop`.
    await app.handle(request('/api/v1/repositories/mock/gitg'));
    // Opening something else afterwards must not forget where `main` is.
    await waitForAnalysisCompletion(app, await analyze('mock/gitg', 'develop'));

    const listed = (await (await listRepositories()).json()) as ListBody;
    expect(listed.data[0]?.latestAnalysis).toMatchObject({ commitSha: head, ref: 'main' });

    await analysisService.runCleanup();
    const stored = await database.pool.query<{ id: string }>('SELECT id FROM analyses');
    const ids = stored.rows.map(({ id }) => id);
    expect(ids).toContain(analysisIds[0] ?? '');
    expect(ids).not.toContain(analysisIds[1] ?? '');
  }, 60_000);

  it('lists a new result of the default branch before anybody visits it', async () => {
    const before = '1'.repeat(40);
    await seedRepository(
      'mock',
      'gitg',
      [{ status: 'completed', commitSha: before, completedAt: new Date('2026-01-01') }],
      { metadata: { defaultSha: before } },
    );
    const { commitSha } = await waitForAnalysisCompletion(app, await analyze('mock/gitg', 'main'));
    const listed = (await (await listRepositories()).json()) as ListBody;
    expect(listed.data[0]?.latestAnalysis.commitSha).toBe(String(commitSha));
    expect(commitSha).not.toBe(before);
  }, 30_000);

  it('leaves the name of a result that an older analyzer made', async () => {
    const head = await mockHead();
    const { analysisIds } = await seedRepository('mock', 'gitg', [
      { status: 'completed', ref: 'v1', commitSha: head, completedAt: new Date('2026-02-01') },
    ]);
    await database.pool.query('UPDATE analyses SET analyzer_version = $1', [ANALYZER_VERSION - 1]);

    // Nobody can open it, so as `main` it would only take the place of one that opens.
    const response = await app.handle(request('/api/v1/repositories/mock/gitg?saved=latest'));
    const body = (await response.json()) as { data: { latestAnalysis: unknown } };
    expect(body.data.latestAnalysis).toBeNull();
    const stored = await database.pool.query<{ id: string; ref: string }>(
      'SELECT id, ref FROM analyses',
    );
    expect(stored.rows).toEqual([{ id: analysisIds[0] ?? '', ref: 'v1' }]);
  }, 30_000);

  it('counts a commit opened by its tag as the default branch', async () => {
    const id = await analyze('mock/gitg', 'v1.0.0');
    await waitForAnalysisCompletion(app, id);
    const latest = async (): Promise<unknown> => {
      const response = await app.handle(request('/api/v1/repositories/mock/gitg'));
      return ((await response.json()) as { data: { latestAnalysis: unknown } }).data.latestAnalysis;
    };
    expect(await analyze('mock/gitg', 'main')).toBe(id);
    // Before anybody reads the `Repository`, which names it too.
    const stored = await database.pool.query<{ ref: string }>('SELECT ref FROM analyses');
    expect(stored.rows).toEqual([{ ref: 'main' }]);
    expect(await latest()).toMatchObject({ id, ref: 'main' });

    // The other way around the name of the default branch stays.
    expect(await analyze('mock/gitg', 'v1.0.0')).toBe(id);
    expect(await latest()).toMatchObject({ id, ref: 'main' });
  }, 30_000);

  it('returns 404 REPO_NOT_FOUND for an unknown repository', async () => {
    const response = await app.handle(request('/api/v1/repositories/acme/missing'));
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');

    const body = (await response.json()) as { type: string; title: string; status: number };
    expect(body.status).toBe(404);
    expect(body.type).toContain('repository-not-found');
    expect(body.title).toBe('Repository Not Found');
  }, 30_000);

  it('clears a stale private flag when GitHub now reports the repository as public', async () => {
    await seedRepository(
      'mock',
      'gitg',
      [{ status: 'completed', completedAt: new Date('2026-04-04T00:00:00.000Z') }],
      { private: true },
    );

    const beforeList = (await (await listRepositories()).json()) as ListBody;
    expect(beforeList.data).toHaveLength(0);

    const detail = await app.handle(request('/api/v1/repositories/mock/gitg'));
    expect(detail.status).toBe(200);

    const afterList = (await (await listRepositories()).json()) as ListBody;
    expect(afterList.data.map((item) => `${item.owner}/${item.name}`)).toEqual(['mock/gitg']);
  }, 30_000);
});

describe('OpenAPI', () => {
  it('documents the repository list and detail routes', async () => {
    const response = await app.handle(request('/openapi/json'));
    expect(response.status).toBe(200);

    const spec = (await response.json()) as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };

    const listOperation = spec.paths['/api/v1/repositories']?.get;
    expect(listOperation).toBeDefined();
    expect(listOperation?.responses).toHaveProperty('200');
    expect(listOperation?.responses).toHaveProperty('400');

    const detailOperation = spec.paths['/api/v1/repositories/{owner}/{repo}']?.get;
    expect(detailOperation).toBeDefined();
    expect(detailOperation?.responses).toHaveProperty('200');
    expect(detailOperation?.responses).toHaveProperty('404');
    expect(detailOperation?.responses).toHaveProperty('409');

    const notFound = detailOperation?.responses['404'] as
      | { content?: Record<string, unknown> }
      | undefined;
    expect(notFound?.content?.['application/problem+json']).toBeDefined();
  }, 30_000);
});
