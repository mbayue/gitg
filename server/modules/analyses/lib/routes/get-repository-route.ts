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

const detailQuerySchema = z.object({
  saved: z.union([z.literal('latest'), z.string().regex(/^[a-fA-F0-9]{7,40}$/)]).optional(),
});

const detailJsonSchema: Record<string, unknown> = z.toJSONSchema(repositoryDetailResponseSchema);

const detailResponses: DocumentDecoration['responses'] = {
  200: json(
    'Repository metadata and a matching completed analysis in the caller’s scope, or null.',
    detailJsonSchema,
  ),
  400: problem('RFC 9457 problem returned when owner, repo, or saved is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access.'),
  404: problem(
    'RFC 9457 problem returned when the repository does not exist or the caller cannot see it.',
  ),
  409: problem('The abbreviated commit matches multiple saved commits.'),
  429: problem('RFC 9457 problem returned when the GitHub rate limit was reached.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

/** `GET /repositories/:owner/:repo` — live metadata plus a matching completed analysis. */
export function registerGetRepositoryRoute<const App extends AnyElysia>(
  app: App,
  options: GetRepositoryRouteOptions,
) {
  return app.get(
    '/repositories/:owner/:repo',
    async ({ params, query, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let detail: Awaited<ReturnType<AnalysisService['getRepositoryDetail']>>;
      try {
        detail = await options.analysisService.getRepositoryDetail({
          owner: params.owner,
          repo: params.repo,
          saved: query.saved,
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
      query: detailQuerySchema,
      detail: {
        summary: 'Read one repository',
        description:
          'Resolves live GitHub metadata and visibility, then returns a matching completed analysis in the caller’s scope or null. By default returns the latest default-branch analysis; saved=latest prefers the default branch and falls back to the newest saved revision; saved=<SHA> matches one saved commit (409 on ambiguous prefix).',
        tags: ['repositories'],
        responses: detailResponses,
      },
    },
  );
}
