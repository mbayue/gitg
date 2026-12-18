import { beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import {
  createDatabase,
  createDatabaseHealthCheck,
  type DatabaseHealth,
  runMigrations,
} from '@server/db';
import { createLogger } from '@server/lib/logger';
import { resolveTestDatabaseUrl } from '@server/test-helpers';
import type { Logger } from 'pino';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'silent',
  RATE_LIMIT_MAX: '1000',
} as const;

const healthy = (): Promise<DatabaseHealth> =>
  Promise.resolve({ ok: true, database: 'ok', pgvector: true });

const unavailable: DatabaseHealth = {
  ok: false,
  database: 'error',
  pgvector: false,
  reason: 'PostgreSQL is unreachable',
};

let logger: Logger;

beforeAll(async () => {
  logger = createLogger({ level: 'silent' });
  await runMigrations(TEST_DATABASE_URL);
});

describe('GET /api/v1/health', () => {
  it('returns 200 with a success envelope against live migrated gitg_test', async () => {
    const database = createDatabase(TEST_DATABASE_URL);
    const env = parseEnv(BASE_ENV);
    const now = 1_700_000_000_000;
    const app = createApp({
      env,
      logger,
      now: () => now,
      checkHealth: createDatabaseHealthCheck(database),
    });

    try {
      const response = await app.handle(new Request('http://localhost/api/v1/health'));

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');

      const requestId = response.headers.get('x-request-id') ?? '';
      expect(requestId.length).toBeGreaterThan(0);

      const body = (await response.json()) as {
        data: { status: string; database: string; pgvector: boolean; timestamp: string };
        meta: { requestId: string };
      };

      expect(body.data).toEqual({
        status: 'ok',
        database: 'ok',
        pgvector: true,
        timestamp: new Date(now).toISOString(),
      });
      expect(body.meta.requestId).toBe(requestId);
    } finally {
      await database.close();
    }
  });

  it('returns 503 problem details for an injected degraded readiness check', async () => {
    const env = parseEnv(BASE_ENV);
    const app = createApp({ env, logger, checkHealth: () => Promise.resolve(unavailable) });

    const response = await app.handle(new Request('http://localhost/api/v1/health'));

    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toBe('application/problem+json');

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      status: 503,
      title: 'Service Unavailable',
      instance: '/api/v1/health',
      requestId: expect.any(String),
    });
  });

  it('returns 503 without leaking credentials when PostgreSQL is unreachable', async () => {
    const secret = 'sup3r-s3cret-pw';
    const database = createDatabase(`postgresql://gitg:${secret}@127.0.0.1:59999/gitg_test`);
    const env = parseEnv(BASE_ENV);
    const app = createApp({
      env,
      logger,
      checkHealth: createDatabaseHealthCheck(database),
    });

    try {
      const response = await app.handle(new Request('http://localhost/api/v1/health'));

      expect(response.status).toBe(503);
      expect(response.headers.get('content-type')).toBe('application/problem+json');

      const raw = await response.text();
      expect(raw).not.toContain(secret);
      expect(raw).not.toContain('127.0.0.1');
      expect(raw).not.toContain('59999');
      expect(raw).not.toContain('postgresql://');
      expect(raw).not.toContain('    at ');
    } finally {
      await database.close();
    }
  });
});

describe('OpenAPI documentation', () => {
  it('serves a valid OpenAPI 3.1 JSON spec documenting /api/v1/health from Zod v4', async () => {
    const env = parseEnv(BASE_ENV);
    const app = createApp({ env, logger, checkHealth: healthy });

    const response = await app.handle(new Request('http://localhost/openapi/json'));

    expect(response.status).toBe(200);
    const spec = (await response.json()) as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
    };

    expect(spec.openapi).toMatch(/^3\.1\.\d+$/);

    const operation = spec.paths['/api/v1/health']?.get;
    expect(operation).toBeDefined();

    const responses = (
      operation as {
        responses: Record<
          string,
          { description?: string; content: Record<string, { schema: unknown }> }
        >;
      }
    ).responses;
    expect(responses).toBeDefined();

    const successSchema = responses['200']?.content['application/json']?.schema;
    expect(successSchema).toBeDefined();
    const serializedSuccess = JSON.stringify(successSchema);
    expect(serializedSuccess).toContain('pgvector');
    expect(serializedSuccess).toContain('timestamp');

    const problemResponse = responses['503'];
    expect(problemResponse).toBeDefined();
    expect(problemResponse?.description).toContain('problem+json');

    const problemSchema = problemResponse?.content['application/problem+json']?.schema;
    expect(problemSchema).toBeDefined();
    const serializedProblem = JSON.stringify(problemSchema);
    expect(serializedProblem).toContain('requestId');
    expect(serializedProblem).toContain('instance');

    // The wire response is application/problem+json, so the spec must not
    // document the 503 under the default application/json content type.
    expect(problemResponse?.content['application/json']).toBeUndefined();
  });

  it('serves the interactive Scalar documentation at /openapi', async () => {
    const env = parseEnv(BASE_ENV);
    const app = createApp({ env, logger, checkHealth: healthy });

    const response = await app.handle(new Request('http://localhost/openapi'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const html = await response.text();
    expect(html.toLowerCase()).toContain('scalar');
  });

  it('marks /api routes with X-Robots-Tag: noindex, nofollow and keeps /sitemap.xml out of OpenAPI', async () => {
    const env = parseEnv(BASE_ENV);
    const app = createApp({ env, logger, checkHealth: healthy });

    const api = await app.handle(new Request('http://localhost/api/v1/health'));
    expect(api.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const spec = await app.handle(new Request('http://localhost/openapi/json'));
    const document = (await spec.json()) as { paths: Record<string, unknown> };
    expect(Object.keys(document.paths)).not.toContain('/sitemap.xml');

    const sitemap = await app.handle(new Request('http://localhost/sitemap.xml'));
    expect(sitemap.status).toBe(200);
    expect(sitemap.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(sitemap.headers.get('x-robots-tag')).toBeNull();
  });
});

describe('conditional static serving', () => {
  it('serves a static asset without shadowing API or OpenAPI routes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gitg-static-'));
    await writeFile(join(dir, 'hello.txt'), 'hello-static');

    try {
      const env = parseEnv(BASE_ENV);
      const app = createApp({ env, logger, checkHealth: healthy, staticDir: dir });
      await app.modules;

      const asset = await app.handle(new Request('http://localhost/hello.txt'));
      expect(asset.status).toBe(200);
      expect(await asset.text()).toBe('hello-static');

      const health = await app.handle(new Request('http://localhost/api/v1/health'));
      expect(health.status).toBe(200);
      expect(health.headers.get('content-type')).toContain('application/json');

      const spec = await app.handle(new Request('http://localhost/openapi/json'));
      expect(spec.status).toBe(200);
      const document = (await spec.json()) as { openapi: string; paths: Record<string, unknown> };
      expect(document.openapi).toMatch(/^3\.1\./);
      expect(document.paths['/api/v1/health']).toBeDefined();
      expect(Object.keys(document.paths)).not.toContain('/hello.txt');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('boots cleanly and keeps serving the API when staticDir does not exist', async () => {
    const env = parseEnv(BASE_ENV);
    const app = createApp({
      env,
      logger,
      checkHealth: healthy,
      staticDir: join(tmpdir(), `gitg-missing-${Date.now()}`),
    });

    const response = await app.handle(new Request('http://localhost/api/v1/health'));
    expect(response.status).toBe(200);
  });
});
