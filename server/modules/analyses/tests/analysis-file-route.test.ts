import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { ApiProblemError } from '@server/lib/http/problem';
import { createLogger } from '@server/lib/logger';
import { type AnalysisService, createAnalysisService } from '@server/modules/analyses';
import {
  createRepositoryService,
  type RepositoryFileQuery,
  type RepositoryService,
} from '@server/modules/repositories';
import {
  captureLogs,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import { PgBoss } from 'pg-boss';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'analysis-file-hmac-secret-at-least-32-chars';
const ENCRYPTION_KEY = 'analysis-file-encryption-key-at-least-32-chars';
/** Shaped like a real token, so the log redaction is tested as it runs in production. */
const fakeToken = (): string => `ghp_${crypto.randomUUID().replaceAll('-', '')}`;
const OWNER_TOKEN = fakeToken();
const OTHER_TOKEN = fakeToken();
const NOT_FOUND = 'https://gitg.xyz/problems/repository-not-found';

const env = parseEnv({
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
});

let isPrivate = false;
const fileQueries: RepositoryFileQuery[] = [];
const logs = captureLogs();
const queueName = `analysis_file_${crypto.randomUUID()}`;
let database: Database;
let service: AnalysisService;
let app: ReturnType<typeof createApp>;

/** `mock/gitg` with a switchable visibility, two files GitHub would omit, and one that fails. */
function wrap(base: RepositoryService): RepositoryService {
  return {
    getSnapshot: (query) => base.getSnapshot(query),
    listRevisions: (query) => base.listRevisions(query),
    getPullRequest() {
      throw new Error('pull requests are not used by file route tests');
    },
    compareRevisions() {
      throw new Error('changes are not used by file route tests');
    },
    async getFile(query) {
      fileQueries.push(query);
      if (query.path === 'fails.ts') {
        throw new ApiProblemError(502, 'GitHub is temporarily unavailable.', {
          cause: new Error(`upstream said ${query.token}`),
        });
      }
      const omitted = { 'image.png': 'binary', 'huge.ts': 'too_large' } as const;
      const omittedReason = omitted[query.path as keyof typeof omitted];
      if (omittedReason === undefined) return base.getFile(query);
      const real = await base.getFile({ ...query, path: 'src/App.tsx' });
      const isBinary = omittedReason === 'binary';
      return {
        ...real,
        file: { ...real.file, path: query.path, content: null, isBinary, omittedReason },
      };
    },
    async resolveRepository(query) {
      if (isPrivate && query.token === undefined) throw new ApiProblemError(404, 'Not found.');
      const resolution = await base.resolveRepository(query);
      return { ...resolution, repository: { ...resolution.repository, private: isPrivate } };
    },
  };
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);
  const logger = createLogger({ level: 'debug', destination: logs.destination });
  database = createDatabase(TEST_DATABASE_URL, { logger });
  await database.db.execute(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );
  const repositoryService = wrap(
    createRepositoryService({ hmacSecret: SECRET, logger, enableMockScenarios: true }),
  );
  service = createAnalysisService({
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
  await service.start();
  app = createApp({
    env,
    logger,
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    repositoryService,
    analysisService: service,
  });
}, 60_000);

beforeEach(() => {
  isPrivate = false;
  fileQueries.length = 0;
});

afterAll(async () => {
  await service.stop().catch(() => undefined);
  const boss = new PgBoss(TEST_DATABASE_URL);
  await boss.start().catch(() => undefined);
  await boss.deleteQueue(queueName).catch(() => undefined);
  await boss.stop({ graceful: false }).catch(() => undefined);
  await database.close().catch(() => undefined);
});

function handle(path: string, token?: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token !== undefined) headers.set('x-github-token', token);
  return app.handle(new Request(`http://localhost/api/v1${path}`, { ...init, headers }));
}

const readFile = (id: string, path: string, token?: string): Promise<Response> =>
  handle(`/analyses/${id}/file?path=${encodeURIComponent(path)}`, token);

async function analyze(options: { ref?: string; token?: string } = {}): Promise<string> {
  const response = await handle('/repositories/mock/gitg/analyze', options.token, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(options.ref === undefined ? {} : { ref: options.ref }),
  });
  const body = (await response.json()) as { data: { analysisId?: string; id?: string } };
  const id = body.data.analysisId ?? body.data.id;
  if (id === undefined) throw new Error('response did not include an analysis id');
  await waitForAnalysisCompletion(
    app,
    id,
    options.token !== undefined ? { token: options.token } : {},
  );
  return id;
}

interface FileBody {
  readonly data: {
    readonly analysisId: string;
    readonly commitSha: string;
    readonly file: { path: string; content: string | null; omittedReason?: string };
  };
}

describe('GET /analyses/:id/file', () => {
  it('serves a file at the analysed commit, never at the branch the analysis was asked for', async () => {
    const id = await analyze({ ref: 'develop' });

    const response = await readFile(id, 'docs/develop.md');

    expect(response.status).toBe(200);
    const { data } = (await response.json()) as FileBody;
    expect(data.analysisId).toBe(id);
    expect(data.file.path).toBe('docs/develop.md');
    expect(data.file.content).toContain('Branch-specific documentation');
    expect(data.commitSha).toMatch(/^[0-9a-f]{40}$/);
    // The branch may have moved, so only the stored commit may be asked for.
    expect(fileQueries.map((query) => query.ref)).toEqual([data.commitSha]);
    // Anonymous reads must be checked again: the repository can turn private.
    expect(response.headers.get('cache-control')).toBe('public, no-cache');
    expect(response.headers.get('vary')).toContain('x-github-token');

    const onMain = await readFile(await analyze(), 'docs/develop.md');
    expect(onMain.status).toBe(404);
  });

  it('says why a binary or an oversized file has no text', async () => {
    const id = await analyze();

    for (const [path, reason] of [
      ['image.png', 'binary'],
      ['huge.ts', 'too_large'],
    ] as const) {
      const response = await readFile(id, path);
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as FileBody;
      expect(data.file.content).toBeNull();
      expect(data.file.omittedReason).toBe(reason);
    }
  });

  it('reads a private repository only for the token that analysed it', async () => {
    isPrivate = true;
    const id = await analyze({ token: OWNER_TOKEN });

    for (const token of [undefined, OTHER_TOKEN]) {
      const refused = await readFile(id, 'src/App.tsx', token);
      expect(refused.status).toBe(404);
      expect(((await refused.json()) as { type: string }).type).toBe(NOT_FOUND);
      expect(refused.headers.get('vary')).toContain('x-github-token');
    }
    // Refused before GitHub is asked, with the caller's token or the server's own.
    expect(fileQueries).toEqual([]);

    const owner = await readFile(id, 'src/App.tsx', OWNER_TOKEN);
    expect(owner.status).toBe(200);
    expect(((await owner.json()) as FileBody).data.file.content).toContain('export function App');
    expect(owner.headers.get('cache-control')).toBe('private, no-store');
    expect(fileQueries.map((query) => query.token)).toEqual([OWNER_TOKEN]);
  });

  it('keeps the token and the upstream failure out of errors and logs', async () => {
    isPrivate = true;
    const id = await analyze({ token: OWNER_TOKEN });

    const response = await readFile(id, 'fails.ts', OWNER_TOKEN);

    expect(response.status).toBe(502);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).not.toContain(OWNER_TOKEN);
    const logged = JSON.stringify(logs.entries());
    expect(logged).toContain('/api/v1');
    expect(logged).not.toContain(OWNER_TOKEN);
  });

  it('rejects an unsafe or missing path and an unknown analysis', async () => {
    const id = await analyze();

    expect((await readFile(id, '../etc/passwd')).status).toBe(400);
    expect((await handle(`/analyses/${id}/file`)).status).toBe(400);
    expect((await readFile('not-a-uuid', 'src/App.tsx')).status).toBe(400);
    expect(fileQueries).toEqual([]);
    expect((await readFile(id, 'src/missing.ts')).status).toBe(404);

    const unknown = await readFile(crypto.randomUUID(), 'src/App.tsx');
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('cache-control')).not.toBe('public, no-cache');
    expect(((await unknown.json()) as { type: string }).type).toBe(NOT_FOUND);
  });

  it('logs whether the archive had to be downloaded for the file', async () => {
    const id = await analyze();
    await readFile(id, 'src/App.tsx');
    await readFile(id, 'src/main.tsx');

    const sources = logs
      .entries()
      .filter((entry) => entry.msg === 'read repository file')
      .map((entry) => entry.source);
    expect(sources).toContain('download');
    expect(sources.at(-1)).toBe('memory');
  });
});
