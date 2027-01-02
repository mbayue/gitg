import type { EventEmitter } from 'node:events';
import { createOpenAI } from '@ai-sdk/openai';
import { type App, createApp } from '@server/app';
import type { Env } from '@server/config/env';
import { createDatabase, createDatabaseHealthCheck, type Database } from '@server/db';
import { createLogger, serializeErrorForLog } from '@server/lib/logger';
import { type AnalysisService, createAnalysisService } from '@server/modules/analyses';
import { ASK_MODEL_ID } from '@server/modules/ask';
import { createHistoryService, type HistoryService } from '@server/modules/history';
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
  /** Override the analysis service (tests). It is still started and stopped by the lifecycle. */
  readonly analysisService?: AnalysisService;
  /** Override the history service (tests). It is still stopped by the lifecycle. */
  readonly historyService?: HistoryService;
}

interface SignalWiringOptions {
  readonly logger: Logger;
  readonly shutdown: () => Promise<void>;
  readonly signalTarget: EventEmitter;
  readonly exit: (code: number) => void;
}

/**
 * Registers one-shot `SIGINT`/`SIGTERM` handlers and returns a shutdown that
 * unregisters them first, so a direct `shutdown()` call never leaves a handler
 * behind to intercept a later signal.
 */
function wireSignalHandlers(options: SignalWiringOptions): () => Promise<void> {
  const onSigint = (): void => handleSignal('SIGINT');
  const onSigterm = (): void => handleSignal('SIGTERM');

  const removeSignalHandlers = (): void => {
    options.signalTarget.off('SIGINT', onSigint);
    options.signalTarget.off('SIGTERM', onSigterm);
  };

  const handleSignal = (signal: NodeJS.Signals): void => {
    // A signal takes the process down: drop both handlers first so a second
    // signal cannot start a competing shutdown, whichever one arrived.
    removeSignalHandlers();
    options.shutdown().then(
      () => options.exit(0),
      (error: unknown) => {
        options.logger.error(
          { err: serializeErrorForLog(error), signal },
          'Graceful shutdown failed',
        );
        options.exit(1);
      },
    );
  };

  options.signalTarget.once('SIGINT', onSigint);
  options.signalTarget.once('SIGTERM', onSigterm);

  return () => {
    removeSignalHandlers();
    return options.shutdown();
  };
}

export interface ServerLifecycle {
  readonly app: App;
  readonly database: Database;
  readonly analysisService: AnalysisService;
  readonly shutdown: () => Promise<void>;
}

/**
 * Boots the single-process HTTP server: creates the pool, app and analysis
 * service, waits for the service (queue consumer, compute thread) before
 * binding the port, and wires the graceful shutdown used by
 * `SIGINT`/`SIGTERM`. A service that cannot start rejects startup so the
 * process exits non-zero instead of serving traffic it cannot analyse.
 */
export async function startServer(options: StartServerOptions): Promise<ServerLifecycle> {
  const logger = options.logger ?? createLogger({ level: options.env.LOG_LEVEL });
  const database = createDatabase(options.env.DATABASE_URL, { logger });
  let analysisService: AnalysisService | undefined;
  let startedService = false;

  try {
    const repositoryService = createRepositoryService({
      hmacSecret: options.env.TOKEN_HMAC_SECRET,
      serverToken: options.env.GITHUB_TOKEN,
      logger,
    });
    const service =
      options.analysisService ??
      createAnalysisService({
        database,
        databaseUrl: options.env.DATABASE_URL,
        repositoryService,
        logger,
        hmacSecret: options.env.TOKEN_HMAC_SECRET,
        workerMode: options.env.WORKER_MODE,
        queueName: options.env.ANALYSIS_QUEUE_NAME,
        queueSizeLimit: options.env.ANALYSIS_QUEUE_MAX,
        maxEventStreamsPerIp: options.env.MAX_EVENT_STREAMS_PER_IP,
        maxEventStreamsPerProcess: options.env.MAX_EVENT_STREAMS_PER_PROCESS,
        tokenEncryptionKey: options.env.TOKEN_ENCRYPTION_KEY,
      });
    analysisService = service;

    await service.start();
    startedService = true;

    // Ask's model is built only here, in the production composition root.
    // Without a key the Ask route still mounts and answers a calm `503`.
    const askModel =
      options.env.THESYS_API_KEY === undefined
        ? undefined
        : createOpenAI({
            baseURL: 'https://api.thesys.dev/v1',
            apiKey: options.env.THESYS_API_KEY,
          }).chat(ASK_MODEL_ID);

    const historyService =
      options.historyService ??
      createHistoryService({
        repositoryService,
        hmacSecret: options.env.TOKEN_HMAC_SECRET,
        logger,
      });
    const app = createApp({
      env: options.env,
      logger,
      trustProxy: options.env.TRUST_PROXY,
      checkHealth: createDatabaseHealthCheck(database),
      staticDir: options.staticDir,
      repositoryService,
      historyService,
      analysisService: service,
      ...(askModel !== undefined ? { askModel } : {}),
    });

    const port = options.port ?? options.env.PORT;
    app.listen(port);

    const baseShutdown = createGracefulShutdown({
      // Stop accepting HTTP traffic first, then the queue consumer and compute
      // thread, then the pool. `finally` guarantees that each one stops even when
      // the one before rejects. Git would go on without this process, and a request that
      // waits for it would hold up the app, so the history service refuses and ends first.
      stopServer: async () => {
        try {
          await historyService.stop();
        } finally {
          try {
            await app.stop();
          } finally {
            await service.stop();
          }
        }
      },
      closeDatabase: () => database.close(),
      ...options.shutdownTargets,
    });

    let shutdown = baseShutdown;

    if (options.registerSignalHandlers !== false) {
      shutdown = wireSignalHandlers({
        logger,
        shutdown: baseShutdown,
        signalTarget: options.signalTarget ?? process,
        exit:
          options.exit ??
          ((code: number) => {
            process.exitCode = code;
          }),
      });
    }

    logger.info({ port, nodeEnv: options.env.NODE_ENV }, 'gitg HTTP server listening');

    return { app, database, analysisService: service, shutdown };
  } catch (error) {
    if (startedService) await analysisService?.stop().catch(() => undefined);
    await database.close().catch(() => undefined);
    throw error;
  }
}

export interface StartWorkerOptions {
  readonly env: Env;
  readonly logger?: Logger;
  /** Register `SIGINT`/`SIGTERM` handlers. Defaults to `true`. */
  readonly registerSignalHandlers?: boolean;
  /** Signal source for lifecycle handlers. Defaults to `process`. */
  readonly signalTarget?: EventEmitter;
  /** Called with `0` after a clean shutdown or `1` after a failed one. Defaults to `process.exitCode`. */
  readonly exit?: (code: number) => void;
  /**
   * Override the graceful shutdown steps (tests). `stopServer` stops the
   * analysis worker service; the two keys are exactly what
   * `createGracefulShutdown` reads.
   */
  readonly shutdownTargets?: Partial<GracefulShutdownTargets>;
}

export interface WorkerLifecycle {
  readonly database: Database;
  readonly analysisService: AnalysisService;
  readonly shutdown: () => Promise<void>;
}

/**
 * Boots the standalone analysis worker: the `pg-boss` consumer, the warm
 * compute thread, and the cleanup schedule, without the HTTP app. Startup
 * rejects (after closing the pool) when the service cannot start.
 */
export async function startWorker(options: StartWorkerOptions): Promise<WorkerLifecycle> {
  const logger = options.logger ?? createLogger({ level: options.env.LOG_LEVEL });
  const database = createDatabase(options.env.DATABASE_URL, { logger });

  try {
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
      workerMode: 'off',
      role: 'worker',
      queueName: options.env.ANALYSIS_QUEUE_NAME,
      queueSizeLimit: options.env.ANALYSIS_QUEUE_MAX,
      tokenEncryptionKey: options.env.TOKEN_ENCRYPTION_KEY,
    });

    await analysisService.start();

    const baseShutdown = createGracefulShutdown({
      stopServer: () => analysisService.stop(),
      closeDatabase: () => database.close(),
      ...options.shutdownTargets,
    });

    let shutdown = baseShutdown;

    if (options.registerSignalHandlers !== false) {
      shutdown = wireSignalHandlers({
        logger,
        shutdown: baseShutdown,
        signalTarget: options.signalTarget ?? process,
        exit:
          options.exit ??
          ((code: number) => {
            process.exitCode = code;
          }),
      });
    }

    logger.info(
      { queue: options.env.ANALYSIS_QUEUE_NAME, nodeEnv: options.env.NODE_ENV },
      'analysis worker ready',
    );

    return { database, analysisService, shutdown };
  } catch (error) {
    await database.close().catch(() => undefined);
    throw error;
  }
}
