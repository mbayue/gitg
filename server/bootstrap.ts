import { type App, createApp } from '@server/app';
import type { Env } from '@server/config/env';
import { checkDatabaseHealth, createDatabase, type Database } from '@server/db';
import { createLogger } from '@server/lib/logger';
import type { Logger } from 'pino';

export interface GracefulShutdownTargets {
  readonly stopServer: () => Promise<void> | void;
  readonly closeDatabase: () => Promise<void> | void;
}

/**
 * Idempotent shutdown sequence: stop accepting HTTP traffic first, then drain
 * the PostgreSQL pool. Both steps always run so a failing server stop never
 * leaks database connections. Repeated calls resolve to the same promise.
 */
export function createGracefulShutdown(targets: GracefulShutdownTargets): () => Promise<void> {
  let pending: Promise<void> | undefined;

  return () => {
    if (pending) return pending;

    pending = (async () => {
      let failure: unknown;

      try {
        await targets.stopServer();
      } catch (error) {
        failure = error;
      }

      try {
        await targets.closeDatabase();
      } catch (error) {
        failure ??= error;
      }

      if (failure !== undefined) {
        throw failure;
      }
    })();

    return pending;
  };
}

export interface StartServerOptions {
  readonly env: Env;
  readonly logger?: Logger;
  readonly staticDir?: string;
  /** Override the configured port; `0` binds an ephemeral port (tests). */
  readonly port?: number;
  /** Register `SIGINT`/`SIGTERM` handlers. Defaults to `true`. */
  readonly registerSignalHandlers?: boolean;
}

export interface ServerLifecycle {
  readonly app: App;
  readonly database: Database;
  readonly shutdown: () => Promise<void>;
}

/**
 * Boots the single-process HTTP server: validates nothing here (the caller
 * parses env eagerly), creates the pool and app, binds the port, and wires the
 * graceful shutdown used by `SIGINT`/`SIGTERM`.
 */
export function startServer(options: StartServerOptions): ServerLifecycle {
  const logger = options.logger ?? createLogger({ level: options.env.LOG_LEVEL });
  const database = createDatabase(options.env.DATABASE_URL);
  const app = createApp({
    env: options.env,
    logger,
    checkHealth: () => checkDatabaseHealth(database.pool),
    staticDir: options.staticDir,
  });

  const port = options.port ?? options.env.PORT;
  app.listen(port);

  const shutdown = createGracefulShutdown({
    stopServer: async () => {
      await app.stop();
    },
    closeDatabase: () => database.close(),
  });

  if (options.registerSignalHandlers !== false) {
    process.once('SIGINT', () => {
      void shutdown();
    });
    process.once('SIGTERM', () => {
      void shutdown();
    });
  }

  logger.info({ port, nodeEnv: options.env.NODE_ENV }, 'gitg HTTP server listening');

  return { app, database, shutdown };
}
