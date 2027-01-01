/**
 * HTTP `Adapter` for the repositories `Module`: registers the dual-mode
 * `GET /repositories/:owner/:repo/files` route onto an existing `/api/v1`
 * group.
 *
 * The route is a thin translation layer: it validates identifiers with the
 * shared Zod schemas, reads the optional BYOK `x-github-token` header, and
 * delegates every GitHub, caching, and isolation decision to the deep
 * {@link RepositoryService}. It never logs or echoes the caller token.
 */

import { success } from '@server/lib/http/envelope';
import { ApiProblemError, problemDetailsSchema } from '@server/lib/http/problem';
import { appendVary } from '@server/lib/http/vary';
import type { AnyElysia, DocumentDecoration } from 'elysia';
import { z } from 'zod';
import { FILE_CLASSES } from './classifier';
import { ownerSchema, repoNameSchema, revisionRefSchema, safeRelativePathSchema } from './schemas';
import type { RepositoryService } from './service';

/** Request header carrying an optional per-request GitHub token (BYOK). */
export const GITHUB_TOKEN_HEADER = 'x-github-token';

const fileClassSchema = z.enum(FILE_CLASSES);

/** Normalized repository metadata as returned by the service. */
export const repositoryMetadataSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  fullName: z.string(),
  url: z.string(),
  description: z.string().nullable(),
  defaultBranch: z.string(),
  private: z.boolean(),
  stars: z.number(),
  forks: z.number(),
  language: z.string().nullable(),
  topics: z.array(z.string()),
  license: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** A `Revision` resolved to an immutable commit SHA (or `null` when empty). */
export const repositoryRevisionSchema = z.object({
  ref: z.string(),
  sha: z.string().nullable(),
});

/** One file node in the nested snapshot tree (content is never included). */
export const repositoryTreeFileNodeSchema = z.object({
  type: z.literal('file'),
  name: z.string(),
  path: z.string(),
  size: z.number(),
  fileClass: fileClassSchema,
  isManifest: z.boolean(),
  language: z.string().nullable(),
  isBinary: z.boolean(),
  contentTruncated: z.boolean(),
});

/** One directory node in the nested snapshot tree. */
export const repositoryTreeDirectoryNodeSchema = z.object({
  type: z.literal('directory'),
  name: z.string(),
  path: z.string(),
  children: z.array(z.lazy(() => repositoryTreeNodeSchema)),
});

export const repositoryTreeNodeSchema: z.ZodType = z.lazy(() =>
  z.union([repositoryTreeFileNodeSchema, repositoryTreeDirectoryNodeSchema]),
);

/** One file from a resolved snapshot, with retained content or omission reason. */
export const repositoryFileSchema = z.object({
  path: z.string(),
  name: z.string(),
  size: z.number(),
  fileClass: fileClassSchema,
  isManifest: z.boolean(),
  language: z.string().nullable(),
  isBinary: z.boolean(),
  content: z.string().nullable(),
  contentTruncated: z.boolean(),
  omittedReason: z.enum(['binary', 'too_large']).optional(),
});

/** `200 OK` tree-mode payload (`?path=` omitted). */
export const repositoryTreeResponseSchema = z.object({
  data: z.object({
    mode: z.literal('tree'),
    repository: repositoryMetadataSchema,
    revision: repositoryRevisionSchema,
    truncated: z.boolean(),
    totalFiles: z.number(),
    indexedFiles: z.number(),
    importantFiles: z.array(z.string()),
    tree: z.array(repositoryTreeNodeSchema),
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

/** `200 OK` file-mode payload (`?path=` provided). */
export const repositoryFileResponseSchema = z.object({
  data: z.object({
    mode: z.literal('file'),
    repository: repositoryMetadataSchema,
    revision: repositoryRevisionSchema,
    file: repositoryFileSchema,
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

/** The full `200 OK` success union for the files route. */
export const repositoryFilesResponseSchema = z.union([
  repositoryTreeResponseSchema,
  repositoryFileResponseSchema,
]);

export interface RepositoryRoutesOptions {
  readonly repositoryService: RepositoryService;
}

const repositoryFilesJsonSchema: Record<string, unknown> = z.toJSONSchema(
  repositoryFilesResponseSchema,
);
const problemJsonSchema: Record<string, unknown> = z.toJSONSchema(problemDetailsSchema);

type ResponsesMap = NonNullable<DocumentDecoration['responses']>;

export function problem(description: string): ResponsesMap[string] {
  return {
    description,
    content: {
      'application/problem+json': { schema: problemJsonSchema },
    },
  };
}

/**
 * The wire responses are the `application/json` success union and the RFC 9457
 * `application/problem+json` failures the service and validators emit.
 * Documenting both explicitly keeps `/openapi/json` aligned with what clients
 * actually receive.
 */
const repositoryFilesResponses: DocumentDecoration['responses'] = {
  200: {
    description:
      'Repository snapshot in tree mode (`?path=` omitted) or single-file mode (`?path=` provided).',
    content: {
      'application/json': { schema: repositoryFilesJsonSchema },
    },
  },
  400: problem(
    'RFC 9457 problem returned when an owner, repository, ref, or path parameter is invalid.',
  ),
  401: problem('RFC 9457 problem returned when GitHub rejects the supplied token.'),
  403: problem('RFC 9457 problem returned when GitHub denies access to the repository.'),
  404: problem('RFC 9457 problem returned when the repository, revision, or file was not found.'),
  413: problem('RFC 9457 problem returned when the repository archive exceeds the size limit.'),
  422: problem('RFC 9457 problem returned when the archive is unreadable or unsafe.'),
  429: problem('RFC 9457 problem returned when the GitHub rate limit was reached.'),
  502: problem('RFC 9457 problem returned when GitHub is unreachable or returns an error.'),
  504: problem('RFC 9457 problem returned when GitHub does not respond in time.'),
};

const repositoryFilesParamsSchema = z.object({
  owner: ownerSchema,
  repo: repoNameSchema,
});

const repositoryFilesQuerySchema = z.object({
  ref: revisionRefSchema,
  path: safeRelativePathSchema.optional(),
});

/** Adds the headers that keep a failed answer out of shared caches, and throws it again. */
export function withIsolationHeaders(error: unknown, hasToken: boolean, vary: string): never {
  if (error instanceof ApiProblemError) {
    const rebuilt = new ApiProblemError(error.status, error.detail, {
      type: error.type,
      title: error.title,
      errors: error.errors,
      cause: error.cause,
      headers: {
        ...error.headers,
        vary,
        ...(hasToken ? { 'cache-control': 'private, no-store' } : {}),
      },
    });
    // Diagnostics must point at the origin of the failure, not this rebuild.
    if (error.stack !== undefined) rebuilt.stack = error.stack;
    throw rebuilt;
  }
  throw error;
}

/**
 * Registers `GET /repositories/:owner/:repo/files` onto an existing `/api/v1`
 * group so the route inherits the global `requestId` derive. Tree mode returns
 * the bounded snapshot tree; file mode returns one file with retained content
 * or an explicit omission reason.
 */
export function repositoryRoutes<const App extends AnyElysia>(
  app: App,
  options: RepositoryRoutesOptions,
) {
  return app.get(
    '/repositories/:owner/:repo/files',
    async ({ params, query, request, requestId, set }) => {
      const token = request.headers.get(GITHUB_TOKEN_HEADER) ?? undefined;
      const hasToken = token !== undefined && token.trim().length > 0;
      const base = { owner: params.owner, repo: params.repo, ref: query.ref, token };
      const vary = appendVary(set, GITHUB_TOKEN_HEADER);

      const applyIsolationHeaders = (isPrivate: boolean): void => {
        if (isPrivate || hasToken) {
          set.headers['cache-control'] = 'private, no-store';
        }
      };

      applyIsolationHeaders(false);

      if (query.path === undefined) {
        let snapshot: Awaited<ReturnType<RepositoryService['getSnapshot']>>;
        try {
          snapshot = await options.repositoryService.getSnapshot(base);
        } catch (error) {
          withIsolationHeaders(error, hasToken, vary);
        }
        applyIsolationHeaders(snapshot.repository.private);

        return success(
          {
            mode: 'tree' as const,
            repository: snapshot.repository,
            revision: snapshot.revision,
            truncated: snapshot.truncated,
            totalFiles: snapshot.totalFiles,
            indexedFiles: snapshot.indexedFiles,
            importantFiles: snapshot.importantFiles,
            tree: snapshot.tree,
          },
          requestId,
        );
      }

      let result: Awaited<ReturnType<RepositoryService['getFile']>>;
      try {
        result = await options.repositoryService.getFile({ ...base, path: query.path });
      } catch (error) {
        withIsolationHeaders(error, hasToken, vary);
      }
      applyIsolationHeaders(result.repository.private);

      return success(
        {
          mode: 'file' as const,
          repository: result.repository,
          revision: result.revision,
          file: result.file,
        },
        requestId,
      );
    },
    {
      params: repositoryFilesParamsSchema,
      query: repositoryFilesQuerySchema,
      detail: {
        summary: 'Repository snapshot tree or single file content',
        description:
          'Without `path`, returns the bounded snapshot tree. With `path`, returns that file with retained UTF-8 content or an explicit omission reason.',
        tags: ['repositories'],
        responses: repositoryFilesResponses,
      },
    },
  );
}
