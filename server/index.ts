import { type Env, parseEnv } from '@server/config/env';
import { createLogger } from '@server/lib/logger';

function loadEnv(): Env {
  try {
    return parseEnv(Bun.env);
  } catch (error) {
    createLogger().fatal({ err: error }, 'Invalid environment configuration');
    process.exit(1);
  }
}

const env = loadEnv();
const logger = createLogger({ level: env.LOG_LEVEL });

logger.info(
  {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    corsOrigins: env.CORS_ORIGINS,
    rateLimit: {
      max: env.RATE_LIMIT_MAX,
      windowMs: env.RATE_LIMIT_WINDOW_MS,
    },
  },
  'gitg configuration validated; HTTP server wiring lands in M1.4',
);
