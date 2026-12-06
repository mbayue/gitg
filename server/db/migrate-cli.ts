import { parseEnv } from '@server/config/env';
import { createLogger, serializeErrorForLog } from '@server/lib/logger';
import { runMigrations } from './migrate';

function safeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;

    if (typeof code === 'string') {
      return code;
    }
  }

  return 'unknown';
}

async function main(): Promise<void> {
  const env = parseEnv(Bun.env);
  const logger = createLogger({ level: env.LOG_LEVEL });

  try {
    await runMigrations(env.DATABASE_URL);
    logger.info('Database migrations are up to date');
  } catch (error) {
    logger.error(
      { code: safeErrorCode(error), err: serializeErrorForLog(error) },
      'Database migration failed',
    );
    process.exitCode = 1;
  }
}

await main();
