import type { Pool } from 'pg';
import type { Database } from './client';

export type DatabaseHealth =
  | {
      readonly ok: true;
      readonly database: 'ok';
      readonly pgvector: boolean;
    }
  | {
      readonly ok: false;
      readonly database: 'error';
      readonly pgvector: false;
      readonly reason: string;
    };

export interface CheckDatabaseHealthOptions {
  readonly timeoutMs?: number;
}

const DEFAULT_HEALTH_TIMEOUT_MS = 5_000;
const UNREACHABLE_REASON = 'PostgreSQL is unreachable';
const TIMEOUT_REASON = 'PostgreSQL health check timed out';

class HealthCheckTimeoutError extends Error {
  constructor() {
    super('Database health check timed out');
    this.name = 'HealthCheckTimeoutError';
  }
}

async function hasPgvector(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ present: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS present",
  );

  return result.rows[0]?.present === true;
}

export async function checkDatabaseHealth(
  pool: Pool,
  options: CheckDatabaseHealthOptions = {},
): Promise<DatabaseHealth> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const pgvector = await Promise.race([
      hasPgvector(pool),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new HealthCheckTimeoutError()), timeoutMs);
      }),
    ]);

    return { ok: true, database: 'ok', pgvector };
  } catch (error) {
    return {
      ok: false,
      database: 'error',
      pgvector: false,
      reason: error instanceof HealthCheckTimeoutError ? TIMEOUT_REASON : UNREACHABLE_REASON,
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Adapts a {@link Database} into the readiness probe injected as
 * `AppDependencies.checkHealth`, keeping the `() => checkDatabaseHealth(pool)`
 * shape in exactly one place for `server/bootstrap.ts` and the tests.
 */
export function createDatabaseHealthCheck(database: Database): () => Promise<DatabaseHealth> {
  return () => checkDatabaseHealth(database.pool);
}
