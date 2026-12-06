import type { Pool, PoolClient } from 'pg';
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

const PGVECTOR_SQL =
  "SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS present";

class HealthCheckTimeoutError extends Error {
  constructor() {
    super('Database health check timed out');
    this.name = 'HealthCheckTimeoutError';
  }
}

export async function checkDatabaseHealth(
  pool: Pool,
  options: CheckDatabaseHealthOptions = {},
): Promise<DatabaseHealth> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  let client: PoolClient | undefined;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    // Check out a client explicitly instead of using `pool.query`, so a stalled
    // probe can destroy its client on timeout. Racing `Promise.race` over
    // `pool.query` left the underlying client checked out and could exhaust the
    // pool under repeated timeouts.
    client = await pool.connect();

    const result = await Promise.race([
      client.query<{ present: boolean }>(PGVECTOR_SQL),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new HealthCheckTimeoutError());
        }, timeoutMs);
      }),
    ]);

    return { ok: true, database: 'ok', pgvector: result.rows[0]?.present === true };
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

    if (client) {
      // `true` destroys a client whose probe timed out so the stalled backend
      // and its pool slot are reclaimed immediately.
      client.release(timedOut);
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
