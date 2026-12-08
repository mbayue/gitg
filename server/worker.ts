import { type Env, parseEnv } from '@server/config/env';
import { createLogger, serializeErrorForLog } from '@server/lib/logger';
import { startWorker } from './bootstrap';

function loadEnv(): Env {
  try {
    return parseEnv(Bun.env, { role: 'worker' });
  } catch (error) {
    // The validation message names variables, never their values.
    createLogger().fatal({ err: serializeErrorForLog(error) }, 'Invalid environment configuration');
    process.exit(1);
  }
}

const env = loadEnv();
const logger = createLogger({ level: env.LOG_LEVEL });

try {
  await startWorker({ env, logger, registerSignalHandlers: true });
} catch (error) {
  logger.fatal({ err: serializeErrorForLog(error) }, 'Failed to start the analysis worker');
  process.exit(1);
}
