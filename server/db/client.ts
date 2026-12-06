import { serializeErrorForLog } from '@server/lib/logger';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { Logger } from 'pino';
import * as schema from './schema';

export interface Database {
  readonly db: NodePgDatabase<typeof schema>;
  readonly pool: Pool;
  close(): Promise<void>;
}

export interface CreateDatabaseOptions {
  /** Sanitized diagnostics for unexpected pool-level errors. */
  readonly logger?: Logger;
  /** Override the unexpected-error sink (tests); takes precedence over `logger`. */
  readonly onError?: (error: Error) => void;
}

const DEFAULT_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECTION_TIMEOUT_MS = 5_000;

export function createDatabase(databaseUrl: string, options: CreateDatabaseOptions = {}): Database {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: DEFAULT_POOL_MAX,
    idleTimeoutMillis: DEFAULT_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DEFAULT_CONNECTION_TIMEOUT_MS,
  });

  // Always register a listener: an idle-client disconnect, a network partition,
  // or a backend termination such as `57P01` (admin shutdown during
  // `DROP DATABASE ... WITH (FORCE)`) is emitted as a pool `'error'` event and
  // would otherwise crash the process as an uncaught exception.
  pool.on('error', (error) => {
    if (options.onError) {
      options.onError(error);
      return;
    }

    options.logger?.error({ err: serializeErrorForLog(error) }, 'Unexpected PostgreSQL pool error');
  });

  const db = drizzle(pool, { schema });

  let closed = false;

  return {
    db,
    pool,
    async close() {
      if (closed) {
        return;
      }

      closed = true;
      await pool.end();
    },
  };
}
