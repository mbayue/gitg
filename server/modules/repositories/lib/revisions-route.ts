import { success } from '@server/lib/http/envelope';
import { appendVary } from '@server/lib/http/vary';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import { MAX_LISTED_COMMITS, MAX_LISTED_NAMES, REVISION_KINDS } from './github-client';
import {
  GITHUB_TOKEN_HEADER,
  problem,
  type RepositoryRoutesOptions,
  withIsolationHeaders,
} from './routes';
import { ownerSchema, REF_MAX_LENGTH, repoNameSchema, revisionRefSchema } from './schemas';
import type { RepositoryService } from './service';

/** `200 OK` payload of `GET /repositories/:owner/:repo/revisions`. */
export const repositoryRevisionsResponseSchema = z.object({
  data: z.object({
    kind: z.enum(REVISION_KINDS),
    defaultBranch: z.string(),
    items: z.array(
      z.object({
        ref: z.string(),
        sha: z.string().nullable(),
        title: z.string().nullable(),
        committedAt: z.string().nullable(),
      }),
    ),
    hasMore: z.boolean(),
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

export type RepositoryRevisionsBody = z.infer<typeof repositoryRevisionsResponseSchema>;

const revisionsJsonSchema: Record<string, unknown> = z.toJSONSchema(
  repositoryRevisionsResponseSchema,
);

const revisionsResponses: DocumentDecoration['responses'] = {
  200: {
    description: 'The first branches, tags or newest commits, in the order of GitHub.',
    content: { 'application/json': { schema: revisionsJsonSchema } },
  },
  400: problem('RFC 9457 problem returned when a parameter is invalid.'),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access to the repository.'),
  404: problem('RFC 9457 problem returned when the repository or `from` was not found.'),
  429: problem('RFC 9457 problem returned when the GitHub rate limit was reached.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable or returns an error.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

const revisionsQuerySchema = z.object({
  kind: z.enum(REVISION_KINDS),
  // The start of a name need not be a name yet, such as `feature/`.
  startsWith: z
    .string()
    .max(REF_MAX_LENGTH)
    .regex(/^[^\s~^:?*[\\\p{Cc}]+$/u, 'startsWith must be the start of a branch or tag name')
    .refine((value) => !value.includes('..'), 'startsWith must not contain ".."')
    // Nothing would be left of it to search for, and GitHub would send every name.
    .refine((value) => !value.startsWith('/'), 'startsWith must not start with "/"')
    .optional(),
  from: revisionRefSchema,
});

/** `GET /repositories/:owner/:repo/revisions` lists what a person can open instead. */
export function revisionRoutes<const App extends AnyElysia>(
  app: App,
  options: RepositoryRoutesOptions,
) {
  return app.get(
    '/repositories/:owner/:repo/revisions',
    async ({ params, query, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);
      if (hasToken) set.headers['cache-control'] = 'private, no-store';

      let revisions: Awaited<ReturnType<RepositoryService['listRevisions']>>;
      try {
        revisions = await options.repositoryService.listRevisions({ ...params, ...query, token });
      } catch (error) {
        withIsolationHeaders(error, hasToken, vary);
      }
      if (revisions.private) set.headers['cache-control'] = 'private, no-store';

      const { kind, defaultBranch, items, hasMore } = revisions;
      return success({ kind, defaultBranch, items, hasMore }, requestId);
    },
    {
      params: z.object({ owner: ownerSchema, repo: repoNameSchema }),
      query: revisionsQuerySchema,
      detail: {
        summary: 'Branches, tags or newest commits of a repository',
        description: `Lists up to ${MAX_LISTED_NAMES} branches or tags, or the newest ${MAX_LISTED_COMMITS} commits. \`startsWith\` narrows branches and tags by the start of their name; \`from\` chooses whose commits are listed and defaults to the default branch.`,
        tags: ['repositories'],
        responses: revisionsResponses,
      },
    },
  );
}
