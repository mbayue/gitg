import type { DatabaseHealth } from '@server/db';
import { success } from '@server/lib/http/envelope';
import { ApiProblemError, problemDetailsSchema } from '@server/lib/http/problem';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';

/**
 * Zod v4 contract for a healthy readiness response. It is the single source of
 * truth for both the runtime payload shape and the generated OpenAPI 3.1 schema.
 */
export const healthResponseSchema = z.object({
  data: z.object({
    status: z.literal('ok'),
    database: z.literal('ok'),
    pgvector: z.literal(true),
    timestamp: z.iso.datetime(),
  }),
  meta: z.object({
    requestId: z.string().min(1),
  }),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export interface HealthModuleOptions {
  readonly checkHealth: () => Promise<DatabaseHealth>;
  readonly now?: () => number;
}

const DEGRADED_DETAIL =
  'The service is not ready: the PostgreSQL and pgvector readiness check failed.';

const healthJsonSchema: Record<string, unknown> = z.toJSONSchema(healthResponseSchema);
const problemJsonSchema: Record<string, unknown> = z.toJSONSchema(problemDetailsSchema);

/**
 * The wire responses are the `application/json` success envelope and the RFC
 * 9457 `application/problem+json` 503 emitted by the global error handler.
 * Documenting both explicitly (rather than relying on the default
 * `application/json` media type) keeps `/openapi/json` aligned with what
 * clients actually receive.
 */
const healthResponses: DocumentDecoration['responses'] = {
  200: {
    description: 'PostgreSQL and pgvector are ready.',
    content: {
      'application/json': { schema: healthJsonSchema },
    },
  },
  503: {
    description:
      'RFC 9457 Problem Details returned as application/problem+json when the PostgreSQL or pgvector readiness check fails.',
    content: {
      'application/problem+json': { schema: problemJsonSchema },
    },
  },
};

/**
 * Registers `GET /health` onto an existing `/api/v1` group so the route inherits
 * the global `requestId` derive. A healthy database with the `vector` extension
 * yields the success envelope; anything else becomes a generic RFC 9457 `503`
 * that never echoes driver internals or connection strings.
 */
export function healthRoutes<const App extends AnyElysia>(app: App, options: HealthModuleOptions) {
  return app.get(
    '/health',
    async ({ requestId }) => {
      const health = await options.checkHealth();

      if (!health.ok || health.pgvector !== true) {
        throw new ApiProblemError(503, DEGRADED_DETAIL);
      }

      const timestamp = new Date(options.now ? options.now() : Date.now()).toISOString();

      return success(
        {
          status: 'ok' as const,
          database: 'ok' as const,
          pgvector: true as const,
          timestamp,
        },
        requestId,
      );
    },
    {
      detail: {
        summary: 'Service liveness and PostgreSQL plus pgvector readiness',
        description:
          'Returns the success envelope when PostgreSQL and pgvector are ready, or RFC 9457 application/problem+json when they are not.',
        tags: ['health'],
        responses: healthResponses,
      },
    },
  );
}
