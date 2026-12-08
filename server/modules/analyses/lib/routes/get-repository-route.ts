import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import { GITHUB_TOKEN_HEADER, ownerSchema, repoNameSchema } from '@server/modules/repositories';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { AnalysisService } from '../service';
import { rethrowWithIsolation } from './isolation';
import { repositoryDetailResponseSchema } from './repository-schemas';
import { json, problem } from './responses';

export interface GetRepositoryRouteOptions {
  readonly analysisService: AnalysisService;
}

const detailParamsSchema = z.object({ owner: ownerSchema, repo: repoNameSchema });

const detailJsonSchema: Record<string, unknown> = z.toJSONSchema(repositoryDetailResponseSchema);

const detailResponses: DocumentDecoration['responses'] = {
  200: json(
    'Live GitHub metadata plus the latest completed analysis summary for the default branch in the caller’s scope, or `null` before any analysis.',
    detailJsonSchema,
  ),
  400: problem('RFC 9457 problem returned when owner or repo is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access.'),
  404: problem(
    'RFC 9457 problem returned when the repository does not exist or the caller cannot see it.',
  ),
  429: problem('RFC 9457 problem returned when the GitHub rate limit was reached.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

/** `GET /repositories/:owner/:repo` — live metadata plus the latest default-branch analysis. */
export function registerGetRepositoryRoute<const App extends AnyElysia>(
  app: App,
  options: GetRepositoryRouteOptions,
) {
  return app.get(
    '/repositories/:owner/:repo',
    async ({ params, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let detail: Awaited<ReturnType<AnalysisService['getRepositoryDetail']>>;
      try {
        detail = await options.analysisService.getRepositoryDetail({
          owner: params.owner,
          repo: params.repo,
          ...(token !== undefined ? { token } : {}),
        });
      } catch (error) {
        rethrowWithIsolation(error, hasToken, vary);
      }

      if (detail.repository.private) set.headers['cache-control'] = 'private, no-store';

      return success(detail, requestId);
    },
    {
      params: detailParamsSchema,
      detail: {
        summary: 'Read one repository',
        description:
          'Resolves live GitHub metadata, then returns the latest completed analysis summary for the default branch in the caller’s analysis scope, or `null` before any analysis. Unknown or unreadable repositories return 404 REPO_NOT_FOUND.',
        tags: ['repositories'],
        responses: detailResponses,
      },
    },
  );
}
