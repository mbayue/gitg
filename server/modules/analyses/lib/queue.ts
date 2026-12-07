import { serializeErrorForLog } from '@server/lib/logger';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import { ANALYSIS_QUEUE } from './model';

export interface CreateAnalysisQueueOptions {
  readonly connectionString: string;
  readonly logger: Logger;
  /** Queue name override; tests use a unique name so shared databases never cross-consume. */
  readonly queueName?: string;
}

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
    expireInSeconds: 120,
    heartbeatSeconds: 10,
    retryLimit: 2,
    retryDelay: 2,
    retryBackoff: true,
    retryDelayMax: 60,
    deleteAfterSeconds: 3600,
  });

  return boss;
}
