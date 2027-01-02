import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import { PULL_STATES } from './github-client';
import {
  GITHUB_TOKEN_HEADER,
  problem,
  type RepositoryRoutesOptions,
  withIsolationHeaders,
} from './routes';
import { ownerSchema, pullNumberSchema, repoNameSchema } from './schemas';
import type { RepositoryService } from './service';

/** `200 OK` payload of `GET /repositories/:owner/:repo/pulls/:number`. */
export const repositoryPullResponseSchema = z.object({
  data: z.object({
    number: z.number(),
    title: z.string(),
    state: z.enum(PULL_STATES),
    base: z.string(),
    head: z.object({ ref: z.string(), sha: z.string() }),
    from: z.string(),
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

export type RepositoryPullBody = z.infer<typeof repositoryPullResponseSchema>;

const pullJsonSchema: Record<string, unknown> = z.toJSONSchema(repositoryPullResponseSchema);

const pullResponses: DocumentDecoration['responses'] = {
  200: {
    description: 'The pull request, and the two commits to compare for its changes.',
    content: { 'application/json': { schema: pullJsonSchema } },
  },
  400: problem('RFC 9457 problem returned when a parameter is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access to the repository.'),
  404: problem('RFC 9457 problem returned when the repository or pull request was not found.'),
  429: problem('RFC 9457 problem returned when the GitHub rate limit was reached.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable or returns an error.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

/** `GET /repositories/:owner/:repo/pulls/:number` finds the two commits of a pull request. */
export function pullRoutes<const App extends AnyElysia>(
  app: App,
  options: RepositoryRoutesOptions,
) {
  return app.get(
    '/repositories/:owner/:repo/pulls/:number',
    async ({ params, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let pull: Awaited<ReturnType<RepositoryService['getPullRequest']>>;
      try {
        pull = await options.repositoryService.getPullRequest({
          ...params,
          number: Number(params.number),
          token,
        });
      } catch (error) {
        withIsolationHeaders(error, hasToken, vary);
      }
      const { private: isPrivate, ...data } = pull;
      if (isPrivate) set.headers['cache-control'] = 'private, no-store';
      return success(data, requestId);
    },
    {
      params: z.object({ owner: ownerSchema, repo: repoNameSchema, number: pullNumberSchema }),
      detail: {
        summary: 'A pull request and its two commits',
        description:
          'Names the newest commit of a pull request in `head`, and the commit where it left its base branch in `from`. Comparing the two gives the same files as "Files changed" on GitHub. Nothing is analyzed, and no quota is used.',
        tags: ['repositories'],
        responses: pullResponses,
      },
    },
  );
}
