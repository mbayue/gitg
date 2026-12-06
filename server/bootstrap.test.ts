import { beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGracefulShutdown, startServer } from '@server/bootstrap';
import { parseEnv } from '@server/config/env';
import { runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import type { Logger } from 'pino';

const TEST_DATABASE_URL =
  Bun.env.TEST_DATABASE_URL ?? 'postgresql://gitg:gitg@localhost:5433/gitg_test';

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'silent',
  RATE_LIMIT_MAX: '1000',
} as const;

let logger: Logger;

beforeAll(async () => {
  logger = createLogger({ level: 'silent' });
  await runMigrations(TEST_DATABASE_URL);
});

describe('createGracefulShutdown', () => {
  it('stops the HTTP server then closes the pool, exactly once, even when called repeatedly', async () => {
    const order: string[] = [];
    const shutdown = createGracefulShutdown({
      stopServer: () => {
        order.push('server');
      },
      closeDatabase: () => {
        order.push('database');
      },
    });

    await Promise.all([shutdown(), shutdown()]);
    await shutdown();

    expect(order).toEqual(['server', 'database']);
  });

  it('still closes the database pool when stopping the HTTP server throws', async () => {
    let closed = false;
    const shutdown = createGracefulShutdown({
      stopServer: () => {
        throw new Error('server stop failed');
      },
      closeDatabase: () => {
        closed = true;
      },
    });

    await expect(shutdown()).rejects.toThrow('server stop failed');
    expect(closed).toBe(true);
  });
});

describe('startServer', () => {
  it('binds the port, serves the live health check, and shuts down the HTTP server and pool cleanly', async () => {
    const env = parseEnv(BASE_ENV);
    const staticDir = join(tmpdir(), `gitg-bootstrap-missing-${Date.now()}`);
    const lifecycle = startServer({
      env,
      logger,
      staticDir,
      port: 0,
      registerSignalHandlers: false,
    });

    const address = lifecycle.app.server;
    expect(address).not.toBeNull();
    const port = address?.port ?? 0;
    expect(port).toBeGreaterThan(0);

    const response = await fetch(`http://localhost:${port}/api/v1/health`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { status: string; pgvector: boolean } };
    expect(body.data.status).toBe('ok');
    expect(body.data.pgvector).toBe(true);

    await lifecycle.shutdown();
    // Idempotent: a second shutdown must not throw or double-close.
    await lifecycle.shutdown();

    await expect(fetch(`http://localhost:${port}/api/v1/health`)).rejects.toThrow();
    await expect(lifecycle.database.pool.query('SELECT 1')).rejects.toThrow();
  });

  it('does not serve static assets when the static directory is absent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gitg-bootstrap-'));
    const staticDir = join(dir, 'does-not-exist');
    const env = parseEnv(BASE_ENV);
    const lifecycle = startServer({
      env,
      logger,
      staticDir,
      port: 0,
      registerSignalHandlers: false,
    });

    try {
      const port = lifecycle.app.server?.port ?? 0;
      const missing = await fetch(`http://localhost:${port}/nope.txt`);
      expect(missing.status).toBe(404);
      const health = await fetch(`http://localhost:${port}/api/v1/health`);
      expect(health.status).toBe(200);
    } finally {
      await lifecycle.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
