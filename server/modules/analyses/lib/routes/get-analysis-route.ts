import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import { GITHUB_TOKEN_HEADER } from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { AnalysisService } from '../service';
import { rethrowWithIsolation } from './isolation';
import { json, problem } from './responses';
import { analysisResponseSchema } from './schemas';

export interface GetAnalysisRouteOptions {
  readonly analysisService: AnalysisService;
}

const analysisParamsSchema = z.object({ id: z.uuid() });

const analysisJsonSchema: Record<string, unknown> = z.toJSONSchema(analysisResponseSchema);

const getAnalysisResponses: DocumentDecoration['responses'] = {
  200: json(
    'The analysis status, counts, packages, dependencies and diagnostics.',
    analysisJsonSchema,
  ),
  400: problem('RFC 9457 problem returned when the analysis id is not a UUID.'),
  404: problem(
    'RFC 9457 problem returned with the shared repository-not-found type when the analysis does not exist or belongs to a different scope, so an unknown id is indistinguishable from an unreadable one.',
  ),
};

/** `GET /analyses/:id` — status and deterministic facts for one analysis. */
export function registerGetAnalysisRoute<const App extends AnyElysia>(
  app: App,
  options: GetAnalysisRouteOptions,
) {
  return app.get(
    '/analyses/:id',
    async ({ params, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let analysis: Awaited<ReturnType<AnalysisService['getAnalysis']>>;
      try {
        analysis = await options.analysisService.getAnalysis(params.id, {
          ...(token !== undefined ? { token } : {}),
        });
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
      }

      return success(analysis, requestId);
    },
    {
      params: analysisParamsSchema,
      detail: {
        summary: 'Read one analysis',
        description:
          'Returns the stored analysis status and deterministic facts. Reads check the stored scope, never GitHub.',
        tags: ['analyses'],
        responses: getAnalysisResponses,
      },
    },
  );
}
