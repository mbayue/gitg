import { type Env, parseEnv } from '@server/config/env';
import { createLogger, serializeErrorForLog } from '@server/lib/logger';
import { startServer } from './bootstrap';

function loadEnv(): Env {
  try {
    return parseEnv(Bun.env);
  } catch (error) {
    createLogger().fatal({ err: error }, 'Invalid environment configuration');
    process.exit(1);
  }
}

const env = loadEnv();

try {
  await startServer({ env, registerSignalHandlers: true });
} catch (error) {
  createLogger({ level: env.LOG_LEVEL }).fatal(
    { err: serializeErrorForLog(error) },
    'Failed to start the HTTP server',
  );
  process.exit(1);
}
