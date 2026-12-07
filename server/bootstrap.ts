import type { EventEmitter } from 'node:events';
import { type App, createApp } from '@server/app';
import type { Env } from '@server/config/env';
import { createDatabase, createDatabaseHealthCheck, type Database } from '@server/db';
import { createLogger, serializeErrorForLog } from '@server/lib/logger';
import { type AnalysisService, createAnalysisService } from '@server/modules/analyses';
import { createRepositoryService } from '@server/modules/repositories';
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
  /** Signal source for lifecycle handlers. Defaults to `process`. */
  readonly signalTarget?: EventEmitter;
  /** Called with `0` after a clean shutdown or `1` after a failed one. Defaults to `process.exitCode`. */
  readonly exit?: (code: number) => void;
  /** Override the graceful shutdown steps (tests). */
  readonly shutdownTargets?: Partial<GracefulShutdownTargets>;
}

export interface ServerLifecycle {
  readonly app: App;
  readonly database: Database;
  readonly analysisService: AnalysisService;
  readonly shutdown: () => Promise<void>;
}

/**
 * Boots the single-process HTTP server: validates nothing here (the caller
 * parses env eagerly), creates the pool and app, binds the port, and wires the
 * graceful shutdown used by `SIGINT`/`SIGTERM`.
 */
export function startServer(options: StartServerOptions): ServerLifecycle {
  const logger = options.logger ?? createLogger({ level: options.env.LOG_LEVEL });
  const database = createDatabase(options.env.DATABASE_URL, { logger });
  const repositoryService = createRepositoryService({
    hmacSecret: options.env.TOKEN_HMAC_SECRET,
    serverToken: options.env.GITHUB_TOKEN,
    logger,
  });
  const analysisService = createAnalysisService({
    database,
    databaseUrl: options.env.DATABASE_URL,
    repositoryService,
    logger,
    hmacSecret: options.env.TOKEN_HMAC_SECRET,
    workerMode: options.env.WORKER_MODE,
    queueSizeLimit: options.env.ANALYSIS_QUEUE_MAX,
    maxEventStreamsPerIp: options.env.MAX_EVENT_STREAMS_PER_IP,
    maxEventStreamsPerProcess: options.env.MAX_EVENT_STREAMS_PER_PROCESS,
    ...(options.env.TOKEN_ENCRYPTION_KEY !== undefined
      ? { tokenEncryptionKey: options.env.TOKEN_ENCRYPTION_KEY }
      : {}),
  });
  const app = createApp({
    env: options.env,
    logger,
    checkHealth: createDatabaseHealthCheck(database),
    staticDir: options.staticDir,
    repositoryService,
    analysisService,
  });

  const analysisReady = analysisService.start().catch((error: unknown) => {
    logger.error({ err: serializeErrorForLog(error) }, 'Failed to start the analyses service');
  });

  const port = options.port ?? options.env.PORT;
  app.listen(port);

  const baseShutdown = createGracefulShutdown({
    stopServer: async () => {
      await analysisReady;
      await analysisService.stop();
      await app.stop();
    },
    closeDatabase: () => database.close(),
    ...options.shutdownTargets,
  });

  let shutdown = baseShutdown;

  if (options.registerSignalHandlers !== false) {
    const signalTarget = options.signalTarget ?? process;
    const exit =
      options.exit ??
      ((code: number) => {
        process.exitCode = code;
      });

    const onSigint = (): void => handleSignal('SIGINT');
    const onSigterm = (): void => handleSignal('SIGTERM');

    const removeSignalHandlers = (): void => {
      signalTarget.off('SIGINT', onSigint);
      signalTarget.off('SIGTERM', onSigterm);
    };

    const handleSignal = (signal: NodeJS.Signals): void => {
      shutdown().then(
        () => exit(0),
        (error: unknown) => {
          logger.error({ err: serializeErrorForLog(error), signal }, 'Graceful shutdown failed');
          exit(1);
        },
      );
    };

    signalTarget.once('SIGINT', onSigint);
    signalTarget.once('SIGTERM', onSigterm);

    // Unregister on every shutdown path, whether reached through a signal or a
    // direct `lifecycle.shutdown()` call, so a leftover handler cannot intercept
    // a later signal and keep the process alive.
    shutdown = () => {
      removeSignalHandlers();
      return baseShutdown();
    };
  }

  logger.info({ port, nodeEnv: options.env.NODE_ENV }, 'gitg HTTP server listening');

  return { app, database, analysisService, shutdown };
}
