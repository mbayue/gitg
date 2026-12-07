import { serializeErrorForLog } from '@server/lib/logger';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import { ANALYSIS_QUEUE } from './model';

/** Tunables for the single analysis queue. Defaults follow the M4 spec. */
export interface AnalysisQueueSettings {
  /** Hard expiry enforced by `pg-boss`; the pool's own timeout normally fires first. */
  readonly expireInSeconds?: number;
  /** Queue heartbeat; cancellation reaches a running handler through it. */
  readonly heartbeatSeconds?: number;
  /** Additional attempts after the first one, for transient failures only. */
  readonly retryLimit?: number;
  /** Base retry delay in seconds (exponential when `retryBackoff` is on). */
  readonly retryDelaySeconds?: number;
  readonly retryDelayMaxSeconds?: number;
  readonly deleteAfterSeconds?: number;
}

export interface CreateAnalysisQueueOptions extends AnalysisQueueSettings {
  readonly connectionString: string;
  readonly logger: Logger;
  /** Queue name override; tests use a unique name so shared databases never cross-consume. */
  readonly queueName?: string;
}

export const DEFAULT_QUEUE_SETTINGS = {
  expireInSeconds: 120,
  heartbeatSeconds: 10,
  retryLimit: 2,
  retryDelaySeconds: 2,
  retryDelayMaxSeconds: 60,
  deleteAfterSeconds: 3600,
} as const;

/**
 * The shared `pg-boss` setup. It keeps its own `pgboss` schema, separate from
 * Drizzle's `public` migrations, and registers its error listener before
 * `start()` so a driver failure can never crash as an unhandled EventEmitter
 * `error`.
 */
export async function createAnalysisQueue(options: CreateAnalysisQueueOptions): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString: options.connectionString,
    schema: 'pgboss',
  });

  boss.on('error', (error: unknown) => {
    options.logger.error({ err: serializeErrorForLog(error) }, 'pg-boss error');
  });
  boss.on('warning', (warning: unknown) => {
    options.logger.warn({ warning }, 'pg-boss warning');
  });

  await boss.start();
  await boss.createQueue(options.queueName ?? ANALYSIS_QUEUE, {
    policy: 'exclusive',
    expireInSeconds: options.expireInSeconds ?? DEFAULT_QUEUE_SETTINGS.expireInSeconds,
    heartbeatSeconds: options.heartbeatSeconds ?? DEFAULT_QUEUE_SETTINGS.heartbeatSeconds,
    retryLimit: options.retryLimit ?? DEFAULT_QUEUE_SETTINGS.retryLimit,
    retryDelay: options.retryDelaySeconds ?? DEFAULT_QUEUE_SETTINGS.retryDelaySeconds,
    retryBackoff: true,
    retryDelayMax: options.retryDelayMaxSeconds ?? DEFAULT_QUEUE_SETTINGS.retryDelayMaxSeconds,
    deleteAfterSeconds: options.deleteAfterSeconds ?? DEFAULT_QUEUE_SETTINGS.deleteAfterSeconds,
  });

  return boss;
}
