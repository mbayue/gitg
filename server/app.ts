import { cors } from '@elysiajs/cors';
import type { Env } from '@server/config/env';
import { success } from '@server/lib/http/envelope';
import { REQUEST_ID_HEADER } from '@server/lib/http/request-id';
import {
  createRateLimiter,
  type RateLimitStore,
  rateLimitHook,
} from '@server/middleware/rate-limit';
import { errorHandler } from '@server/plugins/error-handler';
import { requestTracing } from '@server/plugins/request-tracing';
import { securityHeaders } from '@server/plugins/security-headers';
import { Elysia } from 'elysia';
import type { Logger } from 'pino';

export interface AppDependencies {
  readonly env: Env;
  readonly logger: Logger;
  readonly now?: () => number;
  readonly rateLimitStore?: RateLimitStore;
}

/**
 * Composes the `/api/v1` HTTP shell without binding a port. The returned
 * Elysia instance is also the Eden Treaty contract (`export type App`).
 *
 * `server/index.ts` remains the process entrypoint; M1.4 mounts the health
 * route on this same factory.
 */
export function createApp(deps: AppDependencies) {
  const limiter = createRateLimiter({
    max: deps.env.RATE_LIMIT_MAX,
    windowMs: deps.env.RATE_LIMIT_WINDOW_MS,
    now: deps.now,
    store: deps.rateLimitStore,
  });

  return new Elysia({ name: 'gitg' })
    .use(requestTracing({ logger: deps.logger }))
    .use(securityHeaders())
    .onRequest(rateLimitHook(limiter))
    .use(
      cors({
        origin: deps.env.CORS_ORIGINS,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['content-type', 'authorization', REQUEST_ID_HEADER],
        exposeHeaders: [REQUEST_ID_HEADER],
        maxAge: 600,
      }),
    )
    .use(errorHandler())
    .group('/api/v1', (api) =>
      api.get('/', ({ requestId }) => success({ name: 'gitg', apiVersion: 'v1' }, requestId)),
    );
}

export type App = ReturnType<typeof createApp>;
