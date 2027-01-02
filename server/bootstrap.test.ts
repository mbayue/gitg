import { beforeAll, describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGracefulShutdown, type ServerLifecycle, startServer } from '@server/bootstrap';
import { parseEnv } from '@server/config/env';
import { runMigrations } from '@server/db';
import { ApiProblemError } from '@server/lib/http/problem';
import { createLogger } from '@server/lib/logger';
import type { AnalysisService } from '@server/modules/analyses';
import type { HistoryService } from '@server/modules/history';
import { captureLogs, resolveTestDatabaseUrl } from '@server/test-helpers';
import type { Logger } from 'pino';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'silent',
  RATE_LIMIT_MAX: '1000',
  WORKER_MODE: 'off',
  TOKEN_HMAC_SECRET: 'bootstrap-test-hmac-secret-at-least-32-chars',
  TOKEN_ENCRYPTION_KEY: 'bootstrap-test-encryption-key-at-least-32-chars',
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

/** An analysis service whose only used method is `start` (and `stop`). */
function fakeAnalysisService(start: () => Promise<void>): AnalysisService {
  const unreachable = (): never => {
    throw new Error('not used by this test');
  };
  return {
    start,
    stop: () => Promise.resolve(),
    requestAnalysis: unreachable,
    getAnalysis: unreachable,
    cancelAnalysis: unreachable,
    getGraph: unreachable,
    getGraphByAnalysisId: unreachable,
    getFileByAnalysisId: unreachable,
    assertGraphReadable: unreachable,
    getGraphDigestFacts: unreachable,
    listRepositories: unreachable,
    getRepositoryDetail: unreachable,
    getPublicRepositorySeo: unreachable,
    listPublicRepositoriesForSitemap: unreachable,
    runCleanup: unreachable,
    activeEventSubscribers: () => 0,
    subscribeEvents: async function* () {
      yield { type: 'heartbeat' };
      throw new Error('not used by this test');
    },
  };
}

async function freePort(): Promise<number> {
  const server = Bun.serve({ port: 0, fetch: () => new Response('ok') });
  const port = server.port ?? 0;
  await server.stop(true);
  return port;
}

describe('startServer', () => {
  it('rejects startup and never binds the port when the analysis service cannot start', async () => {
    const env = parseEnv(BASE_ENV);
    const port = await freePort();
    const failure = new Error('analysis service unavailable');

    await expect(
      startServer({
        env,
        logger,
        staticDir: join(tmpdir(), `gitg-startup-fail-${Date.now()}`),
        port,
        registerSignalHandlers: false,
        analysisService: fakeAnalysisService(() => Promise.reject(failure)),
      }),
    ).rejects.toThrow('analysis service unavailable');

    await expect(fetch(`http://localhost:${port}/api/v1/health`)).rejects.toThrow();
  }, 30_000);

  it('does not bind the port until the analysis service is ready', async () => {
    const env = parseEnv(BASE_ENV);
    const port = await freePort();
    let release: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });

    const starting = startServer({
      env,
      logger,
      staticDir: join(tmpdir(), `gitg-startup-wait-${Date.now()}`),
      port,
      registerSignalHandlers: false,
      analysisService: fakeAnalysisService(() => ready),
    });

    let lifecycle: ServerLifecycle | undefined;
    try {
      await Bun.sleep(50);
      await expect(fetch(`http://localhost:${port}/api/v1/health`)).rejects.toThrow();

      release();
      lifecycle = await starting;
      const health = await fetch(`http://localhost:${port}/api/v1/health`);
      expect(health.status).toBe(200);
    } finally {
      // A failed assertion above must still settle startup and shut it down.
      release();
      lifecycle ??= await starting.catch(() => undefined);
      await lifecycle?.shutdown().catch(() => undefined);
    }
  }, 30_000);

  it('binds the port, serves the live health check, and shuts down the HTTP server and pool cleanly', async () => {
    const env = parseEnv(BASE_ENV);
    const staticDir = join(tmpdir(), `gitg-bootstrap-missing-${Date.now()}`);
    const lifecycle = await startServer({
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
    const lifecycle = await startServer({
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

describe('signal handling', () => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    it(`shuts down cleanly on ${signal}, exits 0, and removes both listeners`, async () => {
      const signals = new EventEmitter();
      const exitCodes: number[] = [];
      const env = parseEnv(BASE_ENV);
      const staticDir = join(tmpdir(), `gitg-signal-${signal}-${Date.now()}`);
      const lifecycle = await startServer({
        env,
        logger,
        staticDir,
        port: 0,
        registerSignalHandlers: true,
        signalTarget: signals,
        exit: (code) => exitCodes.push(code),
      });

      try {
        expect(signals.listenerCount('SIGINT')).toBe(1);
        expect(signals.listenerCount('SIGTERM')).toBe(1);

        signals.emit(signal);
        await lifecycle.shutdown();

        // The handlers were removed, so a repeated signal is a no-op.
        signals.emit(signal);
        await Promise.resolve();

        expect(exitCodes).toEqual([0]);
        expect(signals.listenerCount('SIGINT')).toBe(0);
        expect(signals.listenerCount('SIGTERM')).toBe(0);
      } finally {
        signals.removeAllListeners();
      }
    });
  }

  it('removes the other signal listener when a signal drives shutdown', async () => {
    const signals = new EventEmitter();
    const env = parseEnv(BASE_ENV);
    const staticDir = join(tmpdir(), `gitg-signal-cross-${Date.now()}`);
    let resolveExit: (code: number) => void = () => undefined;
    const exited = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const lifecycle = await startServer({
      env,
      logger,
      staticDir,
      port: 0,
      registerSignalHandlers: true,
      signalTarget: signals,
      exit: (code) => resolveExit(code),
    });

    try {
      expect(signals.listenerCount('SIGINT')).toBe(1);
      expect(signals.listenerCount('SIGTERM')).toBe(1);

      signals.emit('SIGINT');
      expect(await exited).toBe(0);

      // `once` removes SIGINT itself; the handler must remove SIGTERM too.
      expect(signals.listenerCount('SIGINT')).toBe(0);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
    } finally {
      signals.removeAllListeners();
      await lifecycle.shutdown().catch(() => undefined);
    }
  }, 30_000);

  /** A server whose histories are read by this service. */
  const startWithHistory = (historyService: HistoryService): Promise<ServerLifecycle> =>
    startServer({
      env: parseEnv(BASE_ENV),
      logger,
      staticDir: join(tmpdir(), `gitg-history-shutdown-${Date.now()}`),
      port: 0,
      registerSignalHandlers: false,
      historyService,
    });

  it('ends the download of a history before it waits for open requests', async () => {
    const asked = Promise.withResolvers<void>();
    const download = Promise.withResolvers<never>();
    const lifecycle = await startWithHistory({
      getHistory: () => {
        asked.resolve();
        return download.promise;
      },
      stop: async () => download.reject(new ApiProblemError(503, 'The server is stopping.')),
    });
    const answer = fetch(
      `http://127.0.0.1:${lifecycle.app.server?.port}/api/v1/repositories/octo/hello/history?head=${'a'.repeat(40)}`,
    );
    await asked.promise;
    // Would wait for the request forever if the download went on.
    await lifecycle.shutdown();
    expect((await answer).status).toBe(503);
  });

  it('stops the HTTP server also when the histories cannot be stopped', async () => {
    const lifecycle = await startWithHistory({
      getHistory: () => Promise.reject(new Error('not used by this test')),
      stop: () => Promise.reject(new Error('history stop failed')),
    });
    await expect(lifecycle.shutdown()).rejects.toThrow('history stop failed');
    expect(lifecycle.app.server).toBeNull();
  });

  it('removes both signal listeners when shutdown() is called directly', async () => {
    const signals = new EventEmitter();
    const env = parseEnv(BASE_ENV);
    const staticDir = join(tmpdir(), `gitg-direct-shutdown-${Date.now()}`);
    const lifecycle = await startServer({
      env,
      logger,
      staticDir,
      port: 0,
      registerSignalHandlers: true,
      signalTarget: signals,
      exit: () => undefined,
    });

    try {
      expect(signals.listenerCount('SIGINT')).toBe(1);
      expect(signals.listenerCount('SIGTERM')).toBe(1);

      await lifecycle.shutdown();

      expect(signals.listenerCount('SIGINT')).toBe(0);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
    } finally {
      signals.removeAllListeners();
      await lifecycle.shutdown().catch(() => undefined);
    }
  });

  it('logs structured diagnostics and exits 1 without unhandled rejections when shutdown fails', async () => {
    const signals = new EventEmitter();
    const logs = captureLogs();
    const exitCodes: number[] = [];
    const unhandled: unknown[] = [];
    const failure = new Error('server stop failed');
    const env = parseEnv(BASE_ENV);
    const staticDir = join(tmpdir(), `gitg-signal-failure-${Date.now()}`);

    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    let lifecycle: ServerLifecycle | undefined;
    lifecycle = await startServer({
      env,
      logger: createLogger({ level: 'debug', destination: logs.destination }),
      staticDir,
      port: 0,
      registerSignalHandlers: true,
      signalTarget: signals,
      exit: (code) => exitCodes.push(code),
      shutdownTargets: {
        stopServer: async () => {
          await lifecycle?.app.stop();
          throw failure;
        },
        closeDatabase: () => lifecycle?.database.close(),
      },
    });

    try {
      signals.emit('SIGTERM');
      await expect(lifecycle.shutdown()).rejects.toThrow('server stop failed');

      const diagnostic = logs.entries().find((entry) => entry.msg === 'Graceful shutdown failed');
      expect(diagnostic).toMatchObject({
        level: 'error',
        signal: 'SIGTERM',
        err: {
          message: 'server stop failed',
          stack: expect.any(String),
        },
      });
      expect(exitCodes).toEqual([1]);
      expect(signals.listenerCount('SIGINT')).toBe(0);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await lifecycle.shutdown().catch(() => undefined);
      signals.removeAllListeners();
    }
  });

  it('threads TRUST_PROXY into HTTP rate limiting on startServer', async () => {
    const staticDir = join(tmpdir(), `gitg-trust-proxy-${Date.now()}`);
    const trustOn = await startServer({
      env: parseEnv({ ...BASE_ENV, RATE_LIMIT_MAX: '1', TRUST_PROXY: 'true' }),
      logger,
      staticDir,
      port: 0,
      registerSignalHandlers: false,
    });
    const trustOff = await startServer({
      env: parseEnv({ ...BASE_ENV, RATE_LIMIT_MAX: '1', TRUST_PROXY: 'false' }),
      logger,
      staticDir,
      port: 0,
      registerSignalHandlers: false,
    });

    try {
      const firstOn = await trustOn.app.handle(
        new Request('http://gitg.test/api/v1', {
          headers: { 'x-forwarded-for': '203.0.113.10' },
        }),
      );
      const secondOn = await trustOn.app.handle(
        new Request('http://gitg.test/api/v1', {
          headers: { 'x-forwarded-for': '203.0.113.11' },
        }),
      );
      expect(firstOn.status).toBe(200);
      expect(secondOn.status).toBe(200);

      const firstOff = await trustOff.app.handle(
        new Request('http://gitg.test/api/v1', {
          headers: { 'x-forwarded-for': '203.0.113.10' },
        }),
      );
      const secondOff = await trustOff.app.handle(
        new Request('http://gitg.test/api/v1', {
          headers: { 'x-forwarded-for': '203.0.113.11' },
        }),
      );
      expect(firstOff.status).toBe(200);
      expect(secondOff.status).toBe(429);
    } finally {
      await trustOn.shutdown();
      await trustOff.shutdown();
    }
  });
});
