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
  /** How long a finished job (and its payload) may remain stored. */
  readonly deleteAfterSeconds?: number;
  /** How long a queued job may wait in `created`/`retry` before pg-boss deletes it. */
  readonly retentionSeconds?: number;
}

export interface CreateAnalysisQueueOptions extends AnalysisQueueSettings {
  readonly connectionString: string;
  readonly logger: Logger;
  /** Queue name override; tests use a unique name so shared databases never cross-consume. */
  readonly queueName?: string;
  /** Cleanup queue name override; defaults to `<queueName>_cleanup`. */
  readonly cleanupQueueName?: string;
  /** How often pg-boss checks cron schedules. Lowered in tests for second precision. */
  readonly cronMonitorIntervalSeconds?: number;
}

export const DEFAULT_QUEUE_SETTINGS = {
  expireInSeconds: 120,
  heartbeatSeconds: 10,
  retryLimit: 2,
  retryDelaySeconds: 2,
  retryDelayMaxSeconds: 60,
  /** One hour: a crashed worker's job row cannot outlive the hourly cleanup sweep by much. */
  deleteAfterSeconds: 3600,
  /**
   * pg-boss's default: a queued job is never deleted from under a backlog. A
   * one-hour retention would delete jobs still waiting in `created`/`retry`,
   * leaving their analyses `queued` forever and permanently counted against
   * the queue cap. The cleanup job fails such orphans instead.
   */
  retentionSeconds: 14 * 24 * 60 * 60,
} as const;

/** Keep maintenance sweeps well inside the hourly cleanup cadence. */
const DEFAULT_MAINTENANCE_INTERVAL_SECONDS = 300;

function cleanupQueueNameFor(queueName: string): string {
  return `${queueName}_cleanup`;
}

/**
 * The shared `pg-boss` setup. It keeps its own `pgboss` schema, separate from
 * Drizzle's `public` migrations, and registers its error listener before
 * `start()` so a driver failure can never crash as an unhandled EventEmitter
 * `error`. It creates both the analysis queue and the cleanup queue, and lowers
 * retention/maintenance so finished job data is short-lived.
 */
export async function createAnalysisQueue(options: CreateAnalysisQueueOptions): Promise<PgBoss> {
  const queueName = options.queueName ?? ANALYSIS_QUEUE;
  const cleanupQueueName = options.cleanupQueueName ?? cleanupQueueNameFor(queueName);
  const deleteAfterSeconds =
    options.deleteAfterSeconds ?? DEFAULT_QUEUE_SETTINGS.deleteAfterSeconds;
  const retentionSeconds = options.retentionSeconds ?? DEFAULT_QUEUE_SETTINGS.retentionSeconds;

  const boss = new PgBoss({
    connectionString: options.connectionString,
    schema: 'pgboss',
    maintenanceIntervalSeconds: DEFAULT_MAINTENANCE_INTERVAL_SECONDS,
    ...(options.cronMonitorIntervalSeconds !== undefined
      ? { cronMonitorIntervalSeconds: options.cronMonitorIntervalSeconds }
      : {}),
  });

  boss.on('error', (error: unknown) => {
    options.logger.error({ err: serializeErrorForLog(error) }, 'pg-boss error');
  });
  boss.on('warning', (warning: unknown) => {
    options.logger.warn({ warning }, 'pg-boss warning');
  });

  await boss.start();
  try {
    await boss.createQueue(queueName, {
      policy: 'exclusive',
      expireInSeconds: options.expireInSeconds ?? DEFAULT_QUEUE_SETTINGS.expireInSeconds,
      heartbeatSeconds: options.heartbeatSeconds ?? DEFAULT_QUEUE_SETTINGS.heartbeatSeconds,
      retryLimit: options.retryLimit ?? DEFAULT_QUEUE_SETTINGS.retryLimit,
      retryDelay: options.retryDelaySeconds ?? DEFAULT_QUEUE_SETTINGS.retryDelaySeconds,
      retryBackoff: true,
      retryDelayMax: options.retryDelayMaxSeconds ?? DEFAULT_QUEUE_SETTINGS.retryDelayMaxSeconds,
      deleteAfterSeconds,
      retentionSeconds,
    });
    await boss.createQueue(cleanupQueueName, {
      policy: 'standard',
      retryLimit: 1,
      deleteAfterSeconds,
      retentionSeconds,
    });
  } catch (error) {
    await boss.stop({ graceful: false }).catch(() => undefined);
    throw error;
  }

  return boss;
}
