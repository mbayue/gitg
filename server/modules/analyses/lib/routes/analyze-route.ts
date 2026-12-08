import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import { rateLimitKey } from '@server/middleware/rate-limit';
import {
  GITHUB_TOKEN_HEADER,
  ownerSchema,
  repoNameSchema,
  revisionRefSchema,
} from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { AnalyzeQuotaGate } from '../analyze-quota';
import type { AnalysisService } from '../service';
import { rethrowWithIsolation } from './isolation';
import { json, problem } from './responses';
import { analysisResponseSchema, analyzeAcceptedSchema } from './schemas';

export interface AnalyzeRouteOptions {
  readonly analysisService: AnalysisService;
  readonly analyzeQuota?: AnalyzeQuotaGate;
  readonly trustProxy?: boolean;
}

const analyzeParamsSchema = z.object({ owner: ownerSchema, repo: repoNameSchema });
const analyzeBodySchema = z.object({ ref: revisionRefSchema }).optional();

const analysisJsonSchema: Record<string, unknown> = z.toJSONSchema(analysisResponseSchema);
const acceptedJsonSchema: Record<string, unknown> = z.toJSONSchema(analyzeAcceptedSchema);

const analyzeResponses: DocumentDecoration['responses'] = {
  200: json('A completed analysis for this repository, commit and scope.', analysisJsonSchema),
  202: json(
    'Analysis accepted or already in flight; `Location` addresses the analysis resource.',
    acceptedJsonSchema,
  ),
  400: problem('RFC 9457 problem returned when owner, repo or ref is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access.'),
  404: problem('RFC 9457 problem returned when the repository or ref was not found.'),
  413: problem('RFC 9457 problem returned when the repository archive is too large.'),
  422: problem('RFC 9457 problem returned when the archive is unreadable or unsafe.'),
  429: problem(
    'RFC 9457 problem returned when either the per-IP analyze quota or the upstream GitHub rate limit is exhausted; `Retry-After` is set.',
  ),
  502: problem('RFC 9457 problem returned when GitHub is unreachable.'),
  503: problem(
    'RFC 9457 problem returned when the analysis queue is full; `Retry-After` is set and no analysis is created.',
  ),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

/** `POST /repositories/:owner/:repo/analyze` — join a live analysis or enqueue one. */
export function registerAnalyzeRoute<const App extends AnyElysia>(
  app: App,
  options: AnalyzeRouteOptions,
) {
  return app.post(
    '/repositories/:owner/:repo/analyze',
    async ({ params, body, request, server, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      const authorize =
        options.analyzeQuota === undefined
          ? undefined
          : (): void => {
              const clientKey = rateLimitKey(request, server, options.trustProxy ?? false);
              options.analyzeQuota?.consume(clientKey);
            };

      let result: Awaited<ReturnType<AnalysisService['requestAnalysis']>>;
      try {
        result = await options.analysisService.requestAnalysis({
          owner: params.owner,
          repo: params.repo,
          ...(body?.ref !== undefined ? { ref: body.ref } : {}),
          ...(token !== undefined ? { token } : {}),
          ...(authorize !== undefined ? { authorize } : {}),
        });
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
      }

      if (result.kind === 'completed') {
        return success(result.analysis, requestId);
      }

      set.status = 202;
      set.headers.location = `/api/v1/analyses/${result.analysisId}`;
      return success({ analysisId: result.analysisId, status: result.status }, requestId);
    },
    {
      params: analyzeParamsSchema,
      body: analyzeBodySchema,
      detail: {
        summary: 'Analyze a repository at a ref',
        description:
          'Resolves GitHub metadata and the current commit SHA, returns an existing completed analysis with 200, or joins/creates an in-flight analysis with 202 and a Location.',
        tags: ['analyses'],
        responses: analyzeResponses,
      },
    },
  );
}
