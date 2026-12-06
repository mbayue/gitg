import { statSync } from 'node:fs';
import { cors } from '@elysiajs/cors';
import { openapi } from '@elysiajs/openapi';
import { staticPlugin } from '@elysiajs/static';
import type { Env } from '@server/config/env';
import type { DatabaseHealth } from '@server/db';
import { success } from '@server/lib/http/envelope';
import { REQUEST_ID_HEADER } from '@server/lib/http/request-id';
import {
  createRateLimiter,
  type RateLimitStore,
  rateLimitHook,
} from '@server/middleware/rate-limit';
import { healthRoutes } from '@server/modules/health';
import { errorHandler } from '@server/plugins/error-handler';
import { requestTracing } from '@server/plugins/request-tracing';
import { securityHeaders } from '@server/plugins/security-headers';
import { Elysia } from 'elysia';
import type { Logger } from 'pino';
import { z } from 'zod';

export interface AppDependencies {
  readonly env: Env;
  readonly logger: Logger;
  readonly now?: () => number;
  readonly rateLimitStore?: RateLimitStore;
  /** Trust `x-forwarded-for` et al. for quota identity; enable only behind a trusted proxy. */
  readonly trustProxy?: boolean;
  /** Readiness probe for `GET /api/v1/health`; the single readiness seam. */
  readonly checkHealth: () => Promise<DatabaseHealth>;
  /** Built frontend bundle directory to serve conditionally. Defaults to `dist`. */
  readonly staticDir?: string;
}

const DEFAULT_STATIC_DIR = 'dist';

const apiRootResponseSchema = z.object({
  data: z.object({
    name: z.literal('gitg'),
    apiVersion: z.literal('v1'),
  }),
  meta: z.object({
    requestId: z.string().min(1),
  }),
});

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Composes the `/api/v1` HTTP shell without binding a port. The returned
 * Elysia instance is also the Eden Treaty contract (`export type App`).
 *
 * `server/bootstrap.ts` is the process entrypoint; it injects the live
 * PostgreSQL readiness probe and binds the port.
 *
 * Because `@elysiajs/static` is an async plugin, offline consumers that serve
 * a `staticDir` should `await app.modules` once before `app.handle(...)`; when
 * the app is bound with `listen`, Elysia reloads the server when it settles.
 */
export function createApp(deps: AppDependencies) {
  const limiter = createRateLimiter({
    max: deps.env.RATE_LIMIT_MAX,
    windowMs: deps.env.RATE_LIMIT_WINDOW_MS,
    now: deps.now,
    store: deps.rateLimitStore,
    trustProxy: deps.trustProxy,
  });

  const staticDir = deps.staticDir ?? DEFAULT_STATIC_DIR;
  const staticRoutes: Promise<Elysia> = isDirectory(staticDir)
    ? staticPlugin({
        assets: staticDir,
        prefix: '',
        alwaysStatic: true,
        indexHTML: true,
        detail: { hide: true },
        silent: true,
      })
    : Promise.resolve(new Elysia({ name: 'static-disabled' }));

  return (
    new Elysia({ name: 'gitg' })
      .use(requestTracing({ logger: deps.logger }))
      .use(securityHeaders())
      .use(
        cors({
          origin: deps.env.CORS_ORIGINS,
          methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
          allowedHeaders: ['content-type', 'authorization', REQUEST_ID_HEADER],
          exposeHeaders: [REQUEST_ID_HEADER],
          maxAge: 600,
        }),
      )
      // CORS runs before the limiter so an allowlisted cross-origin client still
      // receives `access-control-allow-origin` on a 429 and can read `Retry-After`.
      .onRequest(rateLimitHook(limiter))
      .use(errorHandler())
      .group('/api/v1', (api) =>
        api
          .get('/', ({ requestId }) => success({ name: 'gitg', apiVersion: 'v1' }, requestId), {
            response: { 200: apiRootResponseSchema },
            detail: {
              summary: 'API root metadata',
              tags: ['meta'],
            },
          })
          .use((scoped) => healthRoutes(scoped, { checkHealth: deps.checkHealth, now: deps.now })),
      )
      .use(
        openapi({
          path: '/openapi',
          specPath: '/openapi/json',
          documentation: {
            info: {
              title: 'gitg API',
              version: '0.1.0',
              description: 'Graph-first repository intelligence platform HTTP API.',
            },
          },
          mapJsonSchema: { zod: z.toJSONSchema },
          exclude: {
            staticFile: true,
            paths: ['/openapi', '/openapi/json'],
          },
        }),
      )
      .use(staticRoutes)
  );
}

export type App = ReturnType<typeof createApp>;
