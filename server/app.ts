import { statSync } from 'node:fs';
import { join } from 'node:path';
import { cors } from '@elysiajs/cors';
import { openapi } from '@elysiajs/openapi';
import { staticPlugin } from '@elysiajs/static';
import type { Env } from '@server/config/env';
import type { DatabaseHealth } from '@server/db';
import { success } from '@server/lib/http/envelope';
import { REQUEST_ID_HEADER } from '@server/lib/http/request-id';
import { sitemapPlugin } from '@server/lib/http/sitemap';
import { spaFallback } from '@server/lib/http/spa-fallback';
import {
  createRateLimiter,
  MemoryRateLimitStore,
  type RateLimitStore,
  rateLimitHook,
} from '@server/middleware/rate-limit';
import {
  type AnalysisService,
  createAnalyzeQuotaGate,
  registerAnalysisRoutes,
} from '@server/modules/analyses';
import {
  ASK_CACHE_TTL_MS,
  type AskService,
  createAskQuotaGate,
  createAskService,
  createMemoryAskCache,
  registerAskRoutes,
} from '@server/modules/ask';
import { healthRoutes } from '@server/modules/health';
import { createHistoryService, type HistoryService, historyRoutes } from '@server/modules/history';
import {
  changesRoutes,
  createRepositoryService,
  GITHUB_TOKEN_HEADER,
  type GitHubClientFetch,
  pullRoutes,
  type RepositoryService,
  repositoryRoutes,
  revisionRoutes,
} from '@server/modules/repositories';
import { errorHandler } from '@server/plugins/error-handler';
import { requestTracing } from '@server/plugins/request-tracing';
import { securityHeaders } from '@server/plugins/security-headers';
import type { LanguageModel } from 'ai';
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
  /**
   * Injectable `fetch` threaded into the repositories service for offline
   * integration tests. Never set by the process entrypoint.
   */
  readonly githubFetch?: GitHubClientFetch;
  /**
   * Override the repositories service entirely. Defaults to a live service
   * built from `env.TOKEN_HMAC_SECRET` and `env.GITHUB_TOKEN`.
   */
  readonly repositoryService?: RepositoryService;
  /** Override the history service (tests). Defaults to one that downloads from GitHub. */
  readonly historyService?: HistoryService;
  /**
   * The analyses module. When absent the analysis routes are not mounted, so
   * lightweight shell tests need no database or job queue.
   */
  readonly analysisService?: AnalysisService;
  /**
   * The provider model for Ask. The production composition root builds the real
   * Gateway model here; e2e injects the fake one. Absent when no key is
   * configured, so the route answers `503`.
   */
  readonly askModel?: LanguageModel;
  /** Override the whole Ask service (tests). Defaults to one over `analysisService`. */
  readonly askService?: AskService;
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
 * Composes the `/api/v1` HTTP shell without binding a port.
 *
 * `server/bootstrap.ts` is the process entrypoint; it injects the live
 * PostgreSQL readiness probe and binds the port.
 *
 * Because `@elysiajs/static` is an async plugin, offline consumers that serve
 * a `staticDir` should `await app.modules` once before `app.handle(...)`; when
 * the app is bound with `listen`, Elysia reloads the server when it settles.
 */
export function createApp(deps: AppDependencies) {
  // The analyze quota lives in its own bounded store: its hour-long keys would
  // otherwise fill the global store and push short-window client keys into the
  // overflow bucket. Resetting the global limiter resets both.
  const rateLimitStore = deps.rateLimitStore ?? new MemoryRateLimitStore();
  const analyzeRateLimitStore = new MemoryRateLimitStore();
  // Ask has one store per window so its keys never crowd out the global limiter.
  const askMinuteStore = new MemoryRateLimitStore();
  const askHourStore = new MemoryRateLimitStore();
  const globalRateLimitStore: RateLimitStore = {
    consume: (key, now, windowMs) => rateLimitStore.consume(key, now, windowMs),
    reset: () => {
      rateLimitStore.reset();
      analyzeRateLimitStore.reset();
      askMinuteStore.reset();
      askHourStore.reset();
    },
  };
  const limiter = createRateLimiter({
    max: deps.env.RATE_LIMIT_MAX,
    windowMs: deps.env.RATE_LIMIT_WINDOW_MS,
    now: deps.now,
    store: globalRateLimitStore,
    trustProxy: deps.trustProxy,
  });
  const analyzeQuota = createAnalyzeQuotaGate({
    limiter: createRateLimiter({
      max: deps.env.ANALYZE_RATE_LIMIT_MAX,
      windowMs: deps.env.ANALYZE_RATE_LIMIT_WINDOW_MS,
      now: deps.now,
      store: analyzeRateLimitStore,
      trustProxy: deps.trustProxy,
    }),
  });
  const askQuota = createAskQuotaGate({
    minute: createRateLimiter({
      // Per IP: ten asks a minute and twenty an hour. The hour limit sits well
      // under the shared daily cap of eighty provider calls, so one client
      // alone needs four hours of maximum use to spend it.
      max: 10,
      windowMs: 60_000,
      now: deps.now,
      store: askMinuteStore,
      trustProxy: deps.trustProxy,
    }),
    hour: createRateLimiter({
      max: 20,
      windowMs: 3_600_000,
      now: deps.now,
      store: askHourStore,
      trustProxy: deps.trustProxy,
    }),
  });
  const analysisService = deps.analysisService;
  // Finished answers stay cached for a day, so the starters warmed by
  // `scripts/warm-ask.ts` keep saving provider calls and quota for later
  // visitors. The cache stays bounded by its default entry cap.
  // The service's daily provider-call cap (eighty) is a counter in this
  // process: it is per process and resets to zero on every restart or deploy.
  const askService: AskService | undefined =
    deps.askService ??
    (analysisService === undefined
      ? undefined
      : createAskService({
          readAnalysis: (id) => analysisService.getAnalysis(id),
          readGraphFacts: (id) => analysisService.getGraphDigestFacts(id),
          model: deps.askModel,
          logger: deps.logger,
          now: deps.now,
          quota: askQuota,
          cache: createMemoryAskCache({ ttlMs: ASK_CACHE_TTL_MS, now: deps.now }),
        }));

  const staticDir = deps.staticDir ?? DEFAULT_STATIC_DIR;
  const assetsDir = join(staticDir, 'assets');

  const assetStaticRoutes: Promise<Elysia> = isDirectory(assetsDir)
    ? staticPlugin({
        assets: assetsDir,
        prefix: '/assets',
        alwaysStatic: true,
        indexHTML: false,
        // Load-bearing: @elysiajs/static overwrites cache-control when ETag is enabled.
        etag: false,
        headers: { 'cache-control': 'public, max-age=31536000, immutable' },
        detail: { hide: true },
        silent: true,
      })
    : Promise.resolve(new Elysia({ name: 'asset-static-disabled' }));

  const staticRoutes: Promise<Elysia> = isDirectory(staticDir)
    ? staticPlugin({
        assets: staticDir,
        prefix: '',
        alwaysStatic: true,
        indexHTML: false,
        ignorePatterns: [
          '.DS_Store',
          '.git',
          '.env',
          /^[/\\]index\.html$/,
          /^[/\\]assets(?:[/\\]|$)/,
        ],
        detail: { hide: true },
        silent: true,
      })
    : Promise.resolve(new Elysia({ name: 'static-disabled' }));

  const repositoryService =
    deps.repositoryService ??
    createRepositoryService({
      hmacSecret: deps.env.TOKEN_HMAC_SECRET,
      serverToken: deps.env.GITHUB_TOKEN,
      logger: deps.logger,
      fetch: deps.githubFetch,
      now: deps.now,
    });

  const historyService =
    deps.historyService ??
    createHistoryService({
      repositoryService,
      hmacSecret: deps.env.TOKEN_HMAC_SECRET,
      logger: deps.logger,
      now: deps.now,
    });

  const app = new Elysia({ name: 'gitg' })
    .use(requestTracing({ logger: deps.logger }))
    .use(securityHeaders())
    .use(
      cors({
        origin: deps.env.CORS_ORIGINS,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['content-type', 'authorization', REQUEST_ID_HEADER, GITHUB_TOKEN_HEADER],
        exposeHeaders: [REQUEST_ID_HEADER],
        maxAge: 600,
      }),
    )
    // CORS runs before the limiter so an allowlisted cross-origin client still
    // receives `access-control-allow-origin` on a 429 and can read `Retry-After`.
    .onRequest(rateLimitHook(limiter))
    .use(errorHandler())
    .group('/api/v1', (api) => {
      // Registrars are called directly, not through `.use(scoped => ...)`:
      // Elysia cannot infer a generic registrar's result through that callback.
      const shell = healthRoutes(
        api.get('/', ({ requestId }) => success({ name: 'gitg', apiVersion: 'v1' }, requestId), {
          response: { 200: apiRootResponseSchema },
          detail: {
            summary: 'API root metadata',
            tags: ['meta'],
          },
        }),
        { checkHealth: deps.checkHealth, now: deps.now },
      );
      const files = repositoryRoutes(shell, { repositoryService });
      const revisions = revisionRoutes(files, { repositoryService });
      const changes = changesRoutes(revisions, { repositoryService });
      const pulls = pullRoutes(changes, { repositoryService });
      const core = historyRoutes(pulls, { historyService });

      const withAnalyses =
        analysisService === undefined
          ? core
          : registerAnalysisRoutes(core, {
              analysisService,
              analyzeQuota,
              ...(deps.trustProxy !== undefined ? { trustProxy: deps.trustProxy } : {}),
            });

      return askService === undefined
        ? withAnalyses
        : registerAskRoutes(withAnalyses, {
            askService,
            ...(deps.trustProxy !== undefined ? { trustProxy: deps.trustProxy } : {}),
          });
    })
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
          paths: ['/openapi', '/openapi/json', '/sitemap.xml'],
        },
      }),
    )
    .use(
      sitemapPlugin({
        logger: deps.logger,
        listPublicRepositories:
          analysisService === undefined
            ? undefined
            : () =>
                // Single-sitemap cap (well below the 50,000 URL protocol limit).
                analysisService.listPublicRepositoriesForSitemap(5_000),
      }),
    )
    .use(assetStaticRoutes)
    .use(staticRoutes)
    .use(
      spaFallback({
        indexPath: join(staticDir, 'index.html'),
        seo: {
          resolvePublicRepository:
            analysisService === undefined
              ? undefined
              : (owner, repo) => analysisService.getPublicRepositorySeo(owner, repo),
        },
      }),
    );

  return app;
}

export type App = ReturnType<typeof createApp>;
