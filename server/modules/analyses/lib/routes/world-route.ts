import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import { GITHUB_TOKEN_HEADER } from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { AnalysisService } from '../service';
import { rethrowWithIsolation } from './isolation';
import { json, problem } from './responses';
import { worldResponseSchema } from './schemas';

export interface WorldRouteOptions {
  readonly analysisService: AnalysisService;
}

const worldParamsSchema = z.object({ id: z.uuid() });

const worldJsonSchema: Record<string, unknown> = z.toJSONSchema(worldResponseSchema);

const worldResponses: DocumentDecoration['responses'] = {
  200: json(
    'The World of the stored analysis: its level, up to twelve islands with their file counts and largest sub-folders, the bridges between them, and a diagnostic count per island. It reads the stored graph by analysis id, so it still answers after the branch head moved, and needs no model call.',
    worldJsonSchema,
  ),
  400: problem('RFC 9457 problem returned when the analysis id is not a UUID.'),
  404: problem(
    'RFC 9457 problem returned with the shared repository-not-found type when the analysis is unknown, not completed, belongs to a different scope, or has no stored graph, so an unknown id is indistinguishable from an unreadable one.',
  ),
};

/**
 * `GET /analyses/:id/world` — the World of one completed analysis.
 * Scope rules and the neutral 404 match `GET /analyses/:id`.
 */
export function registerWorldRoute<const App extends AnyElysia>(
  app: App,
  options: WorldRouteOptions,
) {
  return app.get(
    '/analyses/:id/world',
    async ({ params, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let world: Awaited<ReturnType<AnalysisService['getWorld']>>;
      try {
        world = await options.analysisService.getWorld(params.id, {
          ...(token !== undefined ? { token } : {}),
        });
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
      }

      return success(world, requestId);
    },
    {
      params: worldParamsSchema,
      detail: {
        summary: 'Read the World of one analysis',
        description:
          'Projects the stored graph snapshot into the World of islands and bridges (Packages in a monorepo, otherwise folders with import-weighted bridges), with a diagnostic count per island. No model is called and the payload stays a few kilobytes; island positions are computed in the browser.',
        tags: ['analyses'],
        responses: worldResponses,
      },
    },
  );
}
