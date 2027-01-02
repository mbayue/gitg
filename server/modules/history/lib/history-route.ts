import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import { GITHUB_TOKEN_HEADER, ownerSchema, repoNameSchema } from '@server/modules/repositories';
import { commitShaSchema, problem, withIsolationHeaders } from '@server/modules/repositories/http';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import type { HistoryService, RepositoryHistory } from './service';

/** `200 OK` payload of `GET /repositories/:owner/:repo/history`. */
export const repositoryHistoryResponseSchema = z.object({
  data: z.object({
    head: z.string(),
    since: z.string(),
    until: z.string(),
    isComplete: z.boolean(),
    commits: z.number(),
    people: z.number(),
    files: z.array(
      z.object({
        path: z.string(),
        commits: z.number(),
        people: z.number(),
        latest: z.array(z.number()),
      }),
    ),
    latest: z.array(
      z.object({
        sha: z.string(),
        title: z.string(),
        author: z.string(),
        committedAt: z.string(),
      }),
    ),
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

export type RepositoryHistoryBody = z.infer<typeof repositoryHistoryResponseSchema>;

const historyJsonSchema: Record<string, unknown> = z.toJSONSchema(repositoryHistoryResponseSchema);

const historyResponses: DocumentDecoration['responses'] = {
  200: {
    description: 'Every file that was changed, sorted by path, and its newest commits.',
    content: { 'application/json': { schema: historyJsonSchema } },
  },
  400: problem('RFC 9457 problem returned when a parameter is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access to the repository.'),
  404: problem('RFC 9457 problem returned when the repository or `head` was not found.'),
  429: problem('RFC 9457 problem returned when the GitHub rate limit was reached.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable or returns an error.'),
  503: problem('RFC 9457 problem returned when too many histories are being read.'),
  504: problem('RFC 9457 problem returned when the history could not be read in time.'),
};

/** Nothing is sent while Git works, and a connection that is quiet for long is closed. */
const MAX_QUIET_SECONDS = 180;
/** While the answer is sent, a connection that takes nothing is not kept that long. */
const MAX_SENDING_SECONDS = 30;

/** `GET /repositories/:owner/:repo/history` says which files the last 90 days changed. */
export function historyRoutes<const App extends AnyElysia>(
  app: App,
  options: { readonly historyService: HistoryService },
) {
  return app.get(
    '/repositories/:owner/:repo/history',
    async ({ params, query, request, requestId, server, set }) => {
      server?.timeout(request, MAX_QUIET_SECONDS);
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let history: RepositoryHistory;
      try {
        history = await options.historyService.getHistory({ ...params, ...query, token });
      } catch (error) {
        withIsolationHeaders(error, hasToken, vary);
      } finally {
        server?.timeout(request, MAX_SENDING_SECONDS);
      }
      const { private: isPrivate, ...data } = history;
      if (isPrivate) set.headers['cache-control'] = 'private, no-store';
      return success(data, requestId);
    },
    {
      params: z.object({ owner: ownerSchema, repo: repoNameSchema }),
      query: z.object({ head: commitShaSchema }),
      detail: {
        summary: 'How often each file changed',
        description:
          'Counts the commits that changed each file in the 90 days up to `head`, a full commit SHA, and the people who made them, who are told apart by their names and email addresses. Merge commits are not counted, and a moved file starts again at its new path. `latest` of a file names its newest commits by their place in the list `latest`. When there is too much history for the limits, only the newest commits are counted and `isComplete` is `false`. Nothing is analyzed, and no quota is used.',
        tags: ['repositories'],
        responses: historyResponses,
      },
    },
  );
}
