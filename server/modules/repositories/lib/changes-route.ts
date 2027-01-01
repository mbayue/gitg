import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import { FILE_CHANGES } from './changes';
import { COMMIT_RELATIONS } from './github-client';
import {
  GITHUB_TOKEN_HEADER,
  problem,
  type RepositoryRoutesOptions,
  withIsolationHeaders,
} from './routes';
import { commitShaSchema, ownerSchema, repoNameSchema, revisionRefSchema } from './schemas';
import type { RepositoryService } from './service';

/** `200 OK` payload of `GET /repositories/:owner/:repo/changes`. */
export const repositoryChangesResponseSchema = z.object({
  data: z.object({
    relation: z.enum(COMMIT_RELATIONS),
    base: z.object({
      sha: z.string(),
      title: z.string().nullable(),
      committedAt: z.string().nullable(),
    }),
    from: z.string(),
    head: z.string(),
    files: z.array(
      z.object({
        path: z.string(),
        change: z.enum(FILE_CHANGES),
        from: z.string().nullable(),
      }),
    ),
    isComplete: z.boolean(),
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

export type RepositoryChangesBody = z.infer<typeof repositoryChangesResponseSchema>;

const changesJsonSchema: Record<string, unknown> = z.toJSONSchema(repositoryChangesResponseSchema);

const changesResponses: DocumentDecoration['responses'] = {
  200: {
    description: 'The new, edited, moved and removed files, sorted by path.',
    content: { 'application/json': { schema: changesJsonSchema } },
  },
  400: problem('RFC 9457 problem returned when a parameter is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access to the repository.'),
  404: problem('RFC 9457 problem returned when the repository, `base` or `head` was not found.'),
  429: problem('RFC 9457 problem returned when the GitHub rate limit was reached.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable or returns an error.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

/** `GET /repositories/:owner/:repo/changes` lists what is different between two commits. */
export function changesRoutes<const App extends AnyElysia>(
  app: App,
  options: RepositoryRoutesOptions,
) {
  return app.get(
    '/repositories/:owner/:repo/changes',
    async ({ params, query, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let changes: Awaited<ReturnType<RepositoryService['compareRevisions']>>;
      try {
        changes = await options.repositoryService.compareRevisions({ ...params, ...query, token });
      } catch (error) {
        withIsolationHeaders(error, hasToken, vary);
      }
      const { private: isPrivate, ...data } = changes;
      if (isPrivate) set.headers['cache-control'] = 'private, no-store';
      return success(data, requestId);
    },
    {
      params: z.object({ owner: ownerSchema, repo: repoNameSchema }),
      query: z.object({ base: revisionRefSchema.unwrap(), head: commitShaSchema }),
      detail: {
        summary: 'Files that are different between two commits',
        description:
          'Compares the files of `head`, a full commit SHA, with those of `base`, a branch, tag or commit. When both went on after they split, `head` is compared with the commit where they did, named in `from`. Nothing is analyzed, and no quota is used.',
        tags: ['repositories'],
        responses: changesResponses,
      },
    },
  );
}
