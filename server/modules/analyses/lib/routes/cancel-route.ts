import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import { GITHUB_TOKEN_HEADER } from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { AnalysisService } from '../service';
import { rethrowWithIsolation } from './isolation';
import { json, problem } from './responses';
import { cancelAnalysisResponseSchema } from './schemas';

export interface CancelAnalysisRouteOptions {
  readonly analysisService: AnalysisService;
}

const cancelParamsSchema = z.object({ id: z.uuid() });

const cancelJsonSchema: Record<string, unknown> = z.toJSONSchema(cancelAnalysisResponseSchema);

const cancelResponses: DocumentDecoration['responses'] = {
  202: json(
    'Cancellation was requested; a queued analysis is cancelled at once and a running one through its job signal.',
    cancelJsonSchema,
  ),
  400: problem('RFC 9457 problem returned when the analysis id is not a UUID.'),
  404: problem(
    'RFC 9457 problem returned with the shared repository-not-found type when the analysis does not exist or belongs to a different scope, so an unknown id is indistinguishable from an unreadable one.',
  ),
  409: problem(
    'RFC 9457 problem returned when the analysis already completed, failed or cancelled.',
  ),
};

/** `POST /analyses/:id/cancel` — cancel a queued or running analysis. */
export function registerCancelAnalysisRoute<const App extends AnyElysia>(
  app: App,
  options: CancelAnalysisRouteOptions,
) {
  return app.post(
    '/analyses/:id/cancel',
    async ({ params, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let result: Awaited<ReturnType<AnalysisService['cancelAnalysis']>>;
      try {
        result = await options.analysisService.cancelAnalysis(params.id, {
          ...(token !== undefined ? { token } : {}),
        });
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
      }

      set.status = 202;
      return success(result, requestId);
    },
    {
      params: cancelParamsSchema,
      detail: {
        summary: 'Cancel an analysis',
        description:
          'Checks the stored analysis scope, then cancels a queued analysis at once or reaches a running one through the job signal (queue heartbeat 10 s) and terminates its thread. Returns 409 when the analysis already finished.',
        tags: ['analyses'],
        responses: cancelResponses,
      },
    },
  );
}
