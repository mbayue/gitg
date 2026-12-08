import { describe, expect, it } from 'bun:test';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { ApiProblemError } from '@server/lib/http/problem';
import { createLogger } from '@server/lib/logger';
import type { RepositoryService } from '@server/modules/repositories';
import { captureLogs } from '@server/test-helpers';
import type { Logger } from 'pino';
import { z } from 'zod';

interface TestAppOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly logger?: Logger;
  readonly now?: () => number;
  readonly trustProxy?: boolean;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://gitg:gitg@localhost:5432/gitg_test',
  CORS_ORIGINS: 'http://allowed.test,http://second.test',
  LOG_LEVEL: 'debug',
} as const;

const healthy = () =>
  Promise.resolve({ ok: true as const, database: 'ok' as const, pgvector: true });

function createTestApp(options: TestAppOptions = {}) {
  const env = parseEnv({ ...BASE_ENV, ...options.env });
  const logs = captureLogs();
  const logger =
    options.logger ?? createLogger({ level: env.LOG_LEVEL, destination: logs.destination });
  const app = createApp({
    env,
    logger,
    now: options.now,
    trustProxy: options.trustProxy,
    checkHealth: healthy,
  });

  return { app, env, logs };
}

describe('GET /api/v1', () => {
  it('wraps the payload in a success envelope and generates a request id', async () => {
    const { app } = createTestApp();

    const response = await app.handle(new Request('http://localhost/api/v1'));

    expect(response.status).toBe(200);
    const requestId = response.headers.get('x-request-id') ?? '';
    expect(requestId).toMatch(UUID_V4);

    const body = (await response.json()) as {
      data: { name: string; apiVersion: string };
      meta: { requestId: string };
    };
    expect(body.data).toEqual({ name: 'gitg', apiVersion: 'v1' });
    expect(body.meta).toEqual({ requestId });
  });

  it('propagates a valid incoming x-request-id', async () => {
    const { app } = createTestApp();

    const response = await app.handle(
      new Request('http://localhost/api/v1', {
        headers: { 'x-request-id': 'caller-supplied-id' },
      }),
    );

    expect(response.headers.get('x-request-id')).toBe('caller-supplied-id');
    const body = (await response.json()) as { meta: { requestId: string } };
    expect(body.meta.requestId).toBe('caller-supplied-id');
  });

  it('publishes a Zod v4 response schema for the route in /openapi/json', async () => {
    const { app } = createTestApp();

    const response = await app.handle(new Request('http://localhost/openapi/json'));
    expect(response.status).toBe(200);

    const spec = (await response.json()) as {
      paths: Record<
        string,
        { get?: { responses: Record<string, { content: Record<string, { schema: unknown }> }> } }
      >;
    };
    const schema =
      spec.paths['/api/v1/']?.get?.responses['200']?.content['application/json']?.schema;

    expect(schema).toBeDefined();
    const serialized = JSON.stringify(schema);
    expect(serialized).toContain('apiVersion');
    expect(serialized).toContain('requestId');
  });
});

describe('RFC 9457 problem details', () => {
  it('returns 404 application/problem+json for an unknown route', async () => {
    const { app } = createTestApp();

    const response = await app.handle(
      new Request('http://localhost/api/v1/missing', {
        headers: { 'x-request-id': 'unknown-route-1' },
      }),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('x-request-id')).toBe('unknown-route-1');

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      detail: expect.any(String),
      instance: '/api/v1/missing',
      requestId: 'unknown-route-1',
    });
  });

  it('generates an x-request-id on error responses when omitted', async () => {
    const { app } = createTestApp();

    const response = await app.handle(new Request('http://localhost/api/v1/missing'));

    const requestId = response.headers.get('x-request-id') ?? '';
    expect(requestId).toMatch(UUID_V4);
    const body = (await response.json()) as { requestId: string };
    expect(body.requestId).toBe(requestId);
  });

  it('replaces an invalid incoming x-request-id with a generated uuid', async () => {
    const { app } = createTestApp();

    const response = await app.handle(
      new Request('http://localhost/api/v1', {
        headers: { 'x-request-id': 'invalid request id with spaces' },
      }),
    );

    const requestId = response.headers.get('x-request-id') ?? '';
    expect(requestId).toMatch(UUID_V4);
    expect(requestId).not.toBe('invalid request id with spaces');
    const body = (await response.json()) as { meta: { requestId: string } };
    expect(body.meta.requestId).toBe(requestId);
  });

  it('maps Zod v4 validation failures to 400 with problem details', async () => {
    const { app } = createTestApp();
    const appWithRoute = app.post('/api/v1/__test__/validation', () => ({ ok: true }), {
      body: z.object({ name: z.string().min(2) }),
    });

    const response = await appWithRoute.handle(
      new Request('http://localhost/api/v1/__test__/validation', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': 'validation-1',
        },
        body: JSON.stringify({ name: 'a' }),
      }),
    );

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('x-request-id')).toBe('validation-1');

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: expect.any(String),
      instance: '/api/v1/__test__/validation',
      requestId: 'validation-1',
    });
    expect(body.errors).toEqual([{ path: 'name', message: expect.any(String) }]);
  });
});

describe('rate limiting', () => {
  it('returns 429 problem details with retry metadata after the quota is exhausted', async () => {
    const { app } = createTestApp({
      env: { RATE_LIMIT_MAX: '2', RATE_LIMIT_WINDOW_MS: '60000' },
      now: () => 1_000_000,
    });

    const first = await app.handle(new Request('http://localhost/api/v1'));
    const second = await app.handle(new Request('http://localhost/api/v1'));
    const third = await app.handle(
      new Request('http://localhost/api/v1', { headers: { 'x-request-id': 'limited-1' } }),
    );

    expect(first.status).toBe(200);
    expect(first.headers.get('ratelimit-limit')).toBe('2');
    expect(first.headers.get('ratelimit-remaining')).toBe('1');
    expect(second.status).toBe(200);
    expect(second.headers.get('ratelimit-remaining')).toBe('0');
    expect(third.status).toBe(429);
    expect(third.headers.get('content-type')).toBe('application/problem+json');
    expect(third.headers.get('retry-after')).toBe('60');
    expect(third.headers.get('ratelimit-limit')).toBe('2');
    expect(third.headers.get('ratelimit-remaining')).toBe('0');
    expect(third.headers.get('x-request-id')).toBe('limited-1');

    const body = (await third.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      type: 'about:blank',
      title: 'Too Many Requests',
      status: 429,
      detail: expect.any(String),
      instance: '/api/v1',
      requestId: 'limited-1',
    });
  });

  it('keeps rate-limit state isolated per app instance', async () => {
    const options = {
      env: { RATE_LIMIT_MAX: '1', RATE_LIMIT_WINDOW_MS: '60000' },
      now: () => 5_000,
    } as const;
    const firstApp = createTestApp(options).app;
    const secondApp = createTestApp(options).app;

    expect((await firstApp.handle(new Request('http://localhost/api/v1'))).status).toBe(200);
    expect((await firstApp.handle(new Request('http://localhost/api/v1'))).status).toBe(429);
    expect((await secondApp.handle(new Request('http://localhost/api/v1'))).status).toBe(200);
  });

  it('keeps the CORS allowlist header on 429 responses for allowed origins', async () => {
    const { app } = createTestApp({
      env: { RATE_LIMIT_MAX: '1', RATE_LIMIT_WINDOW_MS: '60000' },
      now: () => 2_000_000,
    });

    const allowed = await app.handle(
      new Request('http://localhost/api/v1', { headers: { origin: 'http://allowed.test' } }),
    );
    expect(allowed.status).toBe(200);

    const limited = await app.handle(
      new Request('http://localhost/api/v1', { headers: { origin: 'http://allowed.test' } }),
    );

    expect(limited.status).toBe(429);
    expect(limited.headers.get('content-type')).toBe('application/problem+json');
    expect(limited.headers.get('access-control-allow-origin')).toBe('http://allowed.test');
    expect(limited.headers.get('retry-after')).toBe('60');
  });

  it('threads trustProxy into quota identity', async () => {
    const options = {
      env: { RATE_LIMIT_MAX: '1', RATE_LIMIT_WINDOW_MS: '60000' },
      now: () => 9_000,
    } as const;

    // With trustProxy, each forwarded client IP gets its own quota.
    const trusting = createTestApp({ ...options, trustProxy: true }).app;
    const one = await trusting.handle(
      new Request('http://localhost/api/v1', { headers: { 'x-forwarded-for': '1.1.1.1' } }),
    );
    const two = await trusting.handle(
      new Request('http://localhost/api/v1', { headers: { 'x-forwarded-for': '2.2.2.2' } }),
    );
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);

    // Without trustProxy, spoofed header values are ignored and share one quota.
    const ignoring = createTestApp(options).app;
    const three = await ignoring.handle(
      new Request('http://localhost/api/v1', { headers: { 'x-forwarded-for': '3.3.3.3' } }),
    );
    const four = await ignoring.handle(
      new Request('http://localhost/api/v1', { headers: { 'x-forwarded-for': '4.4.4.4' } }),
    );
    expect(three.status).toBe(200);
    expect(four.status).toBe(429);
  });
});

describe('request logging', () => {
  it('logs request completion with method, path, status, durationMs and requestId', async () => {
    const { app, logs } = createTestApp();

    await app.handle(
      new Request('http://localhost/api/v1', { headers: { 'x-request-id': 'log-1' } }),
    );

    const entry = logs.entries().find((candidate) => candidate.msg === 'request completed');
    expect(entry).toMatchObject({
      level: 'info',
      method: 'GET',
      path: '/api/v1',
      status: 200,
      requestId: 'log-1',
    });
    expect(typeof entry?.durationMs).toBe('number');
  });

  it('logs the numeric code for a named set.status string', async () => {
    const { app, logs } = createTestApp();
    const appWithRoute = app.get('/api/v1/__test__/accepted', ({ set }) => {
      set.status = 'Accepted';
      return { ok: true };
    });

    const response = await appWithRoute.handle(
      new Request('http://localhost/api/v1/__test__/accepted', {
        headers: { 'x-request-id': 'accepted-1' },
      }),
    );
    expect(response.status).toBe(202);

    const entry = logs
      .entries()
      .find(
        (candidate) =>
          candidate.msg === 'request completed' && candidate.requestId === 'accepted-1',
      );
    expect(entry).toMatchObject({
      level: 'info',
      method: 'GET',
      path: '/api/v1/__test__/accepted',
      status: 202,
      requestId: 'accepted-1',
    });
  });
});

describe('unexpected errors', () => {
  it('returns a sanitized 500 problem and logs structured diagnostics server-side', async () => {
    const { app, logs } = createTestApp();
    const secret = 'postgres://gitg:super-secret-password@localhost:5432/gitg';
    const appWithRoute = app.get('/api/v1/__test__/explode', () => {
      throw new Error(`database connection failed: ${secret}`);
    });

    const response = await appWithRoute.handle(
      new Request('http://localhost/api/v1/__test__/explode', {
        headers: { 'x-request-id': 'explode-1' },
      }),
    );

    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('x-request-id')).toBe('explode-1');

    const rawBody = await response.text();
    expect(rawBody).not.toContain('super-secret-password');
    expect(rawBody).not.toContain('postgres://');
    expect(rawBody).not.toContain('database connection failed');
    expect(rawBody).not.toContain('    at ');

    expect(JSON.parse(rawBody)).toMatchObject({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      detail: 'An unexpected error occurred while processing the request.',
      instance: '/api/v1/__test__/explode',
      requestId: 'explode-1',
    });

    const diagnostic = logs
      .entries()
      .find((candidate) => candidate.level === 'error' && candidate.msg === 'request failed');
    expect(diagnostic).toMatchObject({
      method: 'GET',
      path: '/api/v1/__test__/explode',
      status: 500,
      requestId: 'explode-1',
      error: {
        type: 'Error',
        message: expect.stringContaining('database connection failed'),
        stack: expect.any(String),
      },
    });
    expect(typeof diagnostic?.durationMs).toBe('number');

    const serializedLogs = JSON.stringify(logs.entries());
    expect(serializedLogs).not.toContain('super-secret-password');
  });

  it('honors ApiProblemError status, custom type URI, and safe detail', async () => {
    const { app } = createTestApp();
    const appWithRoute = app.get('/api/v1/__test__/unavailable', () => {
      throw new ApiProblemError(503, 'The database is unavailable.', {
        type: 'https://gitg.xyz/problems/database-unavailable',
        title: 'Database Unavailable',
      });
    });

    const response = await appWithRoute.handle(
      new Request('http://localhost/api/v1/__test__/unavailable', {
        headers: { 'x-request-id': 'unavailable-1' },
      }),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      type: 'https://gitg.xyz/problems/database-unavailable',
      title: 'Database Unavailable',
      status: 503,
      detail: 'The database is unavailable.',
      instance: '/api/v1/__test__/unavailable',
      requestId: 'unavailable-1',
    });
  });

  it('forces the standard status phrase as title for about:blank problems', async () => {
    const { app } = createTestApp();
    const appWithRoute = app.get('/api/v1/__test__/about-blank', () => {
      throw new ApiProblemError(503, 'The database is unavailable.', {
        title: 'Database Unavailable',
      });
    });

    const response = await appWithRoute.handle(
      new Request('http://localhost/api/v1/__test__/about-blank', {
        headers: { 'x-request-id': 'about-blank-1' },
      }),
    );

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      detail: 'The database is unavailable.',
    });
  });

  it('keeps the original stack when the repository adapter adds isolation headers', async () => {
    const logs = captureLogs();
    const logger = createLogger({ level: 'debug', destination: logs.destination });
    const planted = new ApiProblemError(500, 'The repository failed.', {
      type: 'https://gitg.xyz/problems/repository-failed',
      title: 'Repository Failed',
    });
    planted.stack = 'Error: planted-repositories-stack\n    at planted';
    const repositoryService = {
      resolveRepository: async () => {
        throw planted;
      },
      getSnapshot: async () => {
        throw planted;
      },
      getFile: async () => {
        throw planted;
      },
    } as unknown as RepositoryService;
    const app = createApp({
      env: parseEnv(BASE_ENV),
      logger,
      checkHealth: healthy,
      repositoryService,
    });

    const response = await app.handle(
      new Request('http://localhost/api/v1/repositories/octo/hello/files', {
        headers: { 'x-github-token': 'ghp_stack_test' },
      }),
    );
    expect(response.status).toBe(500);
    const diagnostic = logs.entries().find((entry) => entry.msg === 'request failed');
    expect(JSON.stringify(diagnostic)).toContain('planted-repositories-stack');
  });
});

describe('CORS allowlist', () => {
  it('allows configured origins and omits the header for unlisted origins', async () => {
    const { app } = createTestApp();

    const allowed = await app.handle(
      new Request('http://localhost/api/v1', {
        headers: { origin: 'http://allowed.test' },
      }),
    );
    expect(allowed.headers.get('access-control-allow-origin')).toBe('http://allowed.test');

    const denied = await app.handle(
      new Request('http://localhost/api/v1', {
        headers: { origin: 'http://unlisted.test' },
      }),
    );
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('answers preflight requests for allowed origins', async () => {
    const { app } = createTestApp();

    const response = await app.handle(
      new Request('http://localhost/api/v1', {
        method: 'OPTIONS',
        headers: {
          origin: 'http://second.test',
          'access-control-request-method': 'GET',
        },
      }),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('http://second.test');
    expect(response.headers.get('x-request-id')).toMatch(UUID_V4);
  });
});

describe('security headers', () => {
  it('sets baseline headers on success, error, and preflight responses', async () => {
    const { app } = createTestApp();

    const responses = await Promise.all([
      app.handle(new Request('http://localhost/api/v1')),
      app.handle(new Request('http://localhost/api/v1/missing')),
      app.handle(
        new Request('http://localhost/api/v1', {
          method: 'OPTIONS',
          headers: { origin: 'http://allowed.test', 'access-control-request-method': 'GET' },
        }),
      ),
    ]);

    for (const response of responses) {
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    }
  });
});
