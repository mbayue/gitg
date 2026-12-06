import { type Env, parseEnv } from '@server/config/env';
import { createLogger } from '@server/lib/logger';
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

startServer({ env, registerSignalHandlers: true });
